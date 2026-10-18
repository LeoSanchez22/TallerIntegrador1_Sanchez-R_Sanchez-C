import { Hono } from 'hono'
import { pool } from '../config/db.js'
import { AUDIT_EVENTS, getClientIp, getUserAgent, logSecurityEvent } from '../security/audit.js'
import { isEmail, isUuid, sanitizeText } from '../middleware/sanitize.js'
import { ROLES, ROLE_OPTIONS, isAdminRole, isAdminFranquicia, isAdminGeneral, normalizeRole, roleLabel } from '../security/roles.js'

const usersRouter = new Hono()

/** Únicos roles que pueden almacenarse (los tres del sistema). */
const ALLOWED_ROLES = new Set(Object.values(ROLES))

/** Recupera el contexto de autorización construido por el authMiddleware. */
function getAuthContext(c) {
  const ctx = c.get('authz')
  return {
    userId: ctx?.userId || c.get('jwtPayload')?.sub || null,
    email: ctx?.email || c.get('jwtPayload')?.email || null,
    role: normalizeRole(ctx?.role),
    zone: ctx?.zone || null
  }
}

/**
 * =============================================================================
 *  ALCANCE DEL DIRECTORIO DE USUARIOS  (RF-11 + RNF-12)
 * =============================================================================
 * El alcance se deriva del ROL, no de la sola presencia de una zona:
 *
 *   • admin_general     → alcance global: ve y gestiona TODO el directorio.
 *   • admin_franquicia  → alcance de zona: ve y gestiona únicamente a los
 *                         vendedores cuya `zona_comercial` coincide con la suya.
 *                         No ve a otros administradores ni a su propia cuenta.
 *                         Si no tiene zona asignada se considera mal configurado
 *                         y NO ve ningún usuario (nunca se le concede alcance
 *                         global de forma implícita).
 *   • vendedor          → sin alcance de directorio (el RBAC le niega /api/users).
 *
 * El filtro se aplica SIEMPRE en el backend (nunca solo en la interfaz), por lo
 * que un Admin Franquicia no puede obtener otros usuarios ni con una petición
 * HTTP directa.
 * =============================================================================
 */
function resolveDirectoryScope(c) {
  const actor = getAuthContext(c)

  if (isAdminGeneral(actor.role)) {
    return { isScoped: false, zone: null, misconfigured: false, actor }
  }

  if (isAdminFranquicia(actor.role)) {
    const zone = actor.zone ? String(actor.zone).trim().toUpperCase() : null
    return { isScoped: true, zone: zone || null, misconfigured: !zone, actor }
  }

  // Sin privilegios de administración: el RBAC ya debería haber cortado aquí.
  return { isScoped: true, zone: null, misconfigured: true, actor }
}

/**
 * Cláusula SQL parametrizada que acota el directorio a la zona del actor.
 * El filtro por rol de administrador se completa después en memoria con
 * `normalizeRole`, que es la única forma exacta de reconocer los alias
 * heredados ('admin', 'sales-manager', ...).
 */
function scopeClause(scope) {
  if (!scope.isScoped) return { sql: '', params: [] }
  if (!scope.zone) return { sql: 'WHERE FALSE', params: [] } // franquicia sin zona: no ve nada
  return {
    sql: `WHERE UPPER(TRIM(COALESCE(raw_user_meta_data->>'zona_comercial', raw_user_meta_data->>'zone', ''))) = $1`,
    params: [scope.zone]
  }
}

/** Verifica que un usuario concreto caiga dentro del alcance del actor. */
function isTargetInScope(scope, targetMeta) {
  if (!scope.isScoped) return true
  if (!scope.zone) return false
  const meta = targetMeta || {}
  // Nunca se gestiona a otro administrador ni a una cuenta con rol desconocido.
  if (isAdminRole(meta.role)) return false
  const targetZone = String(meta.zona_comercial || meta.zone || '').trim().toUpperCase()
  return targetZone === scope.zone
}

/** Respuesta uniforme cuando el objetivo queda fuera del alcance del admin. */
function scopeDenied(c, ip, resource, targetEmail) {
  const actor = getAuthContext(c)
  // RF-16 · El intento de gestionar un usuario fuera de alcance queda auditado.
  void logSecurityEvent({
    eventType: AUDIT_EVENTS.UNAUTHORIZED_ACCESS,
    severity: 'warning',
    userId: actor.userId,
    userEmail: actor.email,
    userRole: actor.role,
    ip,
    userAgent: getUserAgent(c),
    method: c.req.method,
    resource,
    statusCode: 403,
    details: {
      motivo: 'usuario_fuera_del_alcance_de_zona_del_administrador',
      zona_admin: actor.zone || null,
      usuario_objetivo: targetEmail || null
    }
  })
  return c.json({
    error: 'Acceso denegado',
    details: 'El usuario solicitado está fuera de tu zona comercial asignada.'
  }, 403)
}

