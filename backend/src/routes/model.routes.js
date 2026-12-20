import { Hono } from 'hono'
import path from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import { exec, execFile } from 'child_process'
import { getPythonBin } from '../utils/python.js'
import { AUDIT_EVENTS, getClientIp, getUserAgent, logSecurityEvent } from '../security/audit.js'
import { isAdminGeneral, normalizeRole } from '../security/roles.js'
import { callMlService } from '../utils/mlClient.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const modelRouter = new Hono()

// 1. Endpoint público seguro para subir el checkpoint del modelo .pt
modelRouter.post('/upload', async (c) => {
  const authHeader = c.req.header('Authorization')
  const uploadToken = process.env.MODEL_UPLOAD_TOKEN

  if (!uploadToken) {
    return c.json({ error: "Servidor no configurado para recibir actualizaciones de modelo" }, 500)
  }

  if (!authHeader || authHeader !== `Bearer ${uploadToken}`) {
    return c.json({ error: "No autorizado: Token de carga inválido o ausente" }, 401)
  }

  try {
    const body = await c.req.parseBody()
    const file = body['file']

    if (!file || typeof file.arrayBuffer !== 'function') {
      return c.json({ error: "Petición inválida: Falta el archivo del modelo o formato incorrecto" }, 400)
    }

    if (file.size && file.size > 100 * 1024 * 1024) {
      return c.json({ error: "Petición inválida: El archivo supera el límite permitido de 100MB" }, 400)
    }

    const buffer = await file.arrayBuffer()
    const targetDir = path.resolve(__dirname, '../../../models')

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true })
    }

    const modelFilename = process.env.NODE_ENV === 'test' ? 'modelo_sophia_test.pt' : 'modelo_sophia_final.pt'
    const targetPath = path.join(targetDir, modelFilename)
    fs.writeFileSync(targetPath, Buffer.from(buffer))

    if (process.env.NODE_ENV !== 'test') {
      exec('pm2 reload sophia-fastapi', () => {})
    }

    // Trazabilidad: actualización del artefacto del modelo (RF-16)
    await logSecurityEvent({
      eventType: AUDIT_EVENTS.MODEL_UPDATED,
      severity: 'info',
      ip: getClientIp(c),
      userAgent: getUserAgent(c),
      method: 'POST',
      resource: '/model/upload',
      statusCode: 200,
      details: { archivo: modelFilename, bytes: file.size || 0, mecanismo: 'token_estatico_despliegue' }
    })

    return c.json({ success: true, message: "Modelo actualizado exitosamente en el servidor de despliegue" })
  } catch (err) {
    return c.json({ error: "Error interno al procesar el archivo en el servidor", details: err.message }, 500)
  }
})

// 2. Entrenar / Reentrenar modelo
modelRouter.post('/train', async (c) => {
  try {
    const response = await callMlService('/api/train', { method: 'POST', authz: c.get('authz') })
    if (response && response.ok) {
      const data = await response.json()
      return c.json(data)
    }
  } catch (err) {
    // Fallback CLI
  }

  const rootPath = path.resolve(__dirname, '../../../')
  const pythonBin = getPythonBin()
  // RNF-13: execFile sin shell evita cualquier vector de command injection.
  execFile(pythonBin, ['src_py/train.py'], { cwd: rootPath }, (error, stdout, stderr) => {
    if (error) {
      console.error(`[HONO API] Entrenamiento fallido en CLI:`, stderr)
    } else {
      console.log(`[HONO API] Entrenamiento completado en CLI exitosamente.`)
    }
  })

  return c.json({
    status: "started",
    message: "Entrenamiento iniciado en segundo plano (Fallback CLI)."
  })
})

modelRouter.post('/retrain', async (c) => {
  return modelRouter.fetch(new Request(c.req.url.replace('/retrain', '/train'), c.req.raw))
})

// 3. Estado de entrenamiento
modelRouter.get('/train/status', async (c) => {
  try {
    const response = await callMlService('/api/train/status', { authz: c.get('authz') })
    if (response && response.ok) {
      const data = await response.json()
      return c.json(data)
    }
  } catch (err) {
    // Fallback
  }
  return c.json({
    is_training: false,
    logs: ["Microservicio FastAPI offline. Los logs en tiempo real están disponibles con servidor_front.py."]
  })
})

/* ===========================================================================
 * 4. VERSUS · Machine Learning clásico vs Deep Learning (Taller 2)
 * =========================================================================
 * Benchmark reproducible sobre el mismo holdout, acotado al contexto de la
 * simulación (cliente y su clínica/zona comercial). Con respaldo global si la
 * zona no tiene cartera evaluable suficiente. Reservado al Admin General,
 * igual que el resto del mantenimiento del modelo (RF-11).
 * ========================================================================= */
