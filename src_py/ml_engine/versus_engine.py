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

_CACHE: dict[tuple[int, str | None], tuple[float, dict[str, Any]]] = {}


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


def _muestrear(test: pd.DataFrame, train: pd.DataFrame, sample: int) -> list[int]:
    ids = sorted(set(test["cliente_id"]).intersection(set(train["cliente_id"])))
    if len(ids) > sample:
        rng = np.random.default_rng(42)
        ids = sorted(int(x) for x in rng.choice(ids, size=sample, replace=False))
    return ids


# ---------------------------------------------------------------------------
# Baseline ML clásico
# ---------------------------------------------------------------------------
def _entrenar_ml(train: pd.DataFrame):
    from ml_engine.apriori_engine import generar_reglas_apriori
    from ml_engine.kmeans_engine import segmentar_clientes_kmeans

    inicio = time.perf_counter()
    reglas = generar_reglas_apriori(train)
    # K-Means no puede pedir más clústeres que clientes: en zonas pequeñas
    # (o en el arranque con poca cartera) se reduce el número de segmentos.
    n_clientes = int(train["cliente_id"].nunique()) if "cliente_id" in train.columns else 0
    n_clusters = max(1, min(4, n_clientes))
    cluster_dict, _df_rfm, _volumenes = segmentar_clientes_kmeans(train, n_clusters=n_clusters)
    milisegundos = (time.perf_counter() - inicio) * 1000.0
    return reglas, cluster_dict, milisegundos


def _reglas_como_lista(reglas: pd.DataFrame) -> list[dict[str, Any]]:
    salida: list[dict[str, Any]] = []
    if reglas is None or reglas.empty:
        return salida
    for _, fila in reglas.iterrows():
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


def _top5_ml(
    historial_nombres: list[str],
    cluster_id: int,
    reglas: list[dict[str, Any]],
    popularidad: dict[int, list[str]],
) -> list[str]:
    """
    Réplica del ranking productivo: primero reglas Apriori aplicables (ordenadas
    por lift) y, si no alcanzan, los productos más frecuentes del clúster.
    """
    detonantes = set(historial_nombres)
    candidatos: dict[str, tuple[float, float, str]] = {}

    for regla in reglas:
        if not regla["antecedents"].issubset(detonantes):
            continue
        for consecuente in regla["consequents"]:
            if consecuente in detonantes:
                continue
            actual = candidatos.get(consecuente)
            if actual is None or regla["lift"] > actual[0]:
                candidatos[consecuente] = (regla["lift"], regla["confidence"], "apriori")

    if len(candidatos) < K_EVAL:
        for producto in popularidad.get(cluster_id, []):
            if producto in detonantes or producto in candidatos:
                continue
            candidatos[producto] = (0.99, 0.0, "kmeans")
            if len(candidatos) >= K_EVAL:
                break

    ranking = sorted(candidatos.items(), key=lambda elemento: (-elemento[1][0], elemento[0]))
    return [producto for producto, _ in ranking[:K_EVAL]]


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
            top_k = torch.topk(probabilidades, K_EVAL, dim=1)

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

    detalle = (
        f"Calidad: ML {familia_calidad['ml']} · DL {familia_calidad['dl']} de 4 métricas. "
        f"{detalle_operacion} "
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
    }


