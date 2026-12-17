-- =====================================================================
-- Papelera de personal: los administradores (admin y Desarrollo
-- Organizacional) pueden enviar a una persona a la papelera sin
-- borrar su historial, restaurarla, o eliminarla definitivamente.
-- En papelera: active = false (no entra, no aparece en equipos ni
-- seguimiento) y deleted_at marca cuándo se envió.
-- Ejecutar UNA sola vez en Supabase > SQL Editor (después de 018).
-- =====================================================================

alter table public.profiles
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references public.profiles(id);

create index if not exists idx_profiles_deleted_at
  on public.profiles (deleted_at)
  where deleted_at is not null;
