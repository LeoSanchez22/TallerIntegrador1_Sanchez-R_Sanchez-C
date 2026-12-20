'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  BrainCircuit,
  CheckCircle2,
  Clock,
  Cpu,
  GitCompareArrows,
  HardDrive,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Target,
  Trophy,
  Zap
} from 'lucide-react'
import { fetchWithAuth } from '../lib/apiClient'

const ML_COLOR = '#113F9C'
const DL_COLOR = '#8B5CF6'

type Unidad = '%' | 'índice' | 'ms' | 'KB' | '0-100'

interface Metrica {
  hit_rate: number
  ndcg: number
  precision: number
  cobertura: number
  aciertos: number
  evaluados: number
}

interface Fila {
  metrica: string
  ml: number | null
  dl: number | null
  unidad: Unidad
  familia: 'calidad' | 'operacion' | 'explicabilidad'
  mejor: 'mayor' | 'menor'
  ganador: 'ml' | 'dl' | 'empate'
  delta: number | null
}

interface Veredicto {
  titulo: string
  detalle: string
  ganador_calidad: 'ml' | 'dl' | 'empate'
  ganador_operacion: 'ml' | 'dl' | 'empate'
  victorias: { ml: number; dl: number }
}

interface Escenario {
  etiqueta: string
  disponible: boolean
  clientes: number
  motivo?: string
  ml?: Metrica
  dl?: Metrica | null
  comparativa?: Fila[]
  veredicto?: Veredicto
}

interface VersusData {
  generado_en: string
  cache: boolean
  dataset: {
    zona: string | null
    zona_solicitada: string | null
    ajuste_zona: 'exacta' | 'aproximada' | 'global'
    compras: number
    clientes: number
    productos: number
    clientes_evaluados: number
    clientes_en_vocabulario_dl: number
    recompra_pct: number
  }
  protocolo: { k: number; nota: string }
  modelos: {
    ml: {
      metricas: Metrica
      operacion: { entrenamiento_ms: number; inferencia_ms: number; reglas: number; clusters: number; tamano_kb: number }
    }
    dl: {
      disponible: boolean
      motivo_no_disponible: string | null
      metricas: Metrica | null
      operacion: { inferencia_ms: number; parametros: number; tamano_kb: number; epocas: number } | null
    }
  }
  escenarios: Record<string, Escenario>
}

const fmtPct = (valor: number | null | undefined) =>
  valor === null || valor === undefined ? '—' : `${(valor * 100).toFixed(1)}%`

const fmtNum = (valor: number | null | undefined) =>
  valor === null || valor === undefined ? '—' : valor.toLocaleString('es-PE')