async function fetchUserById(userId) {
  const res = await pool.query(
    'SELECT id, email, deleted_at, raw_user_meta_data FROM auth.users WHERE id = $1',
    [userId]
  )
  return res.rows[0] || null
}

/**
 * Normaliza un error del driver de PostgreSQL a un mensaje apto para el cliente.
 *
 * RNF-13 · No se filtra el texto crudo del driver (puede contener fragmentos de
 * la cadena de conexión, rutas o el detalle del TLS). El motivo real queda en el
 * log del servidor y, si aplica, en el log de auditoría de seguridad (RF-16).
 */
function describeDbError(err) {
  const message = String(err?.message || '')
  if (/certificate|self-signed|ssl|depth/i.test(message)) {
    return {
      error: 'No se pudo establecer la conexión segura con la base de datos',
      details: 'Verifica el TLS (RNF-11). En desarrollo local puedes definir PG_SSL_REJECT_UNAUTHORIZED=false en el .env.'
    }
  }
  if (/password authentication failed|authentication failed|role .* does not exist|ECIRCUITBREAKER/i.test(message)) {
    return {
      error: 'Credenciales de base de datos rechazadas',
      details: 'Revisa DATABASE_URL en el .env (usuario y contraseña de Supabase). Si hay demasiados intentos fallidos, el pooler bloquea las conexiones por unos minutos.'
    }
  }
  if (/timeout|ECONNREFUSED|ENOTFOUND|connection terminated/i.test(message)) {
    return {
      error: 'La base de datos no está disponible en este momento',
      details: 'Intenta nuevamente en unos segundos.'
    }
  }
  return {
    error: 'Error interno al consultar la base de datos',
    details: 'El incidente quedó registrado. Contacta al administrador del sistema.'
  }
}

// 1. Obtener perfil en tiempo real del usuario autenticado (incluye zona comercial)
usersRouter.get('/me', async (c) => {
  const payload = c.get('jwtPayload')
  if (!payload) {
    return c.json({ error: 'No autenticado' }, 401)
  }
  try {
    const res = await pool.query('SELECT raw_user_meta_data FROM auth.users WHERE id = $1', [payload.sub])
    if (res.rows.length === 0) {
      return c.json({ error: 'Usuario no encontrado' }, 404)
    }
    const meta = res.rows[0].raw_user_meta_data || {}
    return c.json({
      // Rol canónico (uno de los tres del sistema) y valor literal almacenado,
      // para poder detectar cuentas con roles heredados pendientes de migrar.
      role: normalizeRole(meta.role),
      roleRaw: meta.role || '',
      name: meta.full_name || '',
      company: meta.company || '',
      zone: meta.zona_comercial || meta.zone || ''
    })
  } catch (err) {
    console.error('[USERS] Error consultando /me:', err.message)
    return c.json(describeDbError(err), 500)
  }
})

// 2. Listar usuarios / representantes (RF-11: lectura exclusiva de administrador)
usersRouter.get('/', async (c) => {
  const scope = resolveDirectoryScope(c)
  try {
    const { sql: scopeSql, params: scopeParams } = scopeClause(scope)
    const res = await pool.query(`
      SELECT 
        id, 
        email, 
        created_at, 
        deleted_at,
        raw_user_meta_data
      FROM auth.users 
      ${scopeSql}
      ORDER BY created_at DESC
    `, scopeParams)
    const list = res.rows
      .map(row => {
        const meta = row.raw_user_meta_data || {}
        return {
          id: row.id,
          email: row.email,
          created_at: row.created_at,
          deleted_at: row.deleted_at,
          name: meta.full_name || '',
          // `role` es el canónico (lo que consume la interfaz); `roleRaw` es el
          // valor literal, útil para señalar roles heredados sin migrar.
          role: normalizeRole(meta.role),
          roleRaw: meta.role || '',
          company: meta.company || '',
          zone: meta.zona_comercial || meta.zone || ''
        }
      })
      // Los administradores nunca forman parte del directorio de un admin acotado.
      .filter(u => !(scope.isScoped && isAdminRole(u.role)))

    return c.json({
      data: list,
      // Catálogo de roles: el backend es la única fuente de la lista.
      roles: ROLE_OPTIONS,
      scope: scope.isScoped
        ? { filtered: true, zone: scope.zone, misconfigured: scope.misconfigured, actorRole: scope.actor.role }
        : { filtered: false, actorRole: scope.actor.role }
    })
  } catch (err) {
    // RF-16 · El fallo de acceso administrativo queda registrado con IP y hora.
    console.error('[USERS] Error listando usuarios:', err.message)
    await logSecurityEvent({
      eventType: AUDIT_EVENTS.UNAUTHORIZED_ACCESS,
      severity: 'warning',
      userId: getAuthContext(c).userId,
      userEmail: getAuthContext(c).email,
      userRole: getAuthContext(c).role,
      ip: getClientIp(c),
      method: c.req.method,
      resource: '/api/users',
      statusCode: 500,
      details: { motivo: 'fallo_consulta_directorio_usuarios', causa: 'tls_o_disponibilidad_bd' }
    })
    return c.json(describeDbError(err), 500)
  }
})

