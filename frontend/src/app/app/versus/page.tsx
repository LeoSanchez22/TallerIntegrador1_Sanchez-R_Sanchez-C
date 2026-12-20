'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  BrainCircuit,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  GitCompareArrows,
  HardDrive,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  Trophy,
  Zap
} from 'lucide-react'
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend
} from 'recharts'
import { fetchWithAuth } from '../../../lib/apiClient'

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

interface Escenario {
  etiqueta: string
  disponible: boolean
  clientes: number
  motivo?: string
  ml?: Metrica
  dl?: Metrica | null
  comparativa?: Fila[]
  veredicto?: {
    titulo: string
    detalle: string
    ganador_calidad: 'ml' | 'dl' | 'empate'
    ganador_operacion: 'ml' | 'dl' | 'empate'
    victorias: { ml: number; dl: number }
  }
}

interface VersusData {
  generado_en: string
  cache: boolean
  dataset: {
    compras: number
    clientes: number
    productos: number
    clientes_evaluados: number
    clientes_en_vocabulario_dl: number
    recompra_pct: number
  }
  protocolo: {
    tipo: string
    k: number
    historial_minimo: number
    entrenamiento_ml: string
    entrenamiento_dl: string
    nota: string
  }
  modelos: {
    ml: {
      nombre: string
      tecnologia: string
      disponible: boolean
      metricas: Metrica
      operacion: {
        entrenamiento_ms: number
        inferencia_ms: number
        reglas: number
        clusters: number
        parametros: number | null
        tamano_kb: number
      }
      explicabilidad: number
      nota_explicabilidad: string
    }
    dl: {
      nombre: string
      tecnologia: string
      disponible: boolean
      motivo_no_disponible: string | null
      metricas: Metrica | null
      operacion: {
        entrenamiento_ms: number | null
        epocas: number
        inferencia_ms: number
        parametros: number
        tamano_kb: number
        clientes_en_vocabulario: number
      } | null
      explicabilidad: number | null
      nota_explicabilidad: string
      confianza_media_pct: number | null
      checkpoint: { epoca: number; hr_val: number; ndcg_val: number } | null
    }
  }
  escenarios: Record<string, Escenario>
  comparativa: Fila[]
  veredicto: Escenario['veredicto']
}

const fmt = (valor: number | null | undefined, unidad: Unidad) => {
  if (valor === null || valor === undefined) return '—'
  if (unidad === '%') return `${valor.toFixed(1)}%`
  if (unidad === 'ms') return valor < 1 ? `${valor.toFixed(2)} ms` : `${valor.toFixed(1)} ms`
  if (unidad === 'KB') return valor >= 1024 ? `${(valor / 1024).toFixed(2)} MB` : `${valor.toFixed(1)} KB`
  if (unidad === '0-100') return `${Math.round(valor)}`
  return valor.toFixed(3)
}

const num = (valor: number | null | undefined) =>
  valor === null || valor === undefined ? '—' : valor.toLocaleString('es-PE')

