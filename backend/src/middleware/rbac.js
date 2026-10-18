/**
 * =============================================================================
 *  CONTROL DE ACCESO BASADO EN ROLES (RBAC)  (RF-11 · ISO/IEC 27002 control 5.15)
 * =============================================================================
 * Perfiles diferenciados (ver backend/src/security/roles.js):
 *
 *   • Admin General ("admin_general")
 *       - Alta de productos y lanzamientos.
 *       - Alta / edición / inhabilitación de usuarios de TODAS las zonas.
 *       - Auditoría de seguridad y trazabilidad de simulaciones.
 *       - Mantenimiento del modelo (entrenamiento / reentrenamiento).
 *
 *   • Admin Franquicia ("admin_franquicia")
 *       - Gestión de usuarios limitada a su zona comercial (RNF-12), que se
 *         aplica en la propia ruta /api/users.
 *       - NO accede al visor global de auditoría ni al mantenimiento del modelo,
 *         porque ambos exponen información de todas las zonas.
 *
 *   • Vendedor ("vendedor" u otro rol no administrador)
 *       - SOLO CONSULTA: verbos GET / HEAD / OPTIONS.
 *       - Alcance limitado a su zona comercial asignada (RNF-12).
 *
 * Cualquier denegación genera un evento de auditoría con IP y sello temporal.
 * =============================================================================
 */

import { AUDIT_EVENTS, getClientIp, getUserAgent, logSecurityEvent } from '../security/audit.js'
import { isAdminGeneral, isAdminRole, normalizeRole, roleLabel } from '../security/roles.js'

export { isAdminRole }

/**
 * Rutas reservadas a la administración (lectura incluida). Cualquier perfil
 * administrador puede consultarlas, salvo las de la lista "solo general".
 */
const ADMIN_READ_PREFIXES = [
  '/api/users',   // salvo /api/users/me
  '/api/audit',   // visor de auditoría y trazabilidad
  '/model'        // salvo /model/upload (autenticado con token de despliegue)
]

/**
 * Recursos transversales a TODAS las zonas. Exponerlos o alterarlos desde una
 * franquicia filtraría o afectaría datos de otras zonas, por lo que quedan
 * reservados al Admin General:
 *   • Lectura: el visor de auditoría y el modelo entrenado son globales.
 *   • Escritura: el catálogo de productos es único para todo el laboratorio.
 *   • Las rutas de clientes NO están aquí: ya se acotan por zona (RNF-12).
 */
const GENERAL_ADMIN_ONLY_READS = [
  '/api/audit',
  '/model'
]

const GENERAL_ADMIN_ONLY_WRITES = [
  '/api/productos',
  '/model'
]

/** Excepciones de las reglas anteriores. */
const ADMIN_READ_EXCEPTIONS = new Set([
  '/api/users/me',
  '/model/upload'
])

/** Rutas de escritura permitidas a cualquier usuario autenticado. */
const WRITE_EXEMPT_PATHS = new Set([
  '/api/consent',        // consentimiento informado (Ley N° 29733)
  '/api/security/auth-event' // registro de intentos de autenticación
])

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

function isDeniedRead(path) {
  if (ADMIN_READ_EXCEPTIONS.has(path)) return false
  return ADMIN_READ_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

function isGeneralAdminOnly(path, prefixes) {
  if (ADMIN_READ_EXCEPTIONS.has(path)) return false
  return prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

export async function rbacMiddleware(c, next) {
  // Las rutas públicas ya fueron validadas por el authMiddleware (lista blanca estricta).
  const payload = c.get('jwtPayload')
  if (!payload) return await next()

  const ctx = c.get('authz') || {}
  // Se normaliza siempre: un rol heredado o desconocido cae en "vendedor".
  const rawRole = ctx.role || 'vendedor'
  const role = normalizeRole(rawRole)
  const isAdmin = isAdminRole(role)
  const isGeneral = isAdminGeneral(role)
  const path = c.req.path
  const method = (c.req.method || 'GET').toUpperCase()
  const isSafeMethod = SAFE_METHODS.has(method)

  const deniedBecauseWrite = !isSafeMethod && !isAdmin && !WRITE_EXEMPT_PATHS.has(path)
  const deniedBecauseAdminRead = isSafeMethod && !isAdmin && isDeniedRead(path)
  // Un Admin Franquicia sí es admin, pero no puede leer recursos transversales
  // ni alterar los que afectan a todas las zonas (catálogo, modelo).
  const deniedBecauseGeneralOnlyRead = isSafeMethod && isAdmin && !isGeneral && isGeneralAdminOnly(path, GENERAL_ADMIN_ONLY_READS)
  const deniedBecauseGeneralOnlyWrite = !isSafeMethod && isAdmin && !isGeneral && isGeneralAdminOnly(path, GENERAL_ADMIN_ONLY_WRITES)

  if (deniedBecauseWrite || deniedBecauseAdminRead || deniedBecauseGeneralOnlyRead || deniedBecauseGeneralOnlyWrite) {
    const motivo = deniedBecauseWrite
      ? 'escritura_restringida_a_administrador'
      : deniedBecauseGeneralOnlyWrite
        ? 'escritura_transversal_reservada_a_admin_general'
        : deniedBecauseGeneralOnlyRead
          ? 'recurso_transversal_reservado_a_admin_general'
          : 'recurso_restringido_a_administrador'

    await logSecurityEvent({
      eventType: AUDIT_EVENTS.UNAUTHORIZED_ACCESS,
      severity: 'warning',
      userId: ctx.userId || payload.sub,
      userEmail: ctx.email || payload.email,
      userRole: role,
      ip: getClientIp(c),
      userAgent: getUserAgent(c),
      method,
      resource: path,
      statusCode: 403,
      details: {
        motivo,
        rol_solicitante: role,
        rol_solicitante_etiqueta: roleLabel(role)
      }
    })

    // El mensaje se mantiene estable: las pruebas de seguridad lo verifican.
    return c.json({
      error: 'Acceso denegado',
      details: 'Se requieren privilegios de Administrador para acceder a este recurso.'
    }, 403)
  }

  return await next()
}