const versusCache = new Map()
const VERSUS_CACHE_MS = Number(process.env.VERSUS_CACHE_MS) || 5 * 60 * 1000

modelRouter.get('/versus', async (c) => {
  const role = normalizeRole(c.get('authz')?.role)

  if (!isAdminGeneral(role)) {
    await logSecurityEvent({
      eventType: AUDIT_EVENTS.UNAUTHORIZED_ACCESS,
      severity: 'warning',
      userId: c.get('authz')?.userId,
      userEmail: c.get('authz')?.email,
      userRole: role,
      ip: getClientIp(c),
      userAgent: getUserAgent(c),
      method: 'GET',
      resource: '/api/model/versus',
      statusCode: 403,
      details: { motivo: 'benchmark_de_modelo_reservado_a_admin_general' }
    })
    return c.json({
      error: 'Acceso denegado',
      details: 'El benchmark del modelo está reservado al Admin General.'
    }, 403)
  }

  const sample = Math.max(10, Math.min(1000, Number(c.req.query('sample')) || 250))
  const refresh = c.req.query('refresh') === '1'
  // Zona comercial: solo letras, números, espacios, guion y guion bajo. Se usa
  // para acotar el benchmark a la cartera que el usuario está simulando.
  const zonaCruda = (c.req.query('zona') || '').trim().toUpperCase()
  const zona = /^[A-ZÁÉÍÓÚÑ0-9 _-]{0,40}$/.test(zonaCruda) ? zonaCruda : ''
  if (zonaCruda && !zona) {
    return c.json({
      error: 'Zona inválida',
      details: 'El parámetro zona contiene caracteres no permitidos.'
    }, 400)
  }

  // Cliente simulado: identificador numérico del histórico de ventas.
  const clienteCrudo = (c.req.query('cliente_id') || '').trim()
  let clienteId = null
  if (clienteCrudo) {
    if (!/^\d{1,7}$/.test(clienteCrudo)) {
      return c.json({
        error: 'Cliente inválido',
        details: 'El parámetro cliente_id debe ser un identificador numérico.'
      }, 400)
    }
    clienteId = Number(clienteCrudo)
  }

  const clave = `versus:${sample}:${zona || 'global'}:${clienteId ?? 'sin-cliente'}`
  const query = new URLSearchParams({ sample: String(sample) })
  if (refresh) query.set('refresh', '1')
  if (zona) query.set('zona', zona)
  if (clienteId !== null) query.set('cliente_id', String(clienteId))

  const enCache = versusCache.get(clave)
  if (!refresh && enCache && Date.now() - enCache.t < VERSUS_CACHE_MS) {
    return c.json(enCache.data)
  }

  // 1. Microservicio FastAPI (primario)
  try {
    const response = await callMlService(
      `/api/versus?${query.toString()}`,
      {
        authz: c.get('authz'),
        timeoutMs: Number(process.env.VERSUS_TIMEOUT_MS) || 180000
      }
    )
    if (response && response.ok) {
      const data = await response.json()
      versusCache.set(clave, { t: Date.now(), data })
      return c.json(data)
    }
    if (response) {
      console.log(`[HONO API] /api/model/versus respondió ${response.status}. Ejecutando fallback CLI...`)
    }
  } catch (err) {
    console.log(`[HONO API] FastAPI offline en /api/model/versus (${err.message}). Ejecutando fallback CLI...`)
  }

  // 2. Fallback CLI (sin shell: lista de argumentos)
  return new Promise((resolve) => {
    const pythonBin = getPythonBin()
    const argumentos = ['src_py/evaluate_versus.py', String(sample)]
    if (zona) argumentos.push('--zona', zona)
    if (clienteId !== null) argumentos.push('--cliente-id', String(clienteId))
    execFile(
      pythonBin,
      argumentos,
      { cwd: path.resolve(__dirname, '../../../'), timeout: 240000, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          console.error('[HONO API] Benchmark ML/DL falló en CLI:', stderr || error.message)
          return resolve(c.json({
            error: 'No se pudo calcular el versus ML/DL',
            details: String(stderr || error.message).slice(0, 500)
          }, 500))
        }
        try {
          const data = JSON.parse(stdout)
          if (data.error) {
            return resolve(c.json({ error: 'No se pudo calcular el versus ML/DL', details: data.error }, 500))
          }
          versusCache.set(clave, { t: Date.now(), data })
          return resolve(c.json(data))
        } catch (parseErr) {
          return resolve(c.json({
            error: 'Error parseando la respuesta del benchmark',
            details: parseErr.message
          }, 500))
        }
      }
    )
  })
})

export { modelRouter }