// 3. Crear usuario / representante (alta de privilegios → auditoría RF-16)
usersRouter.post('/', async (c) => {
  const actor = getAuthContext(c)
  const ip = getClientIp(c)

  try {
    const body = await c.req.json()
    const email = sanitizeText(body.email, 254).toLowerCase().trim()
    const password = typeof body.password === 'string' ? body.password : ''
    const name = sanitizeText(body.name, 120).trim()
    const role = sanitizeText(body.role, 40).trim()
    const company = sanitizeText(body.company, 160).trim()
    const zone = sanitizeText(body.zone, 120).trim().toUpperCase()

    if (!email || !password || !name || !role) {
      return c.json({ error: 'Faltan campos obligatorios (email, password, name, role)' }, 400)
    }
    if (!isEmail(email)) {
      return c.json({ error: 'El correo electrónico no tiene un formato válido' }, 400)
    }
    if (!ALLOWED_ROLES.has(role)) {
      return c.json({
        error: 'Rol no permitido',
        details: `Los roles válidos son: ${ROLE_OPTIONS.map(o => o.value).join(', ')}`
      }, 400)
    }
    if (password.length < 8) {
      return c.json({ error: 'La contraseña debe tener al menos 8 caracteres' }, 400)
    }

    // RF-11 + RNF-12 · Un Admin Franquicia solo puede dar de alta VENDEDORES
    // dentro de su propia zona comercial. No puede crear otros administradores
    // (evita la escalada de privilegios fuera de su ámbito).
    const scope = resolveDirectoryScope(c)
    if (scope.isScoped) {
      if (role !== ROLES.VENDEDOR) {
        return c.json({
          error: 'Rol fuera de tu alcance',
          details: `Como ${roleLabel(scope.actor.role)} solo puedes crear cuentas con el rol "vendedor".`
        }, 403)
      }
      if (!scope.zone || zone !== scope.zone) {
        return c.json({
          error: 'Zona comercial fuera de tu alcance',
          details: scope.zone
            ? `Como administrador de ${scope.zone} solo puedes crear vendedores en esa misma zona.`
            : 'Tu cuenta no tiene una zona comercial asignada, así que no puedes crear usuarios. Solicita su asignación a un Admin General.'
        }, 403)
      }
    }

    const metadata = JSON.stringify({
      full_name: name,
      role: role,
      company: company || 'Laboratorios Sophia S.A.',
      zona_comercial: zone || null
    })

    // NOTA: `confirmed_at` es una columna GENERADA en auth.users (Supabase la
    // deriva de email_confirmed_at / phone_confirmed_at), por lo que no puede
    // recibir un valor explícito: intentarlo falla con el error 428C9.
    const query = `
      INSERT INTO auth.users (
        instance_id, id, aud, role, email, encrypted_password,
        email_confirmed_at, last_sign_in_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, email_change, email_change_token_new,
        phone, phone_confirmed_at, phone_change, phone_change_token,
        email_change_token_current, email_change_confirm_status,
        banned_until, reauthentication_token, reauthentication_sent_at,
        is_super_admin, is_anonymous
      ) VALUES (
        '00000000-0000-0000-0000-000000000000', gen_random_uuid(), 'authenticated', 'authenticated', $1, crypt($2, gen_salt('bf', 10)),
        NOW(), NULL,
        '{"provider": "email", "providers": ["email"]}'::jsonb, $3::jsonb, NOW(), NOW(),
        '', '', '',
        NULL, NULL, '', '',
        '', 0,
        NULL, '', NULL,
        FALSE, FALSE
      ) RETURNING id;
    `
    const res = await pool.query(query, [email, password, metadata])

    await logSecurityEvent({
      eventType: AUDIT_EVENTS.USER_CREATED,
      severity: 'info',
      userId: actor.userId,
      userEmail: actor.email,
      userRole: actor.role,
      ip,
      userAgent: getUserAgent(c),
      method: 'POST',
      resource: '/api/users',
      statusCode: 201,
      details: { usuario_creado: email, rol_asignado: role, zona_asignada: zone || null }
    })

    return c.json({ success: true, userId: res.rows[0].id })
  } catch (err) {
    return c.json({ error: 'Error al crear usuario (el correo podría estar ya registrado)', details: err.message }, 500)
  }
})

