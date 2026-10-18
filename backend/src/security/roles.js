/**
 * =============================================================================
 *  MODELO DE ROLES DE ACCESO  (RF-11 · ISO/IEC 27002 control 5.15)
 * =============================================================================
 * Fuente de verdad única de los tres perfiles del sistema. Cualquier módulo
 * (middleware RBAC, rutas, auditoría, interfaz) debe resolver el rol a través
 * de estas funciones y nunca comparando cadenas a mano.
 *
 *   • admin_general     "Admin General"
 *       Dirección del laboratorio. Lectura y escritura de TODAS las zonas
 *       comerciales, directorio completo de usuarios, auditoría y modelo.
 *
 *   • admin_franquicia  "Admin Franquicia"
 *       Responsable de una franquicia/zona. Gestiona ÚNICAMENTE los vendedores
 *       de su propia zona comercial. No ve otras zonas, ni a otros
 *       administradores, ni el visor global de auditoría.
 *
 *   • vendedor          "Vendedor"
 *       Fuerza de ventas. SOLO CONSULTA (GET/HEAD/OPTIONS) y limitado a los
 *       datos de su zona comercial (RNF-12).
 *
 * -----------------------------------------------------------------------------
 *  COMPATIBILIDAD CON ROLES HEREDADOS
 * -----------------------------------------------------------------------------
 * El directorio contiene todavía valores antiguos (`admin`, `sales-manager`,
 * `data-analyst`, `representante`). Se normalizan con criterio de MÍNIMO
 * PRIVILEGIO para que una migración pendiente nunca conceda permisos de más:
 *
 *   'admin'          → admin_general     (conserva al administrador existente)
 *   'sales-manager'  → vendedor          (no se le conceden poderes de admin)
 *   'data-analyst'   → vendedor
 *   'representante'  → vendedor
 *   cualquier otro   → vendedor
 *
 * Los roles heredados NUNCA se promueven automáticamente a admin_franquicia:
 * hacerlo otorgaría gestión de usuarios a cuentas que hoy solo consultan.
 * =============================================================================
 */

export const ROLES = Object.freeze({
  ADMIN_GENERAL: 'admin_general',
  ADMIN_FRANQUICIA: 'admin_franquicia',
  VENDEDOR: 'vendedor'
})

/** Catálogo para la interfaz (el backend es la única fuente de esta lista). */
export const ROLE_OPTIONS = Object.freeze([
  {
    value: ROLES.ADMIN_GENERAL,
    label: 'Admin General',
    description: 'Acceso total: todas las zonas, todo el directorio de usuarios, auditoría y modelo.',
    requiresZone: false
  },
  {
    value: ROLES.ADMIN_FRANQUICIA,
    label: 'Admin Franquicia',
    description: 'Gestiona únicamente los vendedores de su zona comercial asignada.',
    requiresZone: true
  },
  {
    value: ROLES.VENDEDOR,
    label: 'Vendedor',
    description: 'Solo consulta, limitado a los datos de su zona comercial.',
    requiresZone: true
  }
])

const ROLE_ALIASES = Object.freeze({
  // Administración general
  'admin': ROLES.ADMIN_GENERAL,
  'admin general': ROLES.ADMIN_GENERAL,
  'admin-general': ROLES.ADMIN_GENERAL,
  'admin_general': ROLES.ADMIN_GENERAL,
  'adm_general': ROLES.ADMIN_GENERAL,
  'general': ROLES.ADMIN_GENERAL,

  // Administración de franquicia
  'admin franquicia': ROLES.ADMIN_FRANQUICIA,
  'admin-franquicia': ROLES.ADMIN_FRANQUICIA,
  'admin_franquicia': ROLES.ADMIN_FRANQUICIA,
  'adm_franquicia': ROLES.ADMIN_FRANQUICIA,
  'franquicia': ROLES.ADMIN_FRANQUICIA,

  // Fuerza de ventas (solo consulta)
  'vendedor': ROLES.VENDEDOR,
  'vendedora': ROLES.VENDEDOR,
  'representante': ROLES.VENDEDOR,
  'sales-manager': ROLES.VENDEDOR,
  'sales_manager': ROLES.VENDEDOR,
  'data-analyst': ROLES.VENDEDOR,
  'data_analyst': ROLES.VENDEDOR
})

/**
 * Convierte cualquier valor de rol (canónico, heredado o desconocido) en uno de
 * los tres roles del sistema. Ante la duda devuelve `vendedor`: el mínimo
 * privilegio posible, de modo que un valor inesperado jamás eleva permisos.
 */
export function normalizeRole(raw) {
  const key = String(raw ?? '').trim().toLowerCase()
  if (!key) return ROLES.VENDEDOR
  return ROLE_ALIASES[key] || ROLES.VENDEDOR
}

/** ¿Es un valor de rol reconocido por el sistema? (antes de normalizar) */
export function isKnownRole(raw) {
  const key = String(raw ?? '').trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(ROLE_ALIASES, key)
}

export function isAdminGeneral(role) {
  return normalizeRole(role) === ROLES.ADMIN_GENERAL
}

export function isAdminFranquicia(role) {
  return normalizeRole(role) === ROLES.ADMIN_FRANQUICIA
}

/** ¿Tiene privilegios de administración? (general o franquicia) */
export function isAdminRole(role) {
  const normalized = normalizeRole(role)
  return normalized === ROLES.ADMIN_GENERAL || normalized === ROLES.ADMIN_FRANQUICIA
}

/** ¿Es un perfil de solo consulta? */
export function isReadOnlyRole(role) {
  return normalizeRole(role) === ROLES.VENDEDOR
}

/** Etiqueta legible para registros de auditoría. */
export function roleLabel(role) {
  const found = ROLE_OPTIONS.find(option => option.value === normalizeRole(role))
  return found ? found.label : 'Vendedor'
}
