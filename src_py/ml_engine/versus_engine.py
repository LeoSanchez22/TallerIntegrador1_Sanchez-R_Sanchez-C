from __future__ import annotations

import math
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

# ---------------------------------------------------------------------------
# Rutas e importación del proyecto
# ---------------------------------------------------------------------------
SRC_PY = Path(__file__).resolve().parent.parent
ROOT_DIR = SRC_PY.parent
for _ruta in (str(ROOT_DIR), str(SRC_PY)):
    if _ruta not in sys.path:
        sys.path.insert(0, _ruta)

K_EVAL = 5
DEFAULT_SAMPLE = 250
MIN_HISTORY = 2
MIN_SCENARIO = 5
CACHE_TTL_S = 600

_CACHE: dict[tuple[int, str | None, int | None], tuple[float, dict[str, Any]]] = {}


# ---------------------------------------------------------------------------
# Carga y preparación de datos
# ---------------------------------------------------------------------------
def _ruta_checkpoint() -> Path | None:
    for candidato in (
        ROOT_DIR / "models" / "modelo_sophia_final.pt",
        SRC_PY / "models" / "modelo_sophia_final.pt",
    ):
        if candidato.exists():
            return candidato
    return None


def _cargar_datos() -> pd.DataFrame:
    """Reutiliza el mismo cargador que el motor productivo (Supabase o CSV)."""
    from predict import cargar_compras

    df = cargar_compras()
    if df is None or df.empty:
        raise RuntimeError("No hay datos de ventas disponibles (Supabase ni CSV local).")
    return df


def _preparar(df: pd.DataFrame) -> pd.DataFrame:
    """Normaliza tipos, deduce el mes y ordena el historial de forma temporal."""
    df = df.copy()
    df["_orden"] = range(len(df))

    for columna in ("cliente_id", "producto_id", "cantidad"):
        if columna in df.columns:
            df[columna] = pd.to_numeric(df[columna], errors="coerce")

    df = df.dropna(subset=["cliente_id", "producto_id"]).copy()
    df["cliente_id"] = df["cliente_id"].astype(int)
    df["producto_id"] = df["producto_id"].astype(int)
    df["cantidad"] = df["cantidad"].fillna(0).astype(float)

    if "mes_num" in df.columns:
        df["mes"] = pd.to_numeric(df["mes_num"], errors="coerce").fillna(1).astype(int).clip(1, 12)
    elif "mes" in df.columns:
        df["mes"] = pd.to_numeric(df["mes"], errors="coerce").fillna(1).astype(int).clip(1, 12)
    else:
        df["mes"] = 1

    if "producto" not in df.columns:
        df["producto"] = df["producto_id"].astype(str)
    df["producto"] = df["producto"].astype(str)

    # Orden estable: misma institución, mismo mes y orden original del archivo.
    df = df.sort_values(["cliente_id", "mes", "_orden"], kind="stable").reset_index(drop=True)
    return df


