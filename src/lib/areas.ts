import type { SupabaseClient } from '@supabase/supabase-js'
import { back } from '@/lib/auth'

/**
 * Área elegida en el formulario, o área nueva escrita ahí mismo:
 * si escribieron un nombre nuevo se crea (o se reutiliza si ya existe)
 * y se asigna esa. Solo administradores llegan a estas acciones.
 */
export async function resolveAreaId(
  supabase: SupabaseClient,
  areaId: string | null,
  newAreaName: string,
  backPath: string
): Promise<string | null> {
  const name = newAreaName.trim()
  if (!name) return areaId

  const { data: existing } = await supabase
    .from('areas')
    .select('id')
    .ilike('name', name)
    .maybeSingle()
  if (existing) return existing.id as string

  const { data, error } = await supabase.from('areas').insert({ name }).select('id').single()
  if (error) back(backPath, error.code === '23505' ? 'Ya existe un área con ese nombre.' : error.message)
  return data.id as string
}