# ---------------------------------------------------------------------------
# Orquestación
# ---------------------------------------------------------------------------
def _evaluar(sample: int, zona: str | None = None) -> dict[str, Any]:
    df = _preparar(_cargar_datos())

    zona_solicitada = (zona or "").strip().upper() or None
    zona_efectiva: str | None = None
    ajuste_zona = "global"

    if zona_solicitada:
        if "zona" not in df.columns:
            raise RuntimeError("El dataset no tiene columna 'zona' para filtrar la evaluación.")

        zona_serie = df["zona"].astype(str).str.strip().str.upper()
        zonas_disponibles = sorted(
            {valor for valor in zona_serie if valor and valor.lower() != "nan"}
        )

        # Candidatas en orden de preferencia: coincidencia exacta y, después,
        # la zona base ("LIMA CENTRO" -> "LIMA"). Los selectores del frontend
        # pueden usar nombres más específicos que el dataset.
        candidatas: list[tuple[str, str]] = []
        if zona_solicitada in zonas_disponibles:
            candidatas.append((zona_solicitada, "exacta"))
        for nombre in zonas_disponibles:
            if nombre == zona_solicitada:
                continue
            if nombre in zona_solicitada or zona_solicitada in nombre:
                candidatas.append((nombre, "aproximada"))

        # Se elige la primera candidata con clientes evaluables suficientes
        # (con historial previo y compra en el holdout). Si ninguna llega al
        # mínimo, se evalúa el dataset completo y se informa el ajuste.
        for nombre, tipo in candidatas:
            subconjunto = df[zona_serie == nombre]
            train_c, test_c = _construir_holdout(subconjunto)
            evaluables = set(test_c["cliente_id"]).intersection(train_c["cliente_id"])
            if len(evaluables) >= MIN_SCENARIO:
                df = subconjunto.copy()
                zona_efectiva, ajuste_zona = nombre, tipo
                break

    train, test = _construir_holdout(df)

    ids = _muestrear(test, train, sample)
    if not ids:
        raise RuntimeError("No hay clientes con historial suficiente para evaluar.")

    mapa_id_nombre = (
        train.drop_duplicates("producto_id").set_index("producto_id")["producto"].to_dict()
    )
    catalogo = sorted(set(df["producto"].astype(str)))
    meta_test = test.set_index("cliente_id")[["producto", "producto_id", "mes"]].to_dict("index")
    grupos = {cid: grupo for cid, grupo in train.groupby("cliente_id", sort=False)}

    # ---------------------------- Baseline ML ----------------------------
    reglas, cluster_dict, ml_entrenamiento_ms = _entrenar_ml(train)
    reglas_lista = _reglas_como_lista(reglas)
    popularidad = _popularidad_por_cluster(train, cluster_dict)

    objetivos: list[str] = []
    es_recompra: list[bool] = []
    predicciones_ml: list[list[str]] = []
    registros_dl: list[dict[str, Any]] = []
    ids_validos: list[int] = []

    inicio_ml = time.perf_counter()
    for cliente_id in ids:
        grupo = grupos.get(cliente_id)
        meta = meta_test.get(cliente_id)
        if grupo is None or meta is None or len(grupo) < MIN_HISTORY:
            continue

        historial_nombres = grupo["producto"].astype(str).tolist()
        historial_set = set(historial_nombres)
        objetivo = str(meta["producto"])
        cluster_id = int(cluster_dict.get(cliente_id, 0))

        predicciones_ml.append(
            _top5_ml(historial_nombres, cluster_id, reglas_lista, popularidad)
        )
        objetivos.append(objetivo)
        es_recompra.append(objetivo in historial_set)
        ids_validos.append(cliente_id)
        registros_dl.append(
            {
                "cliente_id": cliente_id,
                "historial_ids": grupo["producto_id"].tolist(),
                "mes": meta.get("mes", 1),
            }
        )
    ml_inferencia_ms = (time.perf_counter() - inicio_ml) * 1000.0 / max(1, len(predicciones_ml))

    metricas_ml_todos = _metricas(predicciones_ml, objetivos, catalogo)

    tamano_ml_kb = round(len(reglas.to_csv(index=False).encode("utf-8")) / 1024.0, 2) if len(reglas) else 0.0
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
    operacion_dl = None
    confianza_media_dl = None
    clientes_en_vocabulario = 0

    if dl is not None:
        predicciones_dl_raw, dl_inferencia_ms = _predecir_dl(dl, registros_dl, mapa_id_nombre)
        predicciones_dl = [top for top, _ in predicciones_dl_raw]
        confianzas = [confianza for _, confianza in predicciones_dl_raw]
        confianza_media_dl = round(float(np.mean(confianzas)) * 100, 2) if confianzas else None

        operacion_dl = {
            "entrenamiento_ms": None,
            "epocas": int(dl["checkpoint"].get("epoch", 0) or 0),
            "inferencia_ms": round(dl_inferencia_ms, 3),
            "parametros": dl["parametros"],
            "tamano_kb": round(dl["ruta"].stat().st_size / 1024.0, 2),
            "clientes_en_vocabulario": 0,
        }

    # ---------------------------- Escenarios ----------------------------
    #
    # El 75% de las "siguientes compras" son recompras del mismo producto. El
    # baseline Apriori las excluye por diseño, así que se reporta un escenario
    # adicional SIN recompras para comparar el descubrimiento de productos
    # nuevos en igualdad de condiciones.
    cliente2idx = (dl["checkpoint"].get("cliente2idx") or {}) if dl is not None else {}
    indices_todos = list(range(len(objetivos)))
    indices_nuevos = [i for i, recompra in enumerate(es_recompra) if not recompra]
    indices_vocabulario = [
        indice for indice, cliente_id in enumerate(ids_validos)
        if int(cliente_id) in cliente2idx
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

    principal = escenarios["todos"]
    comparativa = principal.get("comparativa", [])
    metricas_dl = principal.get("dl")

    return {
        "generado_en": datetime.now(timezone.utc).isoformat(),
        "dataset": {
            "zona": zona_efectiva,
            "zona_solicitada": zona_solicitada,
            "ajuste_zona": ajuste_zona,
            "compras": int(len(df)),
            "clientes": int(df["cliente_id"].nunique()),
            "productos": int(df["producto"].nunique()),
            "clientes_evaluados": len(objetivos),
            "clientes_en_vocabulario_dl": clientes_en_vocabulario,
            "recompra_pct": round(sum(es_recompra) * 100.0 / max(1, len(objetivos)), 1),
        },
        "protocolo": {
            "tipo": "holdout_ultima_compra",
            "k": K_EVAL,
            "historial_minimo": MIN_HISTORY,
            "entrenamiento_ml": "sin las compras del holdout (sin fuga de datos)",
            "entrenamiento_dl": "checkpoint entrenado offline con train.py",
            "nota": (
                "El baseline ML se reentrena en esta evaluación excluyendo la última "
                "compra de cada cliente. El checkpoint DL se cargó tal como fue "
                "entrenado offline con un split por cliente: si algún cliente "
                "evaluado formó parte de su conjunto de entrenamiento, sus métricas "
                "deben leerse como cota optimista."
            ),
        },
        "modelos": {
            "ml": {
                "nombre": "Machine Learning clásico",
                "tecnologia": "Apriori + K-Means + Regresión polinomial",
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
                "metricas": metricas_dl,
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
        "veredicto": principal.get("veredicto", _veredicto(comparativa, dl is not None)),
    }


def evaluar_versus(
    sample: int = DEFAULT_SAMPLE,
    force_refresh: bool = False,
    zona: str | None = None,
) -> dict[str, Any]:
    """
    Punto de entrada público. Cachea el resultado durante CACHE_TTL_S segundos
    para no recalcular el benchmark en cada visita a la vista.

    `zona` acota la evaluación a una zona comercial (por ejemplo "LIMA"), para
    que el versus mostrado tras una simulación corresponda a la cartera que el
    usuario está analizando. Sin zona se evalúa el dataset completo.
    """
    try:
        sample = int(sample)
    except (TypeError, ValueError):
        sample = DEFAULT_SAMPLE
    sample = max(10, min(1000, sample))

    zona_normalizada = (zona or "").strip().upper() or None
    clave = (sample, zona_normalizada)

    ahora = time.time()
    en_cache = _CACHE.get(clave)
    if en_cache and not force_refresh and (ahora - en_cache[0]) < CACHE_TTL_S:
        resultado = dict(en_cache[1])
        resultado["cache"] = True
        return resultado

    resultado = _evaluar(sample, zona_normalizada)
    resultado["cache"] = False
    _CACHE[clave] = (ahora, resultado)
    return resultado