// 4. Editar usuario (cambio de rol = cambio de privilegios → auditoría RF-16)
usersRouter.put('/:id', async (c) => {
  const actor = getAuthContext(c)
  const ip = getClientIp(c)
  const userId = c.req.param('id')

  if (!isUuid(userId)) {
    return c.json({ error: 'Identificador de usuario inválido' }, 400)
  }

  try {
    const body = await c.req.json()
    const name = sanitizeText(body.name, 120).trim()
    const role = sanitizeText(body.role, 40).trim()
    const company = sanitizeText(body.company, 160).trim()
    const zone = sanitizeText(body.zone, 120).trim().toUpperCase()
    const password = typeof body.password === 'string' ? body.password : ''

    if (!name || !role) {
      return c.json({ error: 'Faltan campos obligatorios (name, role)' }, 400)
    }
    if (!ALLOWED_ROLES.has(role)) {
      return c.json({
        error: 'Rol no permitido',
        details: `Los roles válidos son: ${ROLE_OPTIONS.map(o => o.value).join(', ')}`
      }, 400)
    }

    const existing = await fetchUserById(userId)
    if (!existing) {
      return c.json({ error: 'Usuario no encontrado' }, 404)
    }

    const currentMeta = existing.raw_user_meta_data || {}

    // RF-11 + RNF-12 · El Admin Franquicia solo gestiona vendedores de su zona.
    const scope = resolveDirectoryScope(c)
    if (!isTargetInScope(scope, currentMeta)) {
      return scopeDenied(c, ip, `/api/users/${userId}`, existing.email)
    }

    if (scope.isScoped) {
      // No puede ascender a nadie a administrador: sería escalada de privilegios
      // fuera de su ámbito de gestión.
      if (role !== ROLES.VENDEDOR) {
        return c.json({
          error: 'Rol fuera de tu alcance',
          details: `Como ${roleLabel(scope.actor.role)} solo puedes asignar el rol "vendedor".`
        }, 403)
      }
      // Tampoco puede mover a un vendedor a una zona que no controla.
      if (zone && zone !== scope.zone) {
        return c.json({
          error: 'Zona comercial fuera de tu alcance',
          details: `Como administrador de ${scope.zone} solo puedes asignar vendedores a esa misma zona.`
        }, 403)
      }
    }

    const updatedMeta = JSON.stringify({
      ...currentMeta,
      full_name: name,
      role: role,
      company: company || currentMeta.company || 'Laboratorios Sophia S.A.',
      zona_comercial: zone || currentMeta.zona_comercial || null
    })

    if (password && password.trim() !== '') {
      if (password.length < 8) {
        return c.json({ error: 'La contraseña debe tener al menos 8 caracteres' }, 400)
      }
      await pool.query(`
        UPDATE auth.users 
        SET 
          raw_user_meta_data = $1::jsonb,
          encrypted_password = crypt($2, gen_salt('bf', 10)),
          updated_at = NOW()
        WHERE id = $3
      `, [updatedMeta, password, userId])
    } else {
      await pool.query(`
        UPDATE auth.users 
        SET 
          raw_user_meta_data = $1::jsonb,
          updated_at = NOW()
        WHERE id = $2
      `, [updatedMeta, userId])
    }

    const previousRole = currentMeta.role || 'sin_rol'
    const roleChanged = previousRole !== role
    const zoneChanged = (currentMeta.zona_comercial || null) !== (zone || null)

    if (roleChanged || zoneChanged) {
      await logSecurityEvent({
        eventType: AUDIT_EVENTS.PRIVILEGE_CHANGE,
        severity: roleChanged ? 'critical' : 'warning',
        userId: actor.userId,
        userEmail: actor.email,
        userRole: actor.role,
        ip,
        userAgent: getUserAgent(c),
        method: 'PUT',
        resource: `/api/users/${userId}`,
        statusCode: 200,
        details: {
          usuario_modificado: existing.email,
          rol_anterior: previousRole,
          rol_nuevo: role,
          zona_anterior: currentMeta.zona_comercial || null,
          zona_nueva: zone || null,
          clave_restablecida: Boolean(password && password.trim())
        }
      })
    }

    return c.json({ success: true })
  } catch (err) {
    return c.json({ error: 'Error al actualizar usuario', details: err.message }, 500)
  }
})