def _construir_holdout(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Devuelve (entrenamiento, test): el test es la última compra por cliente."""
    df = df.copy()
    df["_pos"] = df.groupby("cliente_id", sort=False).cumcount(ascending=False)
    train = df[df["_pos"] > 0].copy()
    test = df[df["_pos"] == 0].copy()
    return train, test


def _ids_evaluables(train: pd.DataFrame, test: pd.DataFrame) -> list[int]:
    conteo_train = train.groupby("cliente_id").size().to_dict()
    return [
        int(cliente_id)
        for cliente_id in sorted(set(int(x) for x in test["cliente_id"].tolist()))
        if int(conteo_train.get(cliente_id, 0)) >= MIN_HISTORY
    ]


def _muestrear(
    test: pd.DataFrame,
    train: pd.DataFrame,
    sample: int,
    must_include: int | None = None,
) -> list[int]:
    ids = _ids_evaluables(train, test)
    if len(ids) > sample:
        rng = np.random.default_rng(42)
        ids = sorted(int(x) for x in rng.choice(ids, size=sample, replace=False))
        if must_include is not None and int(must_include) in _ids_evaluables(train, test):
            if int(must_include) not in ids and ids:
                ids = sorted(ids[:-1] + [int(must_include)])
    return ids


# ---------------------------------------------------------------------------
# Baseline ML clásico (pipeline del notebook Sophia_ML)
# ---------------------------------------------------------------------------
def _entrenar_ml(train: pd.DataFrame):
    from ml_engine.apriori_engine import generar_reglas_apriori
    from ml_engine.kmeans_engine import segmentar_clientes_kmeans

    inicio = time.perf_counter()

    # Embudo táctico del notebook: reglas con <= 2 antecedentes, un único
    # consecuente y lift >= 1.5 (celdas 13 y 14). Sin este acotamiento
    # Apriori materializa cientos de miles de reglas combinatorias.
    try:
        reglas = generar_reglas_apriori(
            train,
            max_antecedentes=2,
            consecuente_unico=True,
            lift_minimo_regla=1.5,
        )
        if reglas is None:
            reglas = pd.DataFrame(columns=["antecedents", "consequents", "confidence", "lift", "support"])
    except Exception:
        reglas = pd.DataFrame(columns=["antecedents", "consequents", "confidence", "lift", "support"])

    # K-Means no puede pedir más clústeres que clientes: en zonas pequeñas
    # (o en el arranque con poca cartera) se reduce el número de segmentos.
    n_clientes = int(train["cliente_id"].nunique()) if "cliente_id" in train.columns else 0
    n_clusters = max(1, min(4, n_clientes))
    try:
        cluster_dict, _df_rfm, _volumenes = segmentar_clientes_kmeans(train, n_clusters=n_clusters)
        if not cluster_dict and n_clientes:
            cluster_dict = {
                int(cid): 0 for cid in train["cliente_id"].dropna().unique().tolist()
            }
    except Exception:
        cluster_dict = {
            int(cid): 0 for cid in train["cliente_id"].dropna().unique().tolist()
        }

    # Motor de contenido TF-IDF para productos nuevos (celda 2 del notebook).
    motor_contenido = None
    try:
        from content_recommender import MotorContenido

        candidato = MotorContenido(None)
        if candidato.hay_productos_nuevos():
            motor_contenido = candidato
    except Exception:
        motor_contenido = None

    milisegundos = (time.perf_counter() - inicio) * 1000.0
    return reglas, cluster_dict, motor_contenido, milisegundos


def _reglas_como_lista(reglas: pd.DataFrame) -> list[dict[str, Any]]:
    salida: list[dict[str, Any]] = []
    if reglas is None or reglas.empty:
        return salida
    for fila in reglas.to_dict("records"):
        salida.append(
            {
                "antecedents": frozenset(fila["antecedents"]),
                "consequents": list(fila["consequents"]),
                "lift": float(fila["lift"]),
                "confidence": float(fila["confidence"]),
                "support": float(fila["support"]),
            }
        )
    return salida


def _popularidad_por_cluster(train: pd.DataFrame, cluster_dict: dict[int, int]) -> dict[int, list[str]]:
    """Ranking de productos por segmento: respaldo del motor K-Means."""
    popularidad: dict[int, list[str]] = {}
    for cluster in sorted(set(cluster_dict.values())):
        clientes = [cid for cid, asignado in cluster_dict.items() if asignado == cluster]
        if clientes:
            popularidad[cluster] = (
                train[train["cliente_id"].isin(clientes)]["producto"].value_counts().index.tolist()
            )
    return popularidad


def _top5_ml_detalle(
    historial_df: pd.DataFrame,
    cluster_id: int,
    reglas: list[dict[str, Any]],
    popularidad: dict[int, list[str]],
    motor_contenido: Any,
    train: pd.DataFrame,
    col_zona: str,
    zona_activa: str,
) -> list[dict[str, Any]]:
    """
    Réplica del ranking del notebook/predict.py para una institución:
    1) Apriori sobre los 5 productos detonadores (top por cantidad);
    2) popularidad del clúster K-Means como respaldo;
    3) contenido TF-IDF para productos nuevos;
    4) filtros de seguridad (canibalización de marca / sin stock);
    5) orden por score y corte Top-K.
    """
    from ml_engine.safety_filters import pasa_filtros_seguridad

    historial_nombres = historial_df["producto"].astype(str).tolist()
    historial_set = set(historial_nombres)

    if "cantidad" in historial_df.columns:
        detonadores = (
            historial_df.groupby("producto")["cantidad"].sum().nlargest(5).index.astype(str).tolist()
        )
    else:
        detonadores = historial_nombres[:5]
    if not detonadores:
        detonadores = historial_nombres
    set_detonadores = set(detonadores)

    pool: dict[str, dict[str, Any]] = {}

    def agregar(producto: str, score: float, motor: str) -> None:
        if not producto or producto in historial_set:
            return
        actual = pool.get(producto)
        if actual is None or score > actual["score"]:
            pool[producto] = {
                "producto": producto,
                "score": round(float(score), 4),
                "motor": motor,
            }

    # 1) Apriori
    for regla in reglas:
        if not regla["antecedents"].issubset(set_detonadores):
            continue
        for consecuente in regla["consequents"]:
            if consecuente not in historial_set:
                agregar(consecuente, regla["lift"], "Regla de Asociación (Apriori)")

    # 2) K-Means (respaldo del clúster)
    for producto in popularidad.get(cluster_id, []):
        agregar(producto, 1.0, "Cluster K-Means")

    # 3) Contenido TF-IDF (productos nuevos registrados)
    if motor_contenido is not None:
        try:
            for rec in motor_contenido.recomendar_nuevos(historial_nombres, top_k=3):
                agregar(rec["producto"], float(rec.get("score", 0.0)), "Contenido (Nuevo Lanzamiento)")
        except Exception:
            pass

    candidatos = sorted(pool.values(), key=lambda item: (-item["score"], item["producto"]))
    salida: list[dict[str, Any]] = []
    for candidato in candidatos:
        seguro, _motivo = pasa_filtros_seguridad(
            candidato["producto"],
            historial_nombres,
            zona_activa,
            candidato["motor"],
            train,
            col_zona,
        )
        if seguro:
            salida.append(candidato)
            if len(salida) >= K_EVAL:
                break
    return salida


# ---------------------------------------------------------------------------
# Modelo Deep Learning (Attention-GRU)
# ---------------------------------------------------------------------------
def _cargar_dl():
    """Carga el checkpoint. Devuelve (paquete, None) o (None, motivo)."""
    ruta = _ruta_checkpoint()
    if ruta is None:
        return None, "Checkpoint no encontrado (models/modelo_sophia_final.pt)."

    try:
        import torch
        from train import AttentionGRUMejorado

        try:
            checkpoint = torch.load(str(ruta), map_location="cpu", weights_only=False)
        except TypeError:  # torch < 2.0 no acepta weights_only
            checkpoint = torch.load(str(ruta), map_location="cpu")

        config = checkpoint.get("config") or {}
        modelo = AttentionGRUMejorado(
            num_items=int(checkpoint["num_items"]),
            num_clientes=int(checkpoint["num_clientes"]),
            embedding_dim=int(config.get("embedding_dim", 64)),
            hidden_dim=int(config.get("hidden_dim", 128)),
            dropout=float(config.get("dropout", 0.3)),
        )
        modelo.load_state_dict(checkpoint["model_state"])
        modelo.eval()

        return {
            "modelo": modelo,
            "checkpoint": checkpoint,
            "config": config,
            "ruta": ruta,
            "torch": torch,
            "parametros": int(sum(p.numel() for p in modelo.parameters())),
        }, None
    except Exception as exc:  # pragma: no cover - depende del entorno
        return None, f"No se pudo cargar el checkpoint: {exc}"


def _predecir_dl(dl: dict[str, Any], registros: list[dict[str, Any]], mapa_id_nombre: dict[int, str]):
    """
    Inferencia por lotes del Attention-GRU.
    registros: [{cliente_id, historial_ids, mes}] en el mismo orden que el test.
    """
    torch = dl["torch"]
    modelo = dl["modelo"]
    checkpoint = dl["checkpoint"]
    config = dl["config"]

    seq_len = int(config.get("seq_len", 10))
    cliente2idx = checkpoint.get("cliente2idx") or {}

    secuencias, clientes, meses = [], [], []
    for registro in registros:
        historial = [int(x) for x in registro["historial_ids"]][-seq_len:]
        relleno = [0] * (seq_len - len(historial))
        secuencias.append(relleno + historial)
        clientes.append(int(cliente2idx.get(int(registro["cliente_id"]), 0)))
        meses.append(max(1, min(12, int(registro.get("mes") or 1))))

    salida: list[tuple[list[str], float]] = []
    inicio = time.perf_counter()

    with torch.no_grad():
        for desde in range(0, len(secuencias), 128):
            lote = secuencias[desde: desde + 128]
            lote_clientes = clientes[desde: desde + 128]
            lote_meses = meses[desde: desde + 128]

            logits, _atencion = modelo(
                torch.tensor(lote, dtype=torch.long),
                torch.tensor(lote_clientes, dtype=torch.long),
                torch.tensor(lote_meses, dtype=torch.long),
            )
            probabilidades = torch.softmax(logits, dim=1)
            k = min(K_EVAL, probabilidades.shape[1])
            top_k = torch.topk(probabilidades, k, dim=1)

            for fila in range(top_k.indices.shape[0]):
                nombres = [
                    mapa_id_nombre.get(int(indice))
                    for indice in top_k.indices[fila].tolist()
                ]
                nombres = [nombre for nombre in nombres if nombre]
                confianza = float(top_k.values[fila][0]) if top_k.values.numel() else 0.0
                salida.append((nombres[:K_EVAL], confianza))

    milisegundos = (time.perf_counter() - inicio) * 1000.0 / max(1, len(secuencias))
    return salida, milisegundos


# ---------------------------------------------------------------------------
# Métricas
# ---------------------------------------------------------------------------
def _metricas(predicciones: list[list[str]], objetivos: list[str], catalogo: list[str]) -> dict[str, Any]:
    aciertos = 0
    ndcg = 0.0
    precision = 0.0
    recomendados: set[str] = set()

    for top_k, objetivo in zip(predicciones, objetivos):
        recomendados.update(top_k)
        if objetivo in top_k:
            aciertos += 1
            posicion = top_k.index(objetivo)
            ndcg += 1.0 / math.log2(posicion + 2)
            precision += 1.0 / K_EVAL

    total = max(1, len(objetivos))
    return {
        "hit_rate": round(aciertos / total, 4),
        "ndcg": round(ndcg / total, 4),
        "precision": round(precision / total, 4),
        "cobertura": round(len(recomendados.intersection(catalogo)) / max(1, len(catalogo)), 4),
        "aciertos": aciertos,
        "evaluados": len(objetivos),
    }


def _fila(
    metrica: str,
    ml: float | None,
    dl: float | None,
    unidad: str,
    familia: str,
    mejor: str = "mayor",
) -> dict[str, Any]:
    ganador = "empate"
    delta = None
    if ml is not None and dl is not None:
        if ml == dl:
            ganador = "empate"
        elif (ml > dl and mejor == "mayor") or (ml < dl and mejor == "menor"):
            ganador = "ml"
        else:
            ganador = "dl"
        delta = round(dl - ml, 3)

    return {
        "metrica": metrica,
        "ml": ml,
        "dl": dl,
        "unidad": unidad,
        "familia": familia,
        "mejor": mejor,
        "ganador": ganador,
        "delta": delta,
    }


def _comparativa(metricas_ml: dict[str, Any], metricas_dl: dict[str, Any] | None,
                 operacion_ml: dict[str, Any], operacion_dl: dict[str, Any] | None) -> list[dict[str, Any]]:
    dl = metricas_dl or {}
    odl = operacion_dl or {}

    filas = [
        _fila("Hit Rate@5", round(metricas_ml["hit_rate"] * 100, 2),
              round(dl["hit_rate"] * 100, 2) if dl else None, "%", "calidad"),
        _fila("NDCG@5", round(metricas_ml["ndcg"], 4),
              round(dl["ndcg"], 4) if dl else None, "índice", "calidad"),
        _fila("Precision@5", round(metricas_ml["precision"] * 100, 2),
              round(dl["precision"] * 100, 2) if dl else None, "%", "calidad"),
        _fila("Cobertura de catálogo", round(metricas_ml["cobertura"] * 100, 2),
              round(dl["cobertura"] * 100, 2) if dl else None, "%", "calidad"),
        _fila("Latencia de inferencia", operacion_ml.get("inferencia_ms"),
              odl.get("inferencia_ms"), "ms", "operacion", mejor="menor"),
        _fila("Tamaño del artefacto", operacion_ml.get("tamano_kb"),
              odl.get("tamano_kb"), "KB", "operacion", mejor="menor"),
        _fila("Explicabilidad (índice)", 95.0, 60.0 if dl else None, "0-100", "explicabilidad"),
    ]
    return filas


def _veredicto(comparativa: list[dict[str, Any]], disponibles: bool) -> dict[str, Any]:
    if not disponibles:
        return {
            "titulo": "Comparación parcial: el modelo Deep Learning no está disponible",
            "detalle": "Se muestran únicamente las métricas del motor de Machine Learning clásico.",
            "ganador_calidad": "ml",
            "ganador_operacion": "ml",
            "victorias": {"ml": 0, "dl": 0},
            "mas_eficiente": "ml",
            "titulo_eficiencia": "Solo Machine Learning clásico está disponible",
        }

    victorias = {"ml": 0, "dl": 0}
    familia_calidad = {"ml": 0, "dl": 0}
    familia_operacion = {"ml": 0, "dl": 0}

    for fila in comparativa:
        ganador = fila["ganador"]
        if ganador in victorias:
            victorias[ganador] += 1
        if fila["familia"] == "calidad" and ganador in familia_calidad:
            familia_calidad[ganador] += 1
        if fila["familia"] == "operacion" and ganador in familia_operacion:
            familia_operacion[ganador] += 1

    ganador_calidad = "empate"
    if familia_calidad["ml"] != familia_calidad["dl"]:
        ganador_calidad = "ml" if familia_calidad["ml"] > familia_calidad["dl"] else "dl"

    ganador_operacion = "empate"
    if familia_operacion["ml"] != familia_operacion["dl"]:
        ganador_operacion = "ml" if familia_operacion["ml"] > familia_operacion["dl"] else "dl"

    if victorias["ml"] == victorias["dl"]:
        if ganador_calidad != "empate":
            mas_eficiente = ganador_calidad
        else:
            mas_eficiente = ganador_operacion
    else:
        mas_eficiente = "ml" if victorias["ml"] > victorias["dl"] else "dl"

    etiqueta = {"ml": "Machine Learning clásico", "dl": "Deep Learning (Attention-GRU)", "empate": "empate"}

    if ganador_calidad == "empate":
        titulo = "Empate técnico en calidad de recomendación"
    else:
        titulo = f"{etiqueta[ganador_calidad]} lidera la calidad de recomendación"

    if ganador_operacion == "empate":
        detalle_operacion = "Ambos enfoques presentan un coste operativo comparable."
    else:
        detalle_operacion = (
            f"En coste operativo (latencia y tamaño) gana {etiqueta[ganador_operacion]}."
        )

    if mas_eficiente == "empate":
        titulo_eficiencia = "Empate de eficiencia entre ambos enfoques en este contexto"
    else:
        titulo_eficiencia = f"{etiqueta[mas_eficiente]} es más eficiente en este contexto"

    detalle = (
        f"Calidad: ML {familia_calidad['ml']} · DL {familia_calidad['dl']} de 4 métricas. "
        f"{detalle_operacion} "
        f"Balance global de la comparativa: ML {victorias['ml']} · DL {victorias['dl']} "
        f"de {len(comparativa)} métricas (calidad + coste + explicabilidad). "
        "El ML clásico conserva la ventaja de explicabilidad (reglas con soporte, "
        "confianza y lift), mientras que el Attention-GRU aprende secuencias y "
        "puede recomendar recompras que el baseline excluye por diseño."
    )

    return {
        "titulo": titulo,
        "detalle": detalle,
        "ganador_calidad": ganador_calidad,
        "ganador_operacion": ganador_operacion,
        "victorias": victorias,
        "mas_eficiente": mas_eficiente,
        "titulo_eficiencia": titulo_eficiencia,
    }


# ---------------------------------------------------------------------------
# Evaluación del cliente simulado
# ---------------------------------------------------------------------------
def _resultado_cliente(
    cliente_id: int | None,
    cliente_en_datos: bool,
    cliente_nombre: str | None,
    cliente_zona: str | None,
    filas_cliente_global: pd.DataFrame,
    ids_validos: list[int],
    objetivos: list[str],
    es_recompra: list[bool],
    predicciones_ml: list[list[str]],
    detalle_ml: list[list[dict[str, Any]]],
    predicciones_dl: list[list[str]] | None,
    confianza_dl: list[float] | None,
    dl_disponible: bool,
    motivo_dl: str | None,
    cliente2idx: dict[Any, Any],
) -> dict[str, Any] | None:
    if cliente_id is None:
        return None

    base = {
        "cliente_id": int(cliente_id),
        "nombre": cliente_nombre,
        "zona": cliente_zona,
        "evaluado": False,
    }

    if not cliente_en_datos:
        return {
            **base,
            "motivo": (
                f"El cliente {cliente_id} no aparece en el histórico de ventas; "
                "el benchmark se calcula con el contexto de la zona o global."
            ),
        }

    if cliente_id not in ids_validos:
        total_compras = int(len(filas_cliente_global))
        return {
            **base,
            "historial_compras": total_compras,
            "motivo": (
                f"El cliente tiene {total_compras} compra(s) en el histórico; "
                f"se requieren al menos {MIN_HISTORY + 1} para reservar la última "
                "como holdout y evaluar con el historial previo."
            ),
        }

    indice = ids_validos.index(cliente_id)
    objetivo = objetivos[indice]
    ml_top = predicciones_ml[indice]
    ml_hit = objetivo in ml_top
    ml_pos = ml_top.index(objetivo) if ml_hit else None
    ml_ndcg = round(1.0 / math.log2(ml_pos + 2), 4) if ml_pos is not None else 0.0

    dl_info: dict[str, Any] | None = None
    if dl_disponible and predicciones_dl is not None:
        dl_top = predicciones_dl[indice]
        dl_hit = objetivo in dl_top
        dl_pos = dl_top.index(objetivo) if dl_hit else None
        dl_ndcg = round(1.0 / math.log2(dl_pos + 2), 4) if dl_pos is not None else 0.0
        dl_info = {
            "disponible": True,
            "top5": dl_top[:K_EVAL],
            "hit": bool(dl_hit),
            "posicion": (int(dl_pos) + 1) if dl_pos is not None else None,
            "ndcg": dl_ndcg,
            "precision": round((1.0 / K_EVAL) if dl_hit else 0.0, 4),
            "confianza_pct": (
                round(float(confianza_dl[indice]), 2)
                if confianza_dl is not None and indice < len(confianza_dl)
                else None
            ),
            "en_vocabulario": bool(cliente_id in cliente2idx),
        }
    elif not dl_disponible:
        dl_info = {"disponible": False, "motivo": motivo_dl}

    if dl_info is None or not dl_info.get("disponible"):
        ganador = "ml"
        detalle = (
            "Deep Learning no está disponible; se muestra el resultado del cliente "
            "con el motor ML clásico."
        )
    else:
        dl_hit = bool(dl_info["hit"])
        if ml_hit and not dl_hit:
            ganador = "ml"
            detalle = (
                f"ML acertó en la posición {ml_pos + 1}; Deep Learning no incluyó "
                "el producto objetivo en su Top-5."
            )
        elif dl_hit and not ml_hit:
            ganador = "dl"
            detalle = (
                f"Deep Learning acertó en la posición {dl_info['posicion']}; ML no "
                "incluyó el producto objetivo en su Top-5."
            )
        elif ml_hit and dl_hit:
            if ml_pos is not None and dl_info["posicion"] is not None:
                if ml_pos + 1 < dl_info["posicion"]:
                    ganador = "ml"
                    detalle = (
                        f"Ambos acertaron; ML lo ubicó mejor (posición {ml_pos + 1} "
                        f"frente a {dl_info['posicion']} de DL)."
                    )
                elif dl_info["posicion"] < ml_pos + 1:
                    ganador = "dl"
                    detalle = (
                        f"Ambos acertaron; DL lo ubicó mejor (posición {dl_info['posicion']} "
                        f"frente a {ml_pos + 1} de ML)."
                    )
                else:
                    ganador = "empate"
                    detalle = f"Ambos acertaron en la misma posición ({ml_pos + 1})."
        else:
            ganador = "empate"
            detalle = "Ninguno de los dos motores incluyó el producto objetivo en su Top-5."

    return {
        **base,
        "evaluado": True,
        "historial_compras": int(len(filas_cliente_global)),
        "historial_modelo": int(len(filas_cliente_global) - 1),
        "producto_objetivo": objetivo,
        "es_recompra": bool(es_recompra[indice]),
        "en_vocabulario_dl": bool(cliente_id in cliente2idx),
        "ml": {
            "top5": ml_top[:K_EVAL],
            "detalle": detalle_ml[indice],
            "hit": bool(ml_hit),
            "posicion": (int(ml_pos) + 1) if ml_pos is not None else None,
            "ndcg": ml_ndcg,
            "precision": round((1.0 / K_EVAL) if ml_hit else 0.0, 4),
        },
        "dl": dl_info,
        "ganador": ganador,
        "detalle": detalle,
    }


# ---------------------------------------------------------------------------
# Orquestación
# ---------------------------------------------------------------------------
def _evaluar(sample: int, zona: str | None = None, cliente_id: int | None = None) -> dict[str, Any]:
    df_global = _preparar(_cargar_datos())

    zona_solicitada = (zona or "").strip().upper() or None
    if cliente_id is not None:
        try:
            cliente_id = int(cliente_id)
        except (TypeError, ValueError):
            raise ValueError("El identificador de cliente debe ser un entero.")
        if cliente_id < 0:
            raise ValueError("El identificador de cliente no puede ser negativo.")

    tiene_zona = "zona" in df_global.columns
    zona_serie_global = (
        df_global["zona"].astype(str).str.strip().str.upper()
        if tiene_zona
        else pd.Series([], dtype=str)
    )
    zonas_disponibles = sorted(
        {valor for valor in zona_serie_global if valor and valor.lower() != "nan"}
    ) if tiene_zona else []

    filas_cliente_global = (
        df_global[df_global["cliente_id"] == cliente_id]
        if cliente_id is not None
        else df_global.iloc[0:0]
    )
    cliente_en_datos = cliente_id is not None and not filas_cliente_global.empty
    cliente_nombre = None
    cliente_zona = None
    if cliente_en_datos:
        if "cliente" in df_global.columns:
            valor_nombre = filas_cliente_global["cliente"].dropna()
            if not valor_nombre.empty:
                cliente_nombre = str(valor_nombre.iloc[0])
        if tiene_zona:
            valores_zona = filas_cliente_global["zona"].dropna().astype(str).str.strip()
            if not valores_zona.empty:
                cliente_zona = valores_zona.iloc[0].upper()

    # ------------------------------------------------------------------
    # Resolución del contexto: cliente -> su zona -> zona solicitada -> global
    # ------------------------------------------------------------------
    motivos: list[str] = []
    ajuste_zona = "global"
    zona_objetivo: str | None = None

    if cliente_en_datos and cliente_zona:
        zona_objetivo = cliente_zona
        if zona_solicitada and zona_solicitada != cliente_zona:
            ajuste_zona = "cliente"
            motivos.append(
                f'La zona solicitada "{zona_solicitada}" no coincide con la zona del '
                f'cliente ({cliente_zona}); se prioriza la zona del cliente simulado.'
            )
        else:
            ajuste_zona = "exacta"
    elif zona_solicitada:
        if not tiene_zona:
            raise RuntimeError("El dataset no tiene columna 'zona' para filtrar la evaluación.")
        if zona_solicitada in zonas_disponibles:
            zona_objetivo = zona_solicitada
            ajuste_zona = "exacta"
        else:
            for nombre in zonas_disponibles:
                if nombre in zona_solicitada or zona_solicitada in nombre:
                    zona_objetivo = nombre
                    ajuste_zona = "aproximada"
                    break
            if zona_objetivo is None:
                ajuste_zona = "global"
                motivos.append(
                    f'No hay compras registradas para la zona "{zona_solicitada}"; '
                    "se evalúa el contexto global."
                )

    df_contexto = df_global
    zona_efectiva: str | None = None
    ambito = "global"

    if zona_objetivo and tiene_zona:
        df_zona = df_global[zona_serie_global == zona_objetivo].copy()
        if not df_zona.empty:
            train_zona, test_zona = _construir_holdout(df_zona)
            evaluables_zona = len(_ids_evaluables(train_zona, test_zona))
            if evaluables_zona >= MIN_SCENARIO:
                df_contexto = df_zona
                zona_efectiva = zona_objetivo
                ambito = "zona"
            else:
                if ajuste_zona != "cliente":
                    ajuste_zona = "global"
                motivos.append(
                    f"La zona {zona_objetivo} solo tiene {evaluables_zona} cliente(s) "
                    f"evaluable(s) (mínimo {MIN_SCENARIO}); se usa el contexto global como respaldo."
                )
        else:
            if ajuste_zona != "cliente":
                ajuste_zona = "global"
            motivos.append(
                f'No hay compras registradas para la zona "{zona_objetivo}"; '
                "se evalúa el contexto global."
            )
    elif not zona_solicitada and not cliente_en_datos:
        motivos.append("Sin zona ni cliente especificados; se evalúa el dataset completo.")

    # ------------------------------------------------------------------
    # Holdout del contexto y muestra (incluye siempre al cliente simulado)
    # ------------------------------------------------------------------
    train, test = _construir_holdout(df_contexto)
    ids = _muestrear(
        test,
        train,
        sample,
        must_include=cliente_id if cliente_en_datos else None,
    )
    if not ids:
        raise RuntimeError("No hay clientes con historial suficiente para evaluar.")

    mapa_id_nombre = (
        df_contexto.drop_duplicates("producto_id").set_index("producto_id")["producto"].to_dict()
    )
    catalogo = sorted(set(df_contexto["producto"].astype(str)))
    columnas_meta = ["producto", "producto_id", "mes"]
    if tiene_zona:
        columnas_meta.append("zona")
    meta_test = test.set_index("cliente_id")[columnas_meta].to_dict("index")
    grupos = {cid: grupo for cid, grupo in train.groupby("cliente_id", sort=False)}
    col_zona = "zona" if "zona" in train.columns else ("vendedor" if "vendedor" in train.columns else "")

    # ---------------------------- Baseline ML ----------------------------
    reglas, cluster_dict, motor_contenido, ml_entrenamiento_ms = _entrenar_ml(train)
    reglas_lista = _reglas_como_lista(reglas)
    popularidad = _popularidad_por_cluster(train, cluster_dict)

    objetivos: list[str] = []
    es_recompra: list[bool] = []
    predicciones_ml: list[list[str]] = []
    detalle_ml_por_cliente: list[list[dict[str, Any]]] = []
    registros_dl: list[dict[str, Any]] = []
    ids_validos: list[int] = []

    inicio_ml = time.perf_counter()
    for cliente in ids:
        grupo = grupos.get(cliente)
        meta = meta_test.get(cliente)
        if grupo is None or meta is None or len(grupo) < MIN_HISTORY:
            continue

        historial_nombres = grupo["producto"].astype(str).tolist()
        historial_set = set(historial_nombres)
        objetivo = str(meta["producto"])
        cluster_id = int(cluster_dict.get(cliente, 0))
        zona_activa = (
            str(meta.get("zona") or "GLOBAL")
            if col_zona
            else (cliente_zona or "GLOBAL")
        )

        detalle_cliente = _top5_ml_detalle(
            grupo,
            cluster_id,
            reglas_lista,
            popularidad,
            motor_contenido,
            train,
            col_zona,
            zona_activa,
        )
        predicciones_ml.append([item["producto"] for item in detalle_cliente])
        detalle_ml_por_cliente.append(detalle_cliente)
        objetivos.append(objetivo)
        es_recompra.append(objetivo in historial_set)
        ids_validos.append(cliente)
        registros_dl.append(
            {
                "cliente_id": cliente,
                "historial_ids": grupo["producto_id"].tolist(),
                "mes": meta.get("mes", 1),
            }
        )
    ml_inferencia_ms = (time.perf_counter() - inicio_ml) * 1000.0 / max(1, len(predicciones_ml))

    metricas_ml_todos = _metricas(predicciones_ml, objetivos, catalogo)

    tamano_ml_kb = (
        round(len(reglas.to_csv(index=False).encode("utf-8")) / 1024.0, 2)
        if len(reglas)
        else 0.0
    )
    operacion_ml = {
        "entrenamiento_ms": round(ml_entrenamiento_ms, 2),
        "inferencia_ms": round(ml_inferencia_ms, 3),
        "reglas": int(len(reglas)),
        "clusters": int(len(set(cluster_dict.values()))) if cluster_dict else 0,
        "parametros": None,
        "tamano_kb": tamano_ml_kb,
    }

    # ---------------------------- Deep Learning ----------------------------
    dl, motivo_dl = _cargar_dl()
    predicciones_dl: list[list[str]] | None = None
    confianza_dl: list[float] | None = None
    operacion_dl = None
    confianza_media_dl = None
    clientes_en_vocabulario = 0

    if dl is not None:
        predicciones_dl_raw, dl_inferencia_ms = _predecir_dl(dl, registros_dl, mapa_id_nombre)
        predicciones_dl = [top for top, _ in predicciones_dl_raw]
        confianza_dl = [confianza * 100.0 for _, confianza in predicciones_dl_raw]
        confianza_media_dl = round(float(np.mean(confianza_dl)), 2) if confianza_dl else None

        operacion_dl = {
            "entrenamiento_ms": None,
            "epocas": int(dl["checkpoint"].get("epoch", 0) or 0),
            "inferencia_ms": round(dl_inferencia_ms, 3),
            "parametros": dl["parametros"],
            "tamano_kb": round(dl["ruta"].stat().st_size / 1024.0, 2),
            "clientes_en_vocabulario": 0,
        }

    metricas_dl_todos = (
        _metricas(predicciones_dl, objetivos, catalogo)
        if predicciones_dl is not None
        else None
    )

    # ---------------------------- Escenarios ----------------------------
    # El 75% de las "siguientes compras" son recompras del mismo producto. El
    # baseline Apriori las excluye por diseño, así que se reporta un escenario
    # adicional SIN recompras para comparar el descubrimiento de productos
    # nuevos en igualdad de condiciones.
    cliente2idx = (dl["checkpoint"].get("cliente2idx") or {}) if dl is not None else {}
    indices_todos = list(range(len(objetivos)))
    indices_nuevos = [i for i, recompra in enumerate(es_recompra) if not recompra]
    indices_vocabulario = [
        indice for indice, cliente in enumerate(ids_validos)
        if int(cliente) in cliente2idx
    ]
    clientes_en_vocabulario = len(indices_vocabulario)

    if operacion_dl is not None:
        operacion_dl["clientes_en_vocabulario"] = clientes_en_vocabulario

    definiciones = [
        ("todos", "Todos los clientes", indices_todos),
        ("productos_nuevos", "Solo productos nuevos (sin recompra)", indices_nuevos),
        ("vocabulario_dl", "Clientes conocidos por el Deep Learning", indices_vocabulario),
    ]

    escenarios: dict[str, Any] = {}
    for clave, etiqueta, indices in definiciones:
        if len(indices) < MIN_SCENARIO:
            escenarios[clave] = {
                "etiqueta": etiqueta,
                "disponible": False,
                "clientes": len(indices),
                "motivo": "Sin muestras suficientes para este escenario.",
            }
            continue

        metricas_ml_escenario = _metricas(
            [predicciones_ml[i] for i in indices],
            [objetivos[i] for i in indices],
            catalogo,
        )
        metricas_dl_escenario = (
            _metricas(
                [predicciones_dl[i] for i in indices],
                [objetivos[i] for i in indices],
                catalogo,
            )
            if predicciones_dl is not None
            else None
        )
        comparativa_escenario = _comparativa(
            metricas_ml_escenario, metricas_dl_escenario, operacion_ml, operacion_dl
        )
        escenarios[clave] = {
            "etiqueta": etiqueta,
            "disponible": True,
            "clientes": len(indices),
            "ml": metricas_ml_escenario,
            "dl": metricas_dl_escenario,
            "comparativa": comparativa_escenario,
            "veredicto": _veredicto(comparativa_escenario, metricas_dl_escenario is not None),
        }

    principal = escenarios.get("todos", {})
    if principal.get("disponible"):
        comparativa = principal.get("comparativa", [])
        veredicto_principal = principal.get("veredicto")
    else:
        comparativa = _comparativa(metricas_ml_todos, metricas_dl_todos, operacion_ml, operacion_dl)
        veredicto_principal = _veredicto(comparativa, metricas_dl_todos is not None)

    # ---------------------------- Cliente simulado ----------------------------
    cliente_resultado = _resultado_cliente(
        cliente_id=cliente_id,
        cliente_en_datos=cliente_en_datos,
        cliente_nombre=cliente_nombre,
        cliente_zona=cliente_zona,
        filas_cliente_global=filas_cliente_global,
        ids_validos=ids_validos,
        objetivos=objetivos,
        es_recompra=es_recompra,
        predicciones_ml=predicciones_ml,
        detalle_ml=detalle_ml_por_cliente,
        predicciones_dl=predicciones_dl,
        confianza_dl=confianza_dl,
        dl_disponible=dl is not None,
        motivo_dl=motivo_dl,
        cliente2idx=cliente2idx,
    )

    cliente_evaluado = bool(cliente_resultado and cliente_resultado.get("evaluado"))
    motivo_ajuste = " ".join(motivos).strip() or None
    tipo_contexto = (
        "cliente_zona"
        if cliente_id is not None
        else ("zona" if zona_solicitada else "global")
    )

    return {
        "generado_en": datetime.now(timezone.utc).isoformat(),
        "dataset": {
            "zona": zona_efectiva,
            "zona_solicitada": zona_solicitada,
            "ajuste_zona": ajuste_zona,
            "motivo_ajuste_zona": motivo_ajuste,
            "ambito": ambito,
            "compras": int(len(df_contexto)),
            "clientes": int(df_contexto["cliente_id"].nunique()),
            "productos": int(df_contexto["producto"].nunique()),
            "clientes_evaluados": len(objetivos),
            "clientes_en_vocabulario_dl": clientes_en_vocabulario,
            "recompra_pct": round(sum(es_recompra) * 100.0 / max(1, len(objetivos)), 1),
            "cliente_id": int(cliente_id) if cliente_id is not None else None,
            "cliente_nombre": cliente_nombre,
            "cliente_zona": cliente_zona,
            "cliente_evaluado": cliente_evaluado,
        },
        "contexto": {
            "tipo": tipo_contexto,
            "ambito": ambito,
            "zona_solicitada": zona_solicitada,
            "zona_efectiva": zona_efectiva,
            "zona_cliente": cliente_zona,
            "cliente_id": int(cliente_id) if cliente_id is not None else None,
            "cliente_nombre": cliente_nombre,
            "cliente_evaluado": cliente_evaluado,
            "motivo_cliente": (
                cliente_resultado.get("motivo")
                if cliente_resultado and not cliente_resultado.get("evaluado")
                else None
            ),
            "ajuste_zona": ajuste_zona,
            "motivo_ajuste_zona": motivo_ajuste,
        },
        "cliente": cliente_resultado,
        "protocolo": {
            "tipo": "holdout_ultima_compra",
            "k": K_EVAL,
            "historial_minimo": MIN_HISTORY,
            "entrenamiento_ml": (
                "sin las compras del holdout del contexto (sin fuga de datos); "
                "Apriori táctico + K-Means + contenido TF-IDF + filtros de seguridad"
            ),
            "entrenamiento_dl": "checkpoint entrenado offline con train.py",
            "nota": (
                "El baseline ML reproduce el pipeline del notebook y se reentrena en "
                "esta evaluación excluyendo la última compra de cada cliente del "
                "contexto. El checkpoint DL se cargó tal como fue entrenado offline "
                "con un split por cliente: si algún cliente evaluado formó parte de "
                "su conjunto de entrenamiento, sus métricas deben leerse como cota "
                "optimista. Las métricas de la zona corresponden a la cartera del "
                "contexto; el cliente simulado se destaca con su propio holdout."
            ),
        },
        "modelos": {
            "ml": {
                "nombre": "Machine Learning clásico",
                "tecnologia": "Apriori + K-Means + Contenido TF-IDF + Regresión polinomial",
                "disponible": True,
                "metricas": metricas_ml_todos,
                "operacion": operacion_ml,
                "explicabilidad": 95,
                "nota_explicabilidad": "Cada sugerencia cita la regla con soporte, confianza y lift.",
            },
            "dl": {
                "nombre": "Deep Learning",
                "tecnologia": "Attention-GRU (embeddings de producto, cliente y mes)",
                "disponible": dl is not None,
                "motivo_no_disponible": motivo_dl,
                "metricas": metricas_dl_todos,
                "operacion": operacion_dl,
                "explicabilidad": 60 if dl is not None else None,
                "nota_explicabilidad": (
                    "Los pesos de atención indican qué compras influyeron, pero la "
                    "justificación es post-hoc, no una regla verificable."
                ),
                "confianza_media_pct": confianza_media_dl,
                "checkpoint": (
                    {
                        "epoca": int(dl["checkpoint"].get("epoch", 0) or 0),
                        "hr_val": round(float(dl["checkpoint"].get("hr_val", 0.0)) * 100, 2),
                        "ndcg_val": round(float(dl["checkpoint"].get("ndcg_val", 0.0)), 4),
                    }
                    if dl is not None
                    else None
                ),
            },
        },
        "escenarios": escenarios,
        "comparativa": comparativa,
        "veredicto": veredicto_principal or _veredicto(comparativa, dl is not None),
    }


def evaluar_versus(
    sample: int = DEFAULT_SAMPLE,
    force_refresh: bool = False,
    zona: str | None = None,
    cliente_id: int | None = None,
) -> dict[str, Any]:
    """
    Punto de entrada público. Cachea el resultado durante CACHE_TTL_S segundos
    para no recalcular el benchmark en cada visita a la vista.

    `zona` acota la evaluación a una zona comercial y `cliente_id` incorpora el
    holdout del cliente simulado (su zona real tiene prioridad). Sin contexto
    se evalúa el dataset completo. El resultado siempre informa el ámbito
    efectivo y si hubo respaldo global por falta de datos.
    """
    try:
        sample = int(sample)
    except (TypeError, ValueError):
        sample = DEFAULT_SAMPLE
    sample = max(10, min(1000, sample))

    zona_normalizada = (zona or "").strip().upper() or None
    cliente_normalizado: int | None = None
    if cliente_id is not None and str(cliente_id).strip() != "":
        try:
            cliente_normalizado = int(cliente_id)
        except (TypeError, ValueError):
            raise ValueError("El identificador de cliente debe ser un entero.")
        if cliente_normalizado < 0:
            raise ValueError("El identificador de cliente no puede ser negativo.")

    clave = (sample, zona_normalizada, cliente_normalizado)

    ahora = time.time()
    en_cache = _CACHE.get(clave)
    if en_cache and not force_refresh and (ahora - en_cache[0]) < CACHE_TTL_S:
        resultado = dict(en_cache[1])
        resultado["cache"] = True
        return resultado

    resultado = _evaluar(sample, zona_normalizada, cliente_normalizado)
    resultado["cache"] = False
    _CACHE[clave] = (ahora, resultado)
    return resultado
