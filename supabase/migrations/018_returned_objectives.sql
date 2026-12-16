-- =====================================================================
-- Corrección del ciclo jefe <-> colaborador con la fase cerrada:
-- si el jefe devuelve un objetivo (también ya aprobado), la persona
-- siempre puede corregirlo y reenviarlo, y el jefe siempre puede
-- editarlo, devolverlo o reaprobarlo, aunque la fase de definición
-- de objetivos ya esté cerrada. Crear borradores nuevos sigue
-- requiriendo la fase abierta.
-- Ejecutar UNA sola vez en Supabase > SQL Editor (después de 017).
-- =====================================================================

drop policy if exists objectives_update on objectives;

create policy objectives_update on objectives for update to authenticated
  using (
    public.is_hr()
    or (scope = 'individual' and owner_id = auth.uid() and (
          status = 'returned'
          or (status = 'draft'
              and exists (select 1 from periods p where p.id = period_id and p.allow_objectives))
        ))
    or (scope = 'individual' and public.is_manager_of(owner_id)
        and status in ('submitted', 'approved'))
  )
  with check (
    public.is_hr()
    or (scope = 'individual' and (owner_id = auth.uid() or public.is_manager_of(owner_id)))
  );
