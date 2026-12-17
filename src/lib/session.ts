import type { SupabaseClient } from '@supabase/supabase-js'

export type SessionUser = { id: string; email: string | null }

/**
 * Usuario de la sesión sin viaje de red a Supabase Auth en cada vista:
 * getClaims() verifica la firma del token localmente (y refresca la
 * sesión si venció). getUser() validaba contra el servidor en CADA
 * clic, y eso era gran parte de la espera entre vistas.
 * La seguridad de los datos la sigue imponiendo RLS en cada consulta.
 */
export async function currentUser(supabase: SupabaseClient): Promise<SessionUser | null> {
  const { data, error } = await supabase.auth.getClaims()
  if (error || !data?.claims?.sub) return null
  return {
    id: data.claims.sub,
    email: typeof data.claims.email === 'string' ? data.claims.email : null,
  }
}
