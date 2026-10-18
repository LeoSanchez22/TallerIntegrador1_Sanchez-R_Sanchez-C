/**
 * =============================================================================
 *  MODELO DE ROLES DE ACCESO · ESPEJO DEL BACKEND  (RF-11)
 * =============================================================================
 * Réplica en el cliente de `backend/src/security/roles.js`. Se mantiene aquí
 * para poder condicionar la interfaz sin una petición extra, pero la decisión
 * efectiva SIEMPRE la toma el backend: esto es únicamente experiencia de uso.
 *
 *   • admin_general     "Admin General"     → todo el directorio y todas las zonas
 *   • admin_franquicia  "Admin Franquicia"  → solo los vendedores de su zona
 *   • vendedor          "Vendedor"          → solo consulta, limitado a su zona
 * =============================================================================
 */

export const ROLES = {
  ADMIN_GENERAL: 'admin_general',
  ADMIN_FRANQUICIA: 'admin_franquicia',
  VENDEDOR: 'vendedor'
} as const

export type RoleValue = typeof ROLES[keyof typeof ROLES]

export interface RoleOption {
  value: string
  label: string
  description: string
  requiresZone: boolean
}

/** Respaldo local del catálogo; el backend lo sirve en `GET /api/users`. */
export const ROLE_OPTIONS: RoleOption[] = [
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
]

/**
 * Alias heredados → rol canónico. Criterio de MÍNIMO PRIVILEGIO: un valor
 * antiguo o desconocido cae siempre en "vendedor", nunca en un administrador.
 */
const ROLE_ALIASES: Record<string, string> = {
  'admin': ROLES.ADMIN_GENERAL,
  'admin general': ROLES.ADMIN_GENERAL,
  'admin-general': ROLES.ADMIN_GENERAL,
  'admin_general': ROLES.ADMIN_GENERAL,
  'adm_general': ROLES.ADMIN_GENERAL,
  'general': ROLES.ADMIN_GENERAL,

  'admin franquicia': ROLES.ADMIN_FRANQUICIA,
  'admin-franquicia': ROLES.ADMIN_FRANQUICIA,
  'admin_franquicia': ROLES.ADMIN_FRANQUICIA,
  'adm_franquicia': ROLES.ADMIN_FRANQUICIA,
  'franquicia': ROLES.ADMIN_FRANQUICIA,

  'vendedor': ROLES.VENDEDOR,
  'vendedora': ROLES.VENDEDOR,
  'representante': ROLES.VENDEDOR,
  'sales-manager': ROLES.VENDEDOR,
  'sales_manager': ROLES.VENDEDOR,
  'data-analyst': ROLES.VENDEDOR,
  'data_analyst': ROLES.VENDEDOR
}

export function normalizeRole(raw: unknown): string {
  const key = String(raw ?? '').trim().toLowerCase()
  if (!key) return ROLES.VENDEDOR
  return ROLE_ALIASES[key] || ROLES.VENDEDOR
}

export function isAdminGeneral(raw: unknown): boolean {
  return normalizeRole(raw) === ROLES.ADMIN_GENERAL
}

export function isAdminFranquicia(raw: unknown): boolean {
  return normalizeRole(raw) === ROLES.ADMIN_FRANQUICIA
}

/** ¿Tiene privilegios de administración? (general o franquicia) */
export function isAdminRole(raw: unknown): boolean {
  const role = normalizeRole(raw)
  return role === ROLES.ADMIN_GENERAL || role === ROLES.ADMIN_FRANQUICIA
}

export function roleLabel(raw: unknown): string {
  const found = ROLE_OPTIONS.find(option => option.value === normalizeRole(raw))
  return found ? found.label : 'Vendedor'
}