function WinnerBadge({ ganador }: { ganador: 'ml' | 'dl' | 'empate' }) {
  if (ganador === 'empate') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400">
        Empate
      </span>
    )
  }

  const esDl = ganador === 'dl'
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
        esDl
          ? 'bg-violet-500/10 text-violet-600 dark:text-violet-300 border border-violet-500/30'
          : 'bg-sophia-blue/10 text-sophia-blue dark:text-sophia-blue-300 border border-sophia-blue/30'
      }`}
    >
      <Trophy className="w-3 h-3" />
      {esDl ? 'DL' : 'ML'}
    </span>
  )
}

export default function VersusPage() {
  const [data, setData] = useState<VersusData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<{ error?: string; details?: string } | null>(null)
  const [scenario, setScenario] = useState('todos')
  const [sample, setSample] = useState(250)

  const cargar = useCallback(
    async (forzar = false) => {
      setLoading(true)
      setError(null)
      try {
        const params = new URLSearchParams({ sample: String(sample) })
        if (forzar) params.set('refresh', '1')
        const respuesta = await fetchWithAuth(`/api/model/versus?${params.toString()}`)
        const cuerpo = await respuesta.json().catch(() => ({}))

        if (!respuesta.ok) {
          setError({
            error: cuerpo.error || `El servidor respondió ${respuesta.status}`,
            details: cuerpo.details
          })
          setData(null)
          return
        }

        setData(cuerpo)
        if (!cuerpo.escenarios?.[scenario]?.disponible) {
          const primero = Object.keys(cuerpo.escenarios || {}).find(
            (clave) => cuerpo.escenarios[clave]?.disponible
          )
          if (primero) setScenario(primero)
        }
      } catch (err: any) {
        setError({ error: 'No se pudo contactar con el API Gateway', details: err?.message })
        setData(null)
      } finally {
        setLoading(false)
      }
    },
    [sample, scenario]
  )

  useEffect(() => {
    cargar(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample])

  const escenario = data?.escenarios?.[scenario]
  const comparativa = escenario?.comparativa || data?.comparativa || []
  const metricasCalidad = comparativa.filter((fila) => fila.familia === 'calidad')
  const operacionMl = data?.modelos?.ml?.operacion
  const operacionDl = data?.modelos?.dl?.operacion

  const datosGrafico = useMemo(() => {
    if (!escenario?.disponible || !escenario.ml) return []
    const ml = escenario.ml
    const dl = escenario.dl
    return [
      { metrica: 'Hit Rate@5', ML: +(ml.hit_rate * 100).toFixed(1), DL: dl ? +(dl.hit_rate * 100).toFixed(1) : 0 },
      { metrica: 'NDCG@5', ML: +(ml.ndcg * 100).toFixed(1), DL: dl ? +(dl.ndcg * 100).toFixed(1) : 0 },
      { metrica: 'Precision@5', ML: +(ml.precision * 100).toFixed(1), DL: dl ? +(dl.precision * 100).toFixed(1) : 0 },
      { metrica: 'Cobertura', ML: +(ml.cobertura * 100).toFixed(1), DL: dl ? +(dl.cobertura * 100).toFixed(1) : 0 }
    ]
  }, [escenario])

  const dlDisponible = Boolean(data?.modelos?.dl?.disponible)

  return (
    <div className="space-y-6 sm:space-y-8">
      {/* Encabezado */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.2em] font-black text-sophia-blue dark:text-sophia-blue-300 mb-2">
            <GitCompareArrows className="w-4 h-4" />
            Benchmark del modelo · Tesis 2
          </div>
          <h1 className="text-2xl sm:text-3xl font-black text-neutral-900 dark:text-white tracking-tight">
            Machine Learning clásico <span className="text-neutral-400 dark:text-neutral-600">vs</span> Deep Learning
          </h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-2 max-w-3xl">
            Ambos motores se evalúan sobre el <strong className="text-neutral-700 dark:text-neutral-300">mismo
            holdout</strong> (la última compra de cada cliente). Las métricas se calculan en vivo sobre tus datos,
            no son valores fijos.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
            Muestra
          </label>
          <select
            value={sample}
            onChange={(evento) => setSample(Number(evento.target.value))}
            disabled={loading}
            className="px-3 py-2.5 rounded-xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-sm font-bold text-neutral-700 dark:text-neutral-200 outline-none focus:border-sophia-blue disabled:opacity-50"
          >
            <option value={100}>100 clientes</option>
            <option value={250}>250 clientes</option>
            <option value={500}>500 clientes</option>
          </select>
          <button
            type="button"
            onClick={() => cargar(true)}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-sophia-blue hover:bg-sophia-dark text-white text-xs font-black uppercase tracking-wider transition-all disabled:opacity-50 min-h-[44px]"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            Recalcular
          </button>
        </div>
      </div>

      {/* Estado de carga */}
      {loading && (
        <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-10 flex flex-col items-center justify-center gap-4 text-center">
          <div className="w-14 h-14 rounded-2xl bg-sophia-blue/10 border border-sophia-blue/20 text-sophia-blue flex items-center justify-center">
            <Loader2 className="w-7 h-7 animate-spin" />
          </div>
          <div>
            <p className="text-sm font-bold text-neutral-800 dark:text-neutral-200">
              Calculando el benchmark sobre {sample} clientes…
            </p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              La primera ejecución entrena Apriori + K-Means y carga el checkpoint Attention-GRU.
              Puede tardar hasta un minuto.
            </p>
          </div>
        </div>
      )}

      {/* Error */}
      {!loading && error && (
        <div className="bg-red-500/5 border border-red-500/30 rounded-2xl p-6">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-500 flex-shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-black text-red-600 dark:text-red-400">{error.error}</p>
              {error.details && (
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1 break-words">{error.details}</p>
              )}
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-3">
                Verifica que el microservicio FastAPI esté activo y que el entorno virtual tenga
                <code className="mx-1 px-1.5 py-0.5 rounded bg-neutral-200 dark:bg-neutral-800">torch</code>
                instalado.
              </p>
            </div>
          </div>
        </div>
      )}

      {!loading && data && (
        <>
          {/* Aviso si el checkpoint DL no está disponible */}
          {!dlDisponible && (
            <div className="bg-amber-500/5 border border-amber-500/30 rounded-2xl p-5 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-500 flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-black text-amber-600 dark:text-amber-400">
                  El modelo Deep Learning no está disponible
                </p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                  {data.modelos.dl.motivo_no_disponible || 'Checkpoint no encontrado.'} Se muestran solo las
                  métricas del motor de Machine Learning clásico.
                </p>
              </div>
            </div>
          )}

          {/* Tarjetas de métricas de calidad */}
          {escenario?.disponible && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {metricasCalidad.map((fila) => (
                <div
                  key={fila.metrica}
                  className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5 shadow-sm"
                >
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <span className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                      {fila.metrica}
                    </span>
                    <WinnerBadge ganador={fila.ganador} />
                  </div>

                  <div className="flex items-end justify-between gap-3">
                    <div>
                      <p className="text-[9px] uppercase tracking-widest font-black text-sophia-blue dark:text-sophia-blue-300 mb-1">
                        ML clásico
                      </p>
                      <p className="text-2xl font-black text-neutral-900 dark:text-white tabular-nums">
                        {fmt(fila.ml, fila.unidad)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[9px] uppercase tracking-widest font-black text-violet-500 dark:text-violet-300 mb-1">
                        Deep Learning
                      </p>
                      <p className="text-2xl font-black text-neutral-900 dark:text-white tabular-nums">
                        {fmt(fila.dl, fila.unidad)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 h-1.5 w-full rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden flex">
                    <div
                      className="h-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, Number(fila.ml) || 0) * (fila.unidad === 'índice' ? 100 : 1))}%`,
                        backgroundColor: ML_COLOR
                      }}
                    />
                    <div
                      className="h-full"
                      style={{
                        width: `${Math.min(100, Math.max(0, Number(fila.dl) || 0) * (fila.unidad === 'índice' ? 100 : 1))}%`,
                        backgroundColor: DL_COLOR
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Selector de escenario */}
          <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-2 flex flex-wrap gap-2">
            {Object.entries(data.escenarios).map(([clave, esc]) => (
              <button
                key={clave}
                type="button"
                onClick={() => setScenario(clave)}
                disabled={!esc.disponible}
                className={`px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all min-h-[44px] ${
                  scenario === clave
                    ? 'bg-sophia-blue text-white shadow-[0_0_15px_rgba(17,63,156,0.35)]'
                    : 'text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800/60'
                } disabled:opacity-40 disabled:cursor-not-allowed`}
              >
                {esc.etiqueta}
                <span className="ml-2 text-[10px] opacity-70">({esc.clientes})</span>
              </button>
            ))}
          </div>

          {escenario?.disponible ? (
            <>
              {/* Gráfico comparativo */}
              <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-6 shadow-sm">
                <div className="flex items-center justify-between gap-3 mb-1">
                  <h2 className="text-base font-black text-neutral-900 dark:text-white flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 text-sophia-blue" />
                    Calidad de recomendación
                  </h2>
                  <span className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                    {escenario.clientes} clientes evaluados
                  </span>
                </div>
                <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-6">
                  Hit Rate, NDCG y Precision se calculan con K = {data.protocolo.k} sobre el mismo holdout.
                </p>

                <ResponsiveContainer width="100%" height={320}>
                  <BarChart data={datosGrafico} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="currentColor" className="text-neutral-200 dark:text-neutral-800" />
                    <XAxis dataKey="metrica" stroke="#64748B" tick={{ fontSize: 11, fontWeight: 700 }} />
                    <YAxis stroke="#64748B" domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'rgba(23, 23, 23, 0.95)',
                        border: '1px solid rgba(64, 64, 64, 0.3)',
                        borderRadius: '12px',
                        color: '#F5F5F5',
                        backdropFilter: 'blur(8px)'
                      }}
                      itemStyle={{ color: '#F5F5F5' }}
                      formatter={(valor: any) => [`${valor}%`, undefined]}
                    />
                    <Legend wrapperStyle={{ fontSize: 12, fontWeight: 700 }} />
                    <Bar dataKey="ML" name="ML clásico" fill={ML_COLOR} radius={[8, 8, 0, 0]} isAnimationActive={false} />
                    <Bar dataKey="DL" name="Deep Learning" fill={DL_COLOR} radius={[8, 8, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              {/* Tabla comparativa completa */}
              <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl overflow-hidden shadow-sm">
                <div className="p-6 pb-3">
                  <h2 className="text-base font-black text-neutral-900 dark:text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-sophia-blue" />
                    Comparativa detallada
                  </h2>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                    Calidad, coste operativo y explicabilidad. El ganador se marca por métrica.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-y border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/40">
                        <th className="text-left px-6 py-3 text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">Métrica</th>
                        <th className="text-right px-4 py-3 text-[10px] uppercase tracking-widest font-black text-sophia-blue dark:text-sophia-blue-300">ML clásico</th>
                        <th className="text-right px-4 py-3 text-[10px] uppercase tracking-widest font-black text-violet-500 dark:text-violet-300">Deep Learning</th>
                        <th className="text-center px-4 py-3 text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">Ganador</th>
                        <th className="text-right px-6 py-3 text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">Δ (DL − ML)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comparativa.map((fila) => (
                        <tr
                          key={fila.metrica}
                          className="border-b border-neutral-100 dark:border-neutral-800/60 last:border-0 hover:bg-neutral-50 dark:hover:bg-neutral-800/30 transition-colors"
                        >
                          <td className="px-6 py-3.5">
                            <span className="font-bold text-neutral-700 dark:text-neutral-200">{fila.metrica}</span>
                            <span className="ml-2 text-[9px] uppercase tracking-wider font-black text-neutral-400 dark:text-neutral-600">
                              {fila.familia}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 text-right font-black text-neutral-800 dark:text-neutral-100 tabular-nums">
                            {fmt(fila.ml, fila.unidad)}
                          </td>
                          <td className="px-4 py-3.5 text-right font-black text-neutral-800 dark:text-neutral-100 tabular-nums">
                            {fmt(fila.dl, fila.unidad)}
                          </td>
                          <td className="px-4 py-3.5 text-center">
                            <WinnerBadge ganador={fila.ganador} />
                          </td>
                          <td className="px-6 py-3.5 text-right text-xs font-bold tabular-nums text-neutral-500 dark:text-neutral-400">
                            {fila.delta === null
                              ? '—'
                              : `${fila.delta > 0 ? '+' : ''}${fila.unidad === '%' ? fila.delta.toFixed(1) + '%' : fila.delta.toFixed(3)}`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Veredicto */}
              {escenario.veredicto && (
                <div className="bg-gradient-to-br from-sophia-blue/5 to-violet-500/5 border border-sophia-blue/20 dark:border-sophia-blue/30 rounded-2xl p-6">
                  <div className="flex items-start gap-4">
                    <div className="w-12 h-12 rounded-2xl bg-sophia-blue text-white flex items-center justify-center flex-shrink-0 shadow-lg">
                      <Trophy className="w-6 h-6" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] uppercase tracking-[0.2em] font-black text-sophia-blue dark:text-sophia-blue-300 mb-1">
                        Veredicto automático
                      </p>
                      <h3 className="text-lg font-black text-neutral-900 dark:text-white">
                        {escenario.veredicto.titulo}
                      </h3>
                      <p className="text-sm text-neutral-600 dark:text-neutral-300 mt-2 leading-relaxed">
                        {escenario.veredicto.detalle}
                      </p>
                      <div className="flex flex-wrap gap-2 mt-4">
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/60 dark:bg-neutral-900/60 border border-neutral-200 dark:border-neutral-800 text-[11px] font-bold text-neutral-600 dark:text-neutral-300">
                          <CheckCircle2 className="w-3.5 h-3.5 text-sophia-blue" />
                          Victorias ML: {escenario.veredicto.victorias.ml}
                        </span>
                        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/60 dark:bg-neutral-900/60 border border-neutral-200 dark:border-neutral-800 text-[11px] font-bold text-neutral-600 dark:text-neutral-300">
                          <CheckCircle2 className="w-3.5 h-3.5 text-violet-500" />
                          Victorias DL: {escenario.veredicto.victorias.dl}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Coste operativo */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <Zap className="w-4 h-4 text-amber-500" />
                    <span className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                      Latencia de inferencia
                    </span>
                  </div>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    ML {fmt(operacionMl?.inferencia_ms, 'ms')}
                  </p>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    DL {fmt(operacionDl?.inferencia_ms, 'ms')}
                  </p>
                  <p className="text-[10px] text-neutral-400 dark:text-neutral-500 mt-2">por cliente recomendado</p>
                </div>

                <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <HardDrive className="w-4 h-4 text-sophia-blue" />
                    <span className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                      Artefacto del modelo
                    </span>
                  </div>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    ML {fmt(operacionMl?.tamano_kb, 'KB')}
                  </p>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    DL {fmt(operacionDl?.tamano_kb, 'KB')}
                  </p>
                  <p className="text-[10px] text-neutral-400 dark:text-neutral-500 mt-2">reglas serializadas vs checkpoint .pt</p>
                </div>

                <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <Clock className="w-4 h-4 text-emerald-500" />
                    <span className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                      Entrenamiento
                    </span>
                  </div>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    ML {fmt(operacionMl?.entrenamiento_ms, 'ms')}
                  </p>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    DL offline · {num(operacionDl?.epocas)} épocas
                  </p>
                  <p className="text-[10px] text-neutral-400 dark:text-neutral-500 mt-2">el baseline se reentrena en cada evaluación</p>
                </div>

                <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <Cpu className="w-4 h-4 text-violet-500" />
                    <span className="text-[10px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">
                      Complejidad
                    </span>
                  </div>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    ML {num(operacionMl?.reglas)} reglas
                  </p>
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">
                    DL {num(operacionDl?.parametros)} parámetros
                  </p>
                  <p className="text-[10px] text-neutral-400 dark:text-neutral-500 mt-2">
                    {num(operacionMl?.clusters)} clústeres K-Means
                  </p>
                </div>
              </div>
            </>
          ) : (
            <div className="bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-8 text-center">
              <p className="text-sm font-bold text-neutral-700 dark:text-neutral-300">
                Este escenario no tiene muestras suficientes.
              </p>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
                {escenario?.motivo || 'Prueba con otra muestra o con el escenario general.'}
              </p>
            </div>
          )}

          {/* Metodología */}
          <div className="bg-neutral-50 dark:bg-neutral-900/30 border border-neutral-200 dark:border-neutral-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-sophia-blue" />
              <h2 className="text-sm font-black text-neutral-900 dark:text-white uppercase tracking-wider">
                Metodología y trazabilidad
              </h2>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { etiqueta: 'Compras', valor: num(data.dataset.compras), icono: Database },
                { etiqueta: 'Clientes', valor: num(data.dataset.clientes), icono: Target },
                { etiqueta: 'Productos', valor: num(data.dataset.productos), icono: Layers },
                { etiqueta: 'Evaluados', valor: num(data.dataset.clientes_evaluados), icono: CheckCircle2 },
                { etiqueta: 'En vocabulario DL', valor: num(data.dataset.clientes_en_vocabulario_dl), icono: BrainCircuit },
                { etiqueta: 'Recompras', valor: `${data.dataset.recompra_pct}%`, icono: RefreshCw }
              ].map((item) => (
                <div key={item.etiqueta} className="bg-white dark:bg-neutral-950/40 border border-neutral-200 dark:border-neutral-800 rounded-xl p-3">
                  <item.icono className="w-3.5 h-3.5 text-neutral-400 mb-1.5" />
                  <p className="text-sm font-black text-neutral-900 dark:text-white tabular-nums">{item.valor}</p>
                  <p className="text-[9px] uppercase tracking-widest font-black text-neutral-400 dark:text-neutral-500">{item.etiqueta}</p>
                </div>
              ))}
            </div>

            <ul className="text-xs text-neutral-500 dark:text-neutral-400 space-y-2 leading-relaxed">
              <li>
                <strong className="text-neutral-700 dark:text-neutral-300">Protocolo:</strong> holdout de la última
                compra por cliente; K = {data.protocolo.k}; historial mínimo {data.protocolo.historial_minimo} compras.
              </li>
              <li>
                <strong className="text-neutral-700 dark:text-neutral-300">Baseline ML:</strong>{' '}
                {data.protocolo.entrenamiento_ml}.
              </li>
              <li>
                <strong className="text-neutral-700 dark:text-neutral-300">Deep Learning:</strong>{' '}
                {data.protocolo.entrenamiento_dl}.
              </li>
              <li>
                <strong className="text-neutral-700 dark:text-neutral-300">Explicabilidad:</strong>{' '}
                {data.modelos.ml.nota_explicabilidad} {data.modelos.dl.nota_explicabilidad}
              </li>
              <li className="text-amber-600 dark:text-amber-400/90">
                <strong>Nota:</strong> {data.protocolo.nota}
              </li>
            </ul>

            <p className="text-[10px] text-neutral-400 dark:text-neutral-600">
              Generado {new Date(data.generado_en).toLocaleString('es-PE')} ·{' '}
              {data.cache ? 'resultado cacheado' : 'cálculo reciente'} · vista reservada al Admin General (RF-11).
            </p>
          </div>
        </>
      )}
    </div>
  )
}