function WinnerBadge({ ganador }: { ganador: 'ml' | 'dl' | 'empate' }) {
  if (ganador === 'empate') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400">
        Empate
      </span>
    )
  }
  const esDl = ganador === 'dl'
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider border ${
        esDl
          ? 'bg-violet-500/10 text-violet-600 dark:text-violet-300 border-violet-500/30'
          : 'bg-sophia-blue/10 text-sophia-blue dark:text-sophia-blue-300 border-sophia-blue/30'
      }`}
    >
      <Trophy className="w-2.5 h-2.5" />
      {esDl ? 'DL' : 'ML'}
    </span>
  )
}

interface VersusPanelProps {
  /** Zona comercial seleccionada en los filtros de cartera. */
  zona: string
  /** Nombre de la institución simulada, solo para contextualizar el encabezado. */
  cliente?: string
  /** Se activa cuando ya existe un resultado de simulación. */
  activo: boolean
}

export default function VersusPanel({ zona, cliente, activo }: VersusPanelProps) {
  const [data, setData] = useState<VersusData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [escenario, setEscenario] = useState('todos')
  const abortRef = useRef<AbortController | null>(null)
  // Referencia al escenario activo para validarlo tras una recarga sin
  // re-disparar la petición cada vez que el usuario cambia de escenario.
  const escenarioRef = useRef(escenario)
  useEffect(() => {
    escenarioRef.current = escenario
  }, [escenario])

  const cargar = useCallback(
    async (forzar = false) => {
      if (!activo) return
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      setError(null)

      try {
        const params = new URLSearchParams({ sample: '250' })
        if (zona) params.set('zona', zona)
        if (forzar) params.set('refresh', '1')

        const respuesta = await fetchWithAuth(`/api/model/versus?${params.toString()}`, {
          signal: controller.signal
        })

        if (!respuesta.ok) {
          const cuerpo = await respuesta.json().catch(() => ({}))
          if (respuesta.status === 403) {
            throw new Error('El benchmark del modelo está reservado al Admin General.')
          }
          throw new Error(cuerpo.details || cuerpo.error || `El servidor respondió ${respuesta.status}`)
        }

        const cuerpo = (await respuesta.json()) as VersusData
        setData(cuerpo)
        if (!cuerpo.escenarios?.[escenarioRef.current]?.disponible) {
          const primero = Object.keys(cuerpo.escenarios || {}).find(
            (clave) => cuerpo.escenarios[clave]?.disponible
          )
          if (primero) setEscenario(primero)
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return
        setError(err?.message || 'No se pudo calcular el benchmark ML vs DL.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    },
    [activo, zona]
  )

  useEffect(() => {
    if (!activo) return
    cargar(false)
    return () => abortRef.current?.abort()
  }, [activo, zona, cargar])

  // Sin resultado de simulación no se muestra nada: el versus es parte del
  // entregable de la simulación, no un módulo que ocupe espacio antes de ella.
  if (!activo) return null

  const esc = data?.escenarios?.[escenario]
  const dlDisponible = Boolean(data?.modelos?.dl?.disponible)
  const archivo = `zona ${zona || 'global'}`

  return (
    <section className="bg-white dark:bg-neutral-900/60 border border-neutral-200 dark:border-neutral-800 rounded-3xl shadow-sm overflow-hidden animate-fadeIn">
      {/* Encabezado */}
      <div className="p-5 sm:p-6 border-b border-neutral-200 dark:border-neutral-800 bg-gradient-to-r from-sophia-blue/5 via-transparent to-violet-500/5">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-sophia-blue/10 border border-sophia-blue/20 text-sophia-blue flex items-center justify-center flex-shrink-0">
              <GitCompareArrows className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-[0.2em] font-black text-sophia-blue dark:text-sophia-blue-300">
                Versus del modelo · {archivo}
              </p>
              <h3 className="text-base sm:text-lg font-black text-neutral-900 dark:text-white leading-tight">
                Machine Learning clásico <span className="text-neutral-400 dark:text-neutral-600">vs</span> Deep Learning
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                Calculado sobre el mismo holdout de {cliente ? `${cliente} · ` : ''}
                {zona ? `zona ${zona}` : 'todas las zonas'}.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => cargar(true)}
            disabled={loading}
            className="self-start inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-neutral-200 dark:border-neutral-800 text-[10px] font-black uppercase tracking-wider text-neutral-600 dark:text-neutral-300 hover:border-sophia-blue hover:text-sophia-blue transition-all disabled:opacity-50 min-h-[40px]"
          >
            {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Recalcular
          </button>
        </div>
      </div>

      {/* Cargando */}
      {loading && !data && (
        <div className="p-8 flex items-center gap-4">
          <Loader2 className="w-6 h-6 text-sophia-blue animate-spin flex-shrink-0" />
          <div>
            <p className="text-sm font-bold text-neutral-800 dark:text-neutral-200">
              Calculando el benchmark de la zona…
            </p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              La primera vez entrena Apriori + K-Means y carga el checkpoint Attention-GRU; luego queda en caché.
            </p>
          </div>
        </div>
      )}

      {/* Error */}
      {!loading && error && (
        <div className="p-5 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-amber-600 dark:text-amber-400">{error}</p>
            <button
              type="button"
              onClick={() => cargar(true)}
              className="mt-2 text-[10px] font-black uppercase tracking-wider text-sophia-blue hover:underline"
            >
              Reintentar
            </button>
          </div>
        </div>
      )}

      {/* Contenido */}
      {!loading && data && esc && (
        <div className="p-5 sm:p-6 space-y-5">
          {!dlDisponible && (
            <p className="text-xs text-amber-600 dark:text-amber-400 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
              {data.modelos.dl.motivo_no_disponible || 'Checkpoint Deep Learning no disponible.'} Se muestran solo las métricas del motor ML.
            </p>
          )}

          {data.dataset.zona_solicitada && data.dataset.ajuste_zona !== 'exacta' && (
            <p className="text-[11px] text-neutral-500 dark:text-neutral-400 bg-neutral-100/70 dark:bg-neutral-950/40 border border-neutral-200 dark:border-neutral-800 rounded-xl px-3 py-2">
              {data.dataset.ajuste_zona === 'aproximada'
                ? `El selector usa "${data.dataset.zona_solicitada}"; el benchmark se calculó con la zona base ${data.dataset.zona}.`
                : `Aún no hay compras registradas para "${data.dataset.zona_solicitada}"; se muestra la evaluación global del modelo.`}
            </p>
          )}

          {/* Escenarios */}
          <div className="flex flex-wrap gap-2">
            {Object.entries(data.escenarios).map(([clave, item]) => (
              <button
                key={clave}
                type="button"
                onClick={() => setEscenario(clave)}
                disabled={!item.disponible}
                className={`px-3 py-2 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all min-h-[38px] ${
                  escenario === clave
                    ? 'bg-sophia-blue text-white shadow-sm'
                    : 'bg-neutral-100 dark:bg-neutral-950 text-neutral-600 dark:text-neutral-400 hover:text-sophia-blue'
                } disabled:opacity-40 disabled:cursor-not-allowed`}
              >
                {item.etiqueta}
                <span className="ml-1.5 opacity-70">({item.clientes})</span>
              </button>
            ))}
          </div>

          {!esc.disponible ? (
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              {esc.motivo || 'Sin muestras suficientes en esta zona para este escenario.'}
            </p>
          ) : (
            <>
              {/* KPIs */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { etiqueta: 'Hit Rate@5', ml: esc.ml?.hit_rate, dl: esc.dl?.hit_rate },
                  { etiqueta: 'NDCG@5', ml: esc.ml?.ndcg, dl: esc.dl?.ndcg },
                  { etiqueta: 'Precision@5', ml: esc.ml?.precision, dl: esc.dl?.precision }
                ].map((item) => {
                  const fila = esc.comparativa?.find((f) => f.metrica === item.etiqueta)
                  return (
                    <div
                      key={item.etiqueta}
                      className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-950/40 p-4"
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <span className="text-[9px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                          {item.etiqueta}
                        </span>
                        <WinnerBadge ganador={fila?.ganador || 'empate'} />
                      </div>
                      <div className="flex items-end justify-between gap-2">
                        <div>
                          <p className="text-[8px] uppercase tracking-widest font-black text-sophia-blue mb-0.5">ML</p>
                          <p className="text-xl font-black tabular-nums text-neutral-900 dark:text-white">
                            {fmtPct(item.ml)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-[8px] uppercase tracking-widest font-black text-violet-500 mb-0.5">DL</p>
                          <p className="text-xl font-black tabular-nums text-neutral-900 dark:text-white">
                            {fmtPct(item.dl)}
                          </p>
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 rounded-full bg-neutral-200/70 dark:bg-neutral-800 overflow-hidden flex">
                        <div
                          className="h-full"
                          style={{ width: `${Math.min(100, (item.ml ?? 0) * 100)}%`, backgroundColor: ML_COLOR }}
                        />
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-neutral-200/70 dark:bg-neutral-800 overflow-hidden flex">
                        <div
                          className="h-full"
                          style={{ width: `${Math.min(100, (item.dl ?? 0) * 100)}%`, backgroundColor: DL_COLOR }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* Veredicto */}
              {esc.veredicto && (
                <div className="rounded-2xl border border-sophia-blue/20 dark:border-sophia-blue/30 bg-sophia-blue/5 p-4 flex items-start gap-3">
                  <Trophy className="w-4 h-4 text-sophia-blue flex-shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-black text-neutral-900 dark:text-white">{esc.veredicto.titulo}</p>
                    <p className="text-[11px] text-neutral-600 dark:text-neutral-300 mt-1 leading-relaxed">
                      {esc.veredicto.detalle}
                    </p>
                  </div>
                </div>
              )}

              {/* Coste y cobertura */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { icono: Target, etiqueta: 'Clientes evaluados', valor: fmtNum(esc.clientes) },
                  {
                    icono: BrainCircuit,
                    etiqueta: 'En vocabulario DL',
                    valor: `${fmtNum(data.dataset.clientes_en_vocabulario_dl)} / ${fmtNum(data.dataset.clientes_evaluados)}`
                  },
                  { icono: RefreshCw, etiqueta: 'Recompras en test', valor: `${data.dataset.recompra_pct}%` },
                  { icono: Layers, etiqueta: 'Productos de la zona', valor: fmtNum(data.dataset.productos) }
                ].map((item) => (
                  <div key={item.etiqueta} className="rounded-xl border border-neutral-200 dark:border-neutral-800 p-3">
                    <item.icono className="w-3.5 h-3.5 text-neutral-400 mb-1" />
                    <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">{item.valor}</p>
                    <p className="text-[8px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                      {item.etiqueta}
                    </p>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  {
                    icono: Zap,
                    etiqueta: 'Latencia (por cliente)',
                    ml: `${data.modelos.ml.operacion.inferencia_ms.toFixed(2)} ms`,
                    dl: data.modelos.dl.operacion ? `${data.modelos.dl.operacion.inferencia_ms.toFixed(2)} ms` : '—'
                  },
                  {
                    icono: HardDrive,
                    etiqueta: 'Artefacto',
                    ml: data.modelos.ml.operacion.tamano_kb >= 1024
                      ? `${(data.modelos.ml.operacion.tamano_kb / 1024).toFixed(1)} MB`
                      : `${data.modelos.ml.operacion.tamano_kb.toFixed(1)} KB`,
                    dl: data.modelos.dl.operacion ? `${data.modelos.dl.operacion.tamano_kb.toFixed(0)} KB` : '—'
                  },
                  {
                    icono: Clock,
                    etiqueta: 'Entrenamiento',
                    ml: `${(data.modelos.ml.operacion.entrenamiento_ms / 1000).toFixed(1)} s`,
                    dl: data.modelos.dl.operacion ? `${data.modelos.dl.operacion.epocas} épocas` : '—'
                  },
                  {
                    icono: Cpu,
                    etiqueta: 'Complejidad',
                    ml: `${fmtNum(data.modelos.ml.operacion.reglas)} reglas`,
                    dl: data.modelos.dl.operacion ? `${fmtNum(data.modelos.dl.operacion.parametros)} parámetros` : '—'
                  }
                ].map((item) => (
                  <div key={item.etiqueta} className="rounded-xl border border-neutral-200 dark:border-neutral-800 p-3">
                    <item.icono className="w-3.5 h-3.5 text-neutral-400 mb-1" />
                    <p className="text-[8px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500 mb-1">
                      {item.etiqueta}
                    </p>
                    <p className="text-[11px] font-bold text-sophia-blue dark:text-sophia-blue-300 tabular-nums">ML · {item.ml}</p>
                    <p className="text-[11px] font-bold text-violet-600 dark:text-violet-300 tabular-nums">DL · {item.dl}</p>
                  </div>
                ))}
              </div>

              {/* Nota metodológica */}
              <details className="group rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50/60 dark:bg-neutral-950/30 p-3">
                <summary className="flex items-center gap-2 cursor-pointer list-none">
                  <ShieldCheck className="w-3.5 h-3.5 text-sophia-blue" />
                  <span className="text-[10px] font-black uppercase tracking-widest text-neutral-600 dark:text-neutral-300">
                    Metodología y trazabilidad
                  </span>
                  <CheckCircle2 className="w-3 h-3 ml-auto text-emerald-500" />
                </summary>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-2 leading-relaxed">
                  {data.protocolo.nota} K = {data.protocolo.k}. Generado{' '}
                  {new Date(data.generado_en).toLocaleString('es-PE')}
                  {data.cache ? ' · resultado cacheado' : ' · cálculo reciente'}.
                </p>
              </details>

              {/* Enlace a la vista completa */}
              <div className="flex items-center justify-between gap-2 pt-1">
                <p className="text-[10px] text-neutral-400 dark:text-neutral-600">
                  {esc.clientes} clientes de la zona · muestra máxima 250
                </p>
                <a
                  href="/app/versus"
                  className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-sophia-blue hover:underline"
                >
                  <BarChart3 className="w-3 h-3" />
                  Ver comparativa completa
                </a>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