// 4.b Restablecer la contraseña de un usuario (cambio de credencial → auditoría RF-16)
// Se separa de la edición general para que restablecer una contraseña no obligue
// a reenviar nombre, rol y zona, y para poder auditarlo como evento propio.
usersRouter.put('/:id/password', async (c) => {
  const actor = getAuthContext(c)
  const ip = getClientIp(c)
  const userId = c.req.param('id')

  if (!isUuid(userId)) {
    return c.json({ error: 'Identificador de usuario inválido' }, 400)
  }

  try {
    const body = await c.req.json()
    const password = typeof body.password === 'string' ? body.password : ''
    const confirm = typeof body.confirmPassword === 'string' ? body.confirmPassword : null

    if (!password || password.length < 8) {
      return c.json({ error: 'La contraseña debe tener al menos 8 caracteres' }, 400)
    }
    if (confirm !== null && confirm !== password) {
      return c.json({ error: 'Las contraseñas no coinciden' }, 400)
    }

    const existing = await fetchUserById(userId)
    if (!existing) {
      return c.json({ error: 'Usuario no encontrado' }, 404)
    }

    // RF-11 + RNF-12 · El Admin Franquicia solo restablece credenciales de los
    // vendedores de su zona: nunca de administradores ni de otras zonas.
    const scope = resolveDirectoryScope(c)
    if (!isTargetInScope(scope, existing.raw_user_meta_data)) {
      return scopeDenied(c, ip, `/api/users/${userId}/password`, existing.email)
    }

    await pool.query(`
      UPDATE auth.users
      SET encrypted_password = crypt($1, gen_salt('bf', 10)),
          updated_at = NOW()
      WHERE id = $2
    `, [password, userId])

    await logSecurityEvent({
      eventType: AUDIT_EVENTS.PASSWORD_CHANGED,
      severity: 'critical',
      userId: actor.userId,
      userEmail: actor.email,
      userRole: actor.role,
      ip,
      userAgent: getUserAgent(c),
      method: 'PUT',
      resource: `/api/users/${userId}/password`,
      statusCode: 200,
      details: {
        usuario_afectado: existing.email,
        accion: 'restablecimiento_de_contrasena_por_administrador'
      }
    })

    return c.json({ success: true, message: 'Contraseña actualizada con éxito' })
  } catch (err) {
    console.error('[USERS] Error restableciendo contraseña:', err.message)
    return c.json({ error: 'Error al actualizar la contraseña' }, 500)
  }
})

// 5. Inhabilitar / Restaurar usuario (bloqueo de acceso → auditoría RF-16)
usersRouter.delete('/:id', async (c) => {
  const actor = getAuthContext(c)
  const ip = getClientIp(c)
  const userId = c.req.param('id')
  const restore = c.req.query('restore') === 'true'

  if (!isUuid(userId)) {
    return c.json({ error: 'Identificador de usuario inválido' }, 400)
  }

  try {
    const existing = await fetchUserById(userId)

    // RF-11 + RNF-12 · Un admin acotado no puede inhabilitar ni restaurar
    // cuentas fuera de su zona comercial.
    const scope = resolveDirectoryScope(c)
    if (!isTargetInScope(scope, existing?.raw_user_meta_data)) {
      return scopeDenied(c, ip, `/api/users/${userId}`, existing?.email)
    }

    if (restore) {
      await pool.query('UPDATE auth.users SET deleted_at = NULL, updated_at = NOW() WHERE id = $1', [userId])
    } else {
      await pool.query('UPDATE auth.users SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1', [userId])
    }

    await logSecurityEvent({
      eventType: restore ? AUDIT_EVENTS.USER_CREATED : AUDIT_EVENTS.ACCOUNT_DISABLED,
      severity: restore ? 'info' : 'critical',
      userId: actor.userId,
      userEmail: actor.email,
      userRole: actor.role,
      ip,
      userAgent: getUserAgent(c),
      method: 'DELETE',
      resource: `/api/users/${userId}`,
      statusCode: 200,
      details: {
        usuario_afectado: existing?.email || null,
        accion: restore ? 'restauracion_de_cuenta' : 'inhabilitacion_de_cuenta'
      }
    })

    return c.json({
      success: true,
      message: restore ? 'Usuario restaurado con éxito' : 'Usuario inhabilitado con éxito'
    })
  } catch (err) {
    return c.json({ error: 'Error al inhabilitar/restaurar usuario', details: err.message }, 500)
  }
})

export { usersRouter }
