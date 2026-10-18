'use client'

import { useState, useEffect } from 'react'
import { fetchWithAuth } from '../../../lib/apiClient'
import { supabase } from '../../../lib/supabase'
import { UserPlus, UserCog, Trash2, RotateCw, Mail, Briefcase, Lock, User, Building2, ShieldAlert, ShieldCheck, CheckCheck, MapPin, KeyRound, Eye, EyeOff } from 'lucide-react'
import { ROLES, ROLE_OPTIONS, isAdminRole, normalizeRole, roleLabel, type RoleOption } from '../../../lib/roles'

interface UserItem {
  id: string
  email: string
  created_at: string
  deleted_at: string | null
  name: string
  /** Rol canónico del sistema (lo sirve ya normalizado el backend). */
  role: string
  /** Valor literal almacenado; distinto de `role` si es un rol heredado. */
  roleRaw?: string
  company: string
  zone?: string
}

export default function UserManagement() {
  const [sessionUser, setSessionUser] = useState<any>(null)
  const [checkingRole, setCheckingRole] = useState(true)
  const [users, setUsers] = useState<UserItem[]>([])
  // Alcance del directorio: si el backend acota la lista a la zona del admin,
  // se expone en la interfaz para que se entienda por qué no ve a todos.
  const [directoryScope, setDirectoryScope] = useState<{ filtered: boolean; zone?: string; misconfigured?: boolean } | null>(null)
  // Catálogo de roles y lista de zonas comerciales, ambos servidos por el backend.
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>(ROLE_OPTIONS)
  const [zones, setZones] = useState<string[]>([])

  // Rol efectivo del administrador que está usando la vista.
  const actorRole = normalizeRole(sessionUser?.user_metadata?.role)
  const isAdminFranquicia = actorRole === ROLES.ADMIN_FRANQUICIA
  const isAdminGeneral = actorRole === ROLES.ADMIN_GENERAL
  const [loading, setLoading] = useState(true)
  // Refresco en segundo plano: la tabla permanece visible mientras se sincroniza.
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // CRUD Form States
  const [showModal, setShowModal] = useState<'create' | 'edit' | null>(null)
  const [formData, setFormData] = useState<{
    id: string
    email: string
    password: string
    name: string
    role: string
    company: string
    zone: string
  }>({
    id: '',
    email: '',
    password: '',
    name: '',
    role: ROLES.VENDEDOR,
    company: 'Laboratorios Sophia S.A.',
    zone: ''
  })
  const [formLoading, setFormLoading] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [formSuccess, setFormSuccess] = useState<string | null>(null)

  // Restablecimiento de contraseña: modal independiente del formulario de edición,
  // para no obligar a reenviar nombre, rol y zona solo para cambiar la clave.
  const [passwordTarget, setPasswordTarget] = useState<UserItem | null>(null)
  const [pwdForm, setPwdForm] = useState({ password: '', confirmPassword: '' })
  const [pwdLoading, setPwdLoading] = useState(false)
  const [pwdError, setPwdError] = useState<string | null>(null)
  const [pwdSuccess, setPwdSuccess] = useState<string | null>(null)
  const [pwdVisible, setPwdVisible] = useState(false)

  // Verify Role and Fetch Data
  useEffect(() => {
    let mounted = true
    // Usuario cuyos datos ya están cargados. Permite distinguir un cambio real
    // de identidad de la simple rotación de credenciales (TOKEN_REFRESHED).
    let loadedUserId: string | null = null

    const initPage = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession()
        if (session && mounted) {
          loadedUserId = session.user?.id ?? null
          setSessionUser(session.user)
          if (isAdminRole(session.user?.user_metadata?.role)) {
            await fetchUsers()
          }
        }
      } catch (err) {
        console.error('Error verifying admin session:', err)
      } finally {
        if (mounted) setCheckingRole(false)
      }
    }
    initPage()

    // Suscripción reactiva a cambios de sesión (para sync inmediato si el layout refresca el rol).
    // IMPORTANTE: Supabase emite eventos en cada rotación de token y, sobre todo, refresca el
    // token al volver a la pestaña tras haberla ocultado. Recargar el directorio en esos casos
    // vaciaba la tabla con un spinner sin ningún cambio real en los datos, así que solo se
    // recarga cuando cambia la identidad o el perfil del usuario.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return

      if (!session) {
        loadedUserId = null
        setSessionUser(null)
        setUsers([])
        return
      }

      setSessionUser(session.user)

      if (!isAdminRole(session.user?.user_metadata?.role)) return

      // La primera carga la realiza initPage(); este evento llega antes de que
      // termine y provocaría una segunda petición redundante.
      if (event === 'INITIAL_SESSION') return

      const nextUserId = session.user?.id ?? null
      const identityChanged = nextUserId !== loadedUserId

      // Rotación de credenciales sin cambio de usuario: los datos no varían.
      if (event === 'TOKEN_REFRESHED' && !identityChanged) return

      loadedUserId = nextUserId
      // Refresco en segundo plano: la tabla ya visible no se reemplaza por un spinner.
      fetchUsers({ background: true })
    })

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [])

  /**
   * Carga el directorio de representantes.
   *
   * `background: true` reserva la petición sin vaciar la tabla actual: solo se
   * muestra un indicador sutil de refresco. Se usa para las sincronizaciones
   * automáticas de sesión, de modo que un refresco de token nunca interrumpa
   * la lectura del usuario.
   */
  const fetchUsers = async ({ background = false }: { background?: boolean } = {}) => {
    if (background) {
      setRefreshing(true)
    } else {
      setLoading(true)
    }
    setError(null)
    try {
      const res = await fetchWithAuth('/api/users')
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || `HTTP ${res.status}`)
      }
      const data = await res.json()
      setUsers(data.data || [])
      setDirectoryScope(data.scope || null)
      // El backend es la fuente del catálogo de roles.
      if (Array.isArray(data.roles) && data.roles.length > 0) setRoleOptions(data.roles)
    } catch (err: any) {
      // En un refresco de fondo no se sustituye la lista ya cargada por el error.
      setError(err.message || 'No se pudo cargar la lista de representantes.')
    } finally {
      if (background) {
        setRefreshing(false)
      } else {
        setLoading(false)
      }
    }
  }

  /**
   * Carga la lista de zonas comerciales reales desde `/api/zonas`, que las
   * deriva de las transacciones registradas. Evita que un administrador
   * introduzca a mano una zona con una errata que rompería el alcance RNF-12.
   */
  useEffect(() => {
    let mounted = true
    fetchWithAuth('/api/zonas')
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (mounted && Array.isArray(data?.zonas)) setZones(data.zonas)
      })
      .catch(err => console.error('No se pudieron cargar las zonas comerciales:', err))
    return () => { mounted = false }
  }, [])

  const openCreateModal = () => {
    // Un Admin Franquicia solo puede dar de alta vendedores en su propia zona,
    // así que el campo se prellena y se bloquea (el backend también lo exige).
    setFormData({
      id: '',
      email: '',
      password: '',
      name: '',
      role: ROLES.VENDEDOR,
      company: 'Laboratorios Sophia S.A.',
      zone: directoryScope?.filtered ? (directoryScope.zone || '') : ''
    })
    setFormError(null)
    setFormSuccess(null)
    setShowModal('create')
  }

  const openEditModal = (user: UserItem) => {
    setFormData({
      id: user.id,
      email: user.email,
      password: '', // Leave empty to keep unchanged
      name: user.name,
      // `user.role` ya llega normalizado desde el backend.
      role: user.role || ROLES.VENDEDOR,
      company: user.company || 'Laboratorios Sophia S.A.',
      zone: user.zone || ''
    })
    setFormError(null)
    setFormSuccess(null)
    setShowModal('edit')
  }

  const openPasswordModal = (user: UserItem) => {
    setPasswordTarget(user)
    setPwdForm({ password: '', confirmPassword: '' })
    setPwdError(null)
    setPwdSuccess(null)
    setPwdVisible(false)
  }

  /**
   * Restablece la contraseña de un usuario. El alcance por zona (RNF-12) lo
   * valida el backend: un Admin Franquicia solo puede tocar vendedores de su
   * zona, y la denegación llega aquí como HTTP 403.
   */
  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!passwordTarget) return
    setPwdError(null)
    setPwdSuccess(null)

    if (pwdForm.password.length < 8) {
      setPwdError('La contraseña debe tener al menos 8 caracteres.')
      return
    }
    if (pwdForm.password !== pwdForm.confirmPassword) {
      setPwdError('Las contraseñas no coinciden.')
      return
    }

    setPwdLoading(true)
    try {
      const res = await fetchWithAuth(`/api/users/${passwordTarget.id}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: pwdForm.password,
          confirmPassword: pwdForm.confirmPassword
        })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data.error || data.details || `HTTP ${res.status}`)
      }
      setPwdSuccess(data.message || 'Contraseña actualizada con éxito.')
      setPwdForm({ password: '', confirmPassword: '' })
      setPwdVisible(false)
    } catch (err: any) {
      setPwdError(err.message || 'No se pudo actualizar la contraseña.')
    } finally {
      setPwdLoading(false)
    }
  }

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormLoading(true)
    setFormError(null)
    setFormSuccess(null)

    try {
      if (showModal === 'create') {
        const res = await fetchWithAuth('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(formData)
        })
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData.error || 'No se pudo crear la cuenta.')
        }
        setFormSuccess('Usuario creado y activado con éxito.')
        setTimeout(() => setShowModal(null), 1500)
      } else if (showModal === 'edit') {
        const res = await fetchWithAuth(`/api/users/${formData.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: formData.name,
            role: formData.role,
            company: formData.company,
            zone: formData.zone,
            password: formData.password || undefined
          })
        })
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData.error || 'No se pudo actualizar la cuenta.')
        }
        setFormSuccess('Usuario actualizado con éxito.')
        
        // Si el administrador se editó a sí mismo, refrescar la sesión del cliente inmediatamente
        const isEditingSelf = formData.id === sessionUser?.id
        if (isEditingSelf) {
          console.log('[USER MGMT] El administrador se editó a sí mismo. Refrescando sesión local...');
          await supabase.auth.refreshSession()
        }

        setTimeout(() => setShowModal(null), 1500)
      }
      await fetchUsers()
    } catch (err: any) {
      setFormError(err.message)
    } finally {
      setFormLoading(false)
    }
  }

  const handleToggleSoftDelete = async (userId: string, isDeleted: boolean) => {
    if (!window.confirm(isDeleted ? '¿Deseas reactivar esta cuenta de representante?' : '¿Deseas inhabilitar (borrado lógico) esta cuenta? El representante no podrá iniciar sesión.')) {
      return
    }

    try {
      const url = `/api/users/${userId}${isDeleted ? '?restore=true' : ''}`
      const res = await fetchWithAuth(url, { method: 'DELETE' })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || 'Error al modificar estado del usuario.')
      }
      await fetchUsers()
    } catch (err: any) {
      alert(`Error: ${err.message}`)
    }
  }

  // Guards against unauthorized access
  if (checkingRole) {
    return (
      <div className="flex justify-center items-center h-64">
        <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-sophia-blue"></div>
      </div>
    )
  }

  if (!isAdminRole(sessionUser?.user_metadata?.role)) {
    return (
      <div className="max-w-md mx-auto text-center py-20 px-6 bg-red-950/10 border border-red-900/30 rounded-3xl animate-fadeIn">
        <ShieldAlert className="w-16 h-16 text-red-500 mx-auto mb-6" />
        <h2 className="text-2xl font-black text-white mb-2">Acceso Denegado</h2>
        <p className="text-neutral-400 text-sm mb-6 leading-relaxed">
          Esta sección está restringida a administradores (Admin General o Admin Franquicia). Solicita
          la asignación de uno de esos roles a un administrador del sistema.
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-8 animate-fadeIn">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-neutral-200 dark:border-neutral-800 pb-6">
        <div>
          <h1 className="text-3xl font-black tracking-tight text-neutral-900 dark:text-white uppercase">
            Administración de Representantes
          </h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">
            Gestiona el rol de acceso, la zona comercial y el estado lógico de las cuentas.
          </p>
        </div>
        <div className="flex items-center gap-3 w-full md:w-auto">
          <button
            onClick={() => fetchUsers()}
            disabled={refreshing}
            className="p-3 bg-neutral-100 dark:bg-neutral-900 hover:bg-neutral-200 dark:hover:bg-neutral-800 border border-neutral-200 dark:border-neutral-850 rounded-xl transition-all text-neutral-600 dark:text-neutral-350 disabled:opacity-60"
            title="Refrescar lista"
          >
            <RotateCw className={`w-5 h-5 ${refreshing ? 'animate-spin text-sophia-blue' : ''}`} />
          </button>
          <button
            onClick={openCreateModal}
            className="flex-1 md:flex-none py-3 px-5 bg-sophia-blue hover:bg-sophia-dark text-white font-bold rounded-xl transition-all shadow-[0_0_20px_rgba(17,63,156,0.35)] flex items-center justify-center gap-2 text-sm uppercase tracking-wider"
          >
            <UserPlus className="w-4 h-4 text-white" />
            Nuevo Usuario
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-500/10 text-red-400 border border-red-500/20 p-4 rounded-xl text-sm font-semibold">
          Error: {error}
        </div>
      )}

      {/* Alcance del directorio (RNF-12): un Admin Franquicia solo ve su zona. */}
      {directoryScope?.filtered && (
        directoryScope.misconfigured ? (
          <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 text-amber-600 dark:text-amber-400 p-4 rounded-xl text-sm">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              Tu cuenta de <strong>Admin Franquicia</strong> no tiene una zona comercial asignada,
              así que no se muestra ningún usuario. Solicita a un <strong>Admin General</strong> que
              te asigne una zona para poder gestionar a sus vendedores.
            </p>
          </div>
        ) : (
          <div className="flex items-start gap-3 bg-sophia-blue/5 border border-sophia-blue/20 text-sophia-dark dark:text-sophia-light p-4 rounded-xl text-sm">
            <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5 text-sophia-blue" />
            <p className="leading-relaxed">
              Directorio acotado a tu zona comercial{' '}
              <strong className="font-bold uppercase tracking-wide">{directoryScope.zone}</strong>.
            </p>
          </div>
        )
      )}

      {/* Users Table */}
      {loading ? (
        <div className="flex justify-center py-20">
          <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-sophia-blue"></div>
        </div>
      ) : (
        <div className="bg-white dark:bg-neutral-950/40 border border-neutral-200 dark:border-neutral-800/80 shadow-2xl rounded-3xl overflow-hidden transition-colors">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse table-auto md:table-fixed">
              <thead>
                <tr className="bg-neutral-55 dark:bg-neutral-900/60 border-b border-neutral-200 dark:border-neutral-800">
                  <th className="p-4 text-xs font-black tracking-widest text-neutral-500 dark:text-neutral-400 uppercase w-1/4">Usuario</th>
                  <th className="p-4 text-xs font-black tracking-widest text-neutral-500 dark:text-neutral-400 uppercase w-1/4">Correo</th>
                  <th className="p-4 text-xs font-black tracking-widest text-neutral-500 dark:text-neutral-400 uppercase w-1/5">Rol de Acceso</th>
                  <th className="p-4 text-xs font-black tracking-widest text-neutral-500 dark:text-neutral-400 uppercase w-1/6">Zona (RNF-12)</th>
                  <th className="p-4 text-xs font-black tracking-widest text-neutral-500 dark:text-neutral-400 uppercase w-1/6">Estado</th>
                  <th className="p-4 text-xs font-black tracking-widest text-neutral-500 dark:text-neutral-400 uppercase text-center w-1/6">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800/60">
                {users.map((u) => {
                  const isDeleted = u.deleted_at !== null
                  return (
                    <tr key={u.id} className={`hover:bg-neutral-100/30 dark:hover:bg-neutral-900/30 transition-colors ${isDeleted ? 'opacity-50' : ''}`}>
                      <td className="p-4 font-bold text-neutral-900 dark:text-white text-sm break-words">
                        {u.name || 'Sin Nombre'}
                      </td>
                      <td className="p-4 text-neutral-600 dark:text-neutral-350 text-sm break-words">
                        {u.email}
                      </td>
                      <td className="p-4 text-xs">
                        <span
                          className={`font-black uppercase px-2.5 py-1.5 rounded-lg border shadow-sm inline-block ${u.role === ROLES.ADMIN_GENERAL
                            ? 'bg-indigo-500/10 border-indigo-500/25 text-indigo-600 dark:text-indigo-400'
                            : u.role === ROLES.ADMIN_FRANQUICIA
                              ? 'bg-sophia-blue/10 border-sophia-blue/25 text-sophia-blue dark:text-sky-400'
                              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700'}`}
                        >
                          {roleLabel(u.role)}
                        </span>
                        {/* Rol heredado pendiente de migrar: se muestra el valor
                            literal almacenado para que no pase desapercibido. */}
                        {u.roleRaw && u.roleRaw !== u.role && (
                          <span
                            className="mt-1.5 block text-[10px] font-semibold text-amber-500"
                            title="Rol heredado: se trata como Vendedor (solo consulta) hasta que se le asigne un rol del sistema."
                          >
                            heredado: {u.roleRaw}
                          </span>
                        )}
                      </td>
                      <td className="p-4 text-xs">
                        {u.zone ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-lg text-[11px] font-bold uppercase tracking-wider">
                            <MapPin className="w-3 h-3" />
                            {u.zone}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-500/10 border border-amber-500/20 text-amber-500 rounded-lg text-[11px] font-bold uppercase tracking-wider" title="Sin zona asignada: alcance global auditado como scope_zone_unassigned">
                            Global (auditado)
                          </span>
                        )}
                      </td>
                      <td className="p-4">
                        {isDeleted ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-red-500/10 border border-red-500/20 text-red-500 rounded-lg text-xs font-bold uppercase tracking-wider">
                            Inhabilitado
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-sophia-blue/10 border border-sophia-blue/20 text-sophia-blue dark:text-sky-400 rounded-lg text-xs font-bold uppercase tracking-wider">
                            Activo
                          </span>
                        )}
                      </td>
                      <td className="p-4">
                        <div className="flex items-center justify-center gap-2">
                          <button
                            onClick={() => openEditModal(u)}
                            className="p-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-white transition-all"
                            title="Editar cuenta"
                          >
                            <UserCog className="w-5 h-5" />
                          </button>
                          <button
                            onClick={() => openPasswordModal(u)}
                            className="p-2 hover:bg-amber-500/10 rounded-lg text-neutral-500 hover:text-amber-500 transition-all"
                            title="Cambiar contraseña"
                          >
                            <KeyRound className="w-5 h-5" />
                          </button>
                          <button
                            onClick={() => handleToggleSoftDelete(u.id, isDeleted)}
                            className={`p-2 rounded-lg transition-all ${
                              isDeleted
                                ? 'text-sophia-blue dark:text-sky-400 hover:bg-sophia-blue/10'
                                : 'text-red-500 hover:bg-red-500/10'
                            }`}
                            title={isDeleted ? 'Habilitar representante' : 'Inhabilitar representante'}
                          >
                            {isDeleted ? (
                              <CheckCheck className="w-5 h-5" />
                            ) : (
                              <Trash2 className="w-5 h-5" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
                {users.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-10 text-center text-neutral-500 dark:text-neutral-400 font-medium">
                      No se encontraron cuentas de usuario registradas.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL PARA CREAR / EDITAR */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowModal(null)}></div>
          
          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl w-full max-w-lg relative z-10 shadow-2xl overflow-hidden p-8 animate-scaleIn">
            <h2 className="text-2xl font-black text-neutral-900 dark:text-white uppercase mb-6 flex items-center gap-2">
              {showModal === 'create' ? <UserPlus className="text-sophia-blue dark:text-sky-400" /> : <UserCog className="text-sophia-blue dark:text-sky-400" />}
              {showModal === 'create' ? 'Nuevo Usuario' : 'Editar Usuario'}
            </h2>

            {formSuccess && (
              <div className="mb-6 p-4 bg-sophia-blue/10 border border-sophia-blue/20 text-sophia-blue dark:text-sky-400 rounded-xl text-sm font-semibold">
                {formSuccess}
              </div>
            )}

            {formError && (
              <div className="mb-6 p-4 bg-red-500/10 border border-red-500/20 text-red-500 rounded-xl text-sm font-semibold">
                {formError}
              </div>
            )}

            <form onSubmit={handleFormSubmit} className="space-y-6">
              <div>
                <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">Nombre Completo *</label>
                <div className="relative">
                  <User className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5" />
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                    placeholder="Ej. Dr. Alejandro Gómez"
                    className="w-full pl-12 pr-4 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white placeholder-neutral-500 text-sm transition-all"
                  />
                </div>
              </div>

              {showModal === 'create' && (
                <div>
                  <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">Correo Electrónico *</label>
                  <div className="relative">
                    <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5" />
                    <input
                      type="email"
                      required
                      value={formData.email}
                      onChange={(e) => setFormData(prev => ({ ...prev, email: e.target.value }))}
                      placeholder="ejemplo@sophiasciences.com"
                      className="w-full pl-12 pr-4 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white placeholder-neutral-500 text-sm transition-all"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">
                  {showModal === 'create' ? 'Contraseña *' : 'Cambiar Contraseña (opcional)'}
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5" />
                  <input
                    type="password"
                    required={showModal === 'create'}
                    value={formData.password}
                    onChange={(e) => setFormData(prev => ({ ...prev, password: e.target.value }))}
                    placeholder={showModal === 'create' ? '••••••••' : 'Dejar en blanco para no cambiar'}
                    className="w-full pl-12 pr-4 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white placeholder-neutral-500 text-sm transition-all"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">Rol de Acceso *</label>
                  <div className="relative">
                    <Briefcase className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5 pointer-events-none" />
                    <select
                      value={formData.role}
                      onChange={(e) => setFormData(prev => ({ ...prev, role: e.target.value }))}
                      disabled={isAdminFranquicia}
                      className="appearance-none w-full pl-12 pr-8 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white text-sm transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {roleOptions.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                    {roleOptions.find(o => o.value === formData.role)?.description
                      || 'Selecciona el rol de acceso de la cuenta.'}
                  </p>
                </div>

                <div>
                  <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">Nombre Empresa *</label>
                  <div className="relative">
                    <Building2 className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5" />
                    <input
                      type="text"
                      required
                      value={formData.company}
                      onChange={(e) => setFormData(prev => ({ ...prev, company: e.target.value }))}
                      placeholder="Laboratorios Sophia"
                      className="w-full pl-12 pr-4 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white placeholder-neutral-500 text-sm transition-all"
                    />
                  </div>
                </div>
              </div>

              {/* RNF-12 · Zona comercial asignada: define el alcance de datos del usuario */}
              <div>
                <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">
                  Zona Comercial Asignada (RNF-12)
                </label>
                <div className="relative">
                  <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5 pointer-events-none" />
                  <select
                    value={formData.zone}
                    onChange={(e) => setFormData(prev => ({ ...prev, zone: e.target.value }))}
                    disabled={isAdminFranquicia}
                    className="appearance-none w-full pl-12 pr-8 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white text-sm transition-all cursor-pointer uppercase disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <option value="">
                      {isAdminGeneral ? '— Sin zona (alcance global) —' : '— Selecciona una zona —'}
                    </option>
                    {zones.map(z => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                    {/* Una zona ya asignada que no esté en el catálogo actual no
                        debe perderse al abrir el formulario. */}
                    {formData.zone && !zones.includes(formData.zone) && (
                      <option value={formData.zone}>{formData.zone} (fuera del catálogo)</option>
                    )}
                  </select>
                </div>
                <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                  {isAdminFranquicia ? (
                    <>Como <strong>Admin Franquicia</strong> solo puedes crear vendedores en
                    {' '}<strong>{directoryScope?.zone}</strong>; el backend rechaza cualquier otra con HTTP 403.</>
                  ) : isAdminGeneral ? (
                    <>La zona limita los datos que verá la cuenta. Déjala vacía en un
                    {' '}<strong>Admin General</strong> para darle alcance global.</>
                  ) : (
                    <>El vendedor solo podrá consultar los historiales de esta zona. Si se deja vacío tendrá lectura
                    global y el acceso quedará registrado como <code className="font-mono text-[10px] bg-neutral-100 dark:bg-neutral-800 px-1 rounded">scope_zone_unassigned</code> en la auditoría.</>
                  )}
                </p>
              </div>

              <div className="flex gap-4 pt-4">
                <button
                  type="button"
                  onClick={() => setShowModal(null)}
                  className="flex-1 py-3.5 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-250 dark:hover:bg-neutral-700 text-neutral-750 dark:text-neutral-200 font-bold rounded-xl text-sm transition-all uppercase tracking-wider"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={formLoading}
                  className="flex-1 py-3.5 bg-sophia-blue hover:bg-sophia-dark text-white font-bold rounded-xl text-sm transition-all uppercase tracking-wider flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(17,63,156,0.3)]"
                >
                  {formLoading && <div className="animate-spin rounded-full h-4 w-4 border-t-2 border-b-2 border-white"></div>}
                  {showModal === 'create' ? 'Crear' : 'Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL PARA CAMBIAR CONTRASEÑA */}
      {passwordTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setPasswordTarget(null)}></div>

          <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 rounded-3xl w-full max-w-md relative z-10 shadow-2xl overflow-hidden p-8 animate-scaleIn">
            <h2 className="text-2xl font-black text-neutral-900 dark:text-white uppercase mb-2 flex items-center gap-2">
              <KeyRound className="text-amber-500" />
              Cambiar Contraseña
            </h2>
            <p className="text-sm text-neutral-500 dark:text-neutral-400 mb-6 leading-relaxed">
              Cuenta de <strong className="text-neutral-700 dark:text-neutral-300 break-all">{passwordTarget.email}</strong>.
              La contraseña anterior dejará de ser válida de inmediato.
            </p>

            {pwdSuccess && (
              <div className="mb-6 p-4 bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400 rounded-xl text-sm font-semibold">
                {pwdSuccess}
              </div>
            )}

            {pwdError && (
              <div className="mb-6 p-4 bg-red-500/10 border border-red-500/20 text-red-500 rounded-xl text-sm font-semibold">
                {pwdError}
              </div>
            )}

            <form onSubmit={handlePasswordSubmit} className="space-y-5">
              <div>
                <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">
                  Nueva Contraseña *
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5" />
                  <input
                    type={pwdVisible ? 'text' : 'password'}
                    required
                    autoFocus
                    minLength={8}
                    value={pwdForm.password}
                    onChange={(e) => setPwdForm(prev => ({ ...prev, password: e.target.value }))}
                    placeholder="Mínimo 8 caracteres"
                    className="w-full pl-12 pr-12 py-3 bg-neutral-100 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white placeholder-neutral-500 text-sm transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setPwdVisible(v => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors"
                    title={pwdVisible ? 'Ocultar contraseña' : 'Mostrar contraseña'}
                  >
                    {pwdVisible ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-neutral-500 dark:text-neutral-400 text-xs font-black uppercase tracking-widest mb-2">
                  Confirmar Contraseña *
                </label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 w-5 h-5" />
                  <input
                    type={pwdVisible ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={pwdForm.confirmPassword}
                    onChange={(e) => setPwdForm(prev => ({ ...prev, confirmPassword: e.target.value }))}
                    placeholder="Repite la nueva contraseña"
                    className={`w-full pl-12 pr-4 py-3 bg-neutral-100 dark:bg-neutral-950 border rounded-xl focus:outline-none focus:border-sophia-blue text-neutral-900 dark:text-white placeholder-neutral-500 text-sm transition-all ${
                      pwdForm.confirmPassword && pwdForm.password !== pwdForm.confirmPassword
                        ? 'border-red-500/60'
                        : 'border-neutral-300 dark:border-neutral-800'
                    }`}
                  />
                </div>
                {pwdForm.confirmPassword && pwdForm.password !== pwdForm.confirmPassword && (
                  <p className="mt-2 text-[11px] font-semibold text-red-500">Las contraseñas no coinciden.</p>
                )}
              </div>

              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 leading-relaxed">
                El restablecimiento queda registrado en la auditoría como evento
                {' '}<code className="font-mono text-[10px] bg-neutral-100 dark:bg-neutral-800 px-1 rounded">password_changed</code>{' '}
                con tu usuario, IP y sello temporal (RF-16).
              </p>

              <div className="flex gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => setPasswordTarget(null)}
                  className="flex-1 py-3.5 bg-neutral-100 dark:bg-neutral-800 hover:bg-neutral-250 dark:hover:bg-neutral-700 text-neutral-750 dark:text-neutral-200 font-bold rounded-xl text-sm transition-all uppercase tracking-wider"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  disabled={pwdLoading}
                  className="flex-1 py-3.5 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl text-sm transition-all uppercase tracking-wider flex items-center justify-center gap-2 shadow-[0_0_15px_rgba(245,158,11,0.35)] disabled:opacity-60"
                >
                  {pwdLoading && <div className="animate-spin rounded-full h-4 w-4 border-t-2 border-b-2 border-white"></div>}
                  Actualizar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
