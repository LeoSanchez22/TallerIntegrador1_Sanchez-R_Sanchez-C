'use client'

import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'
import { ROLES, isAdminRole, normalizeRole } from './roles'

/**
 * =============================================================================
 *  PERFIL DE ACCESO DEL USUARIO  (RF-11 · ISO/IEC 27002 control 5.15)
 * =============================================================================
 * Devuelve el rol del sistema de la sesión activa para condicionar la interfaz:
 *
 *   • admin_general     → alta de productos, todo el directorio, auditoría y modelo.
 *   • admin_franquicia  → gestión de usuarios acotada a su zona comercial.
 *   • vendedor          → solo consulta (los módulos de escritura no se pintan
 *                          y el backend los rechaza con HTTP 403).
 *
 * IMPORTANTE: este hook es únicamente una capa de experiencia de usuario. El
 * control efectivo lo ejerce el backend mediante el middleware RBAC
 * (backend/src/middleware/rbac.js), que valida en cada petición el rol real
 * almacenado en Supabase Auth y su zona comercial asignada.
 * =============================================================================
 */

export interface AccessProfile {
  role: string
  /** Valor literal del metadato, para detectar roles heredados sin migrar. */
  roleRaw: string
  zone: string
  isAdmin: boolean
  isAdminGeneral: boolean
  isAdminFranquicia: boolean
  isVendedor: boolean
  loading: boolean
  refresh: () => Promise<void>
}

export function useRole(): AccessProfile {
  const [role, setRole] = useState<string>(ROLES.VENDEDOR)
  const [roleRaw, setRoleRaw] = useState<string>('')
  const [zone, setZone] = useState<string>('')
  const [loading, setLoading] = useState(true)

  const syncFromSession = useCallback(async (session: any) => {
    const metadata = session?.user?.user_metadata || {}
    setRoleRaw((metadata.role || '').toString())
    setRole(normalizeRole(metadata.role))
    setZone((metadata.zona_comercial || metadata.zone || '').toString().toUpperCase())
    setLoading(false)
  }, [])

  const refresh = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession()
    await syncFromSession(session)
  }, [syncFromSession])

  useEffect(() => {
    let mounted = true

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (mounted) void syncFromSession(session)
    })

    void refresh()

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [refresh, syncFromSession])

  return {
    role,
    roleRaw,
    zone,
    isAdmin: isAdminRole(role),
    isAdminGeneral: role === ROLES.ADMIN_GENERAL,
    isAdminFranquicia: role === ROLES.ADMIN_FRANQUICIA,
    isVendedor: role === ROLES.VENDEDOR,
    loading,
    refresh
  }
}
