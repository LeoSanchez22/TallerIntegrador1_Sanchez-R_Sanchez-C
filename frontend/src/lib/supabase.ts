import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

const emptyAuthApi = {
  getSession: async () => ({ data: { session: null }, error: null }),
  refreshSession: async () => ({ data: { session: null }, error: null }),
  signOut: async () => ({ error: null }),
  signInWithPassword: async () => ({ data: { user: null, session: null }, error: null }),
  signUp: async () => ({ data: { user: null, session: null }, error: null }),
  resetPasswordForEmail: async () => ({ data: null, error: null }),
  updateUser: async () => ({ data: { user: null }, error: null }),
  onAuthStateChange: () => ({
    data: {
      subscription: { unsubscribe: () => undefined },
    },
  }),
}

const safeSupabase = {
  auth: emptyAuthApi,
}

/**
 * `createClient` exige una URL http(s) válida y lanza una excepción en tiempo de
 * importación si recibe cualquier otra cosa. Eso rompía `next build` al
 * prerenderizar las páginas de autenticación cuando la variable venía vacía o
 * con un marcador (por ejemplo, en el VPS antes de rellenar el `.env`).
 * Validamos el formato para caer al `safeSupabase` degradado en vez de tumbar
 * la compilación.
 */
function isValidHttpUrl(candidate: string): boolean {
  try {
    const { protocol } = new URL(candidate)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export const supabase = supabaseUrl && supabaseAnonKey && isValidHttpUrl(supabaseUrl)
  ? createClient(supabaseUrl, supabaseAnonKey)
  : (safeSupabase as any)
