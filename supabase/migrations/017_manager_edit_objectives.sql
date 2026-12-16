-- =====================================================================
-- El jefe puede editar el contenido de los objetivos de su equipo que
-- están en revisión o que ya aprobó (por si hubo una equivocación), y
-- también puede devolver a la persona un objetivo ya aprobado.
-- El estado no cambia al editar: aprobado sigue aprobado.
-- Ejecutar UNA sola vez en Supabase > SQL Editor (después de 008).
-- Si ya se corrió una versión anterior de este archivo, correrlo de
-- nuevo completo: reemplaza la política y la función sin duplicar nada.
-- =====================================================================

-- ---------- Política: el jefe también alcanza los ya aprobados ----------
drop policy if exists objectives_update on objectives;

create policy objectives_update on objectives for update to authenticated
  using (
    public.is_hr()
    or (scope = 'individual' and owner_id = auth.uid() and status in ('draft', 'returned')
        and exists (select 1 from periods p where p.id = period_id and p.allow_objectives))
    or (scope = 'individual' and public.is_manager_of(owner_id) and status in ('submitted', 'approved')
        and exists (select 1 from periods p where p.id = period_id and p.allow_objectives))
  )
  with check (
    public.is_hr()
    or (scope = 'individual' and (owner_id = auth.uid() or public.is_manager_of(owner_id)))
  );

-- ---------- Reglas del flujo: el jefe edita contenido o aprueba/devuelve ----------
create or replace function public.enforce_objective_flow() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  total int;
begin
  -- Llave de servicio o RH: sin restricciones de flujo
  if uid is null or public.is_hr() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.status := 'draft';
    new.review_comment := null;
    new.submitted_at := null;
    new.reviewed_at := null;
    new.reviewed_by := null;
    return new;
  end if;

  -- UPDATE
  if new.owner_id is distinct from old.owner_id
     or new.scope is distinct from old.scope
     or new.period_id is distinct from old.period_id then
    raise exception 'No se puede cambiar el dueño, el tipo ni el periodo del objetivo.';
  end if;

  if old.owner_id = uid then
    -- El dueño solo puede editar o enviar a revisión
    if new.status not in (old.status, 'submitted') then
      raise exception 'Solo puedes enviar el objetivo a revisión.';
    end if;
    new.review_comment := old.review_comment;
    new.reviewed_at    := old.reviewed_at;
    new.reviewed_by    := old.reviewed_by;
    if new.status = 'submitted' and old.status <> 'submitted' then
      select coalesce(sum(weight), 0) into total from objectives
       where scope = 'individual' and owner_id = new.owner_id and period_id = new.period_id
         and id <> new.id;
      if total + new.weight <> 100 then
        raise exception 'Los pesos de tus objetivos deben sumar 100%% para enviarlos a revisión (suman %).', total + new.weight;
      end if;
      new.submitted_at := now();
    end if;

  elsif public.is_manager_of(old.owner_id) then
    if new.status = old.status then
      -- Editar el contenido (en revisión o ya aprobado, por equivocación).
      -- El estado y los datos de la revisión quedan como estaban.
      if old.status not in ('submitted', 'approved') then
        raise exception 'Solo puedes editar objetivos que están en revisión o ya aprobados.';
      end if;
      new.review_comment := old.review_comment;
      new.reviewed_at    := old.reviewed_at;
      new.reviewed_by    := old.reviewed_by;
      new.submitted_at   := old.submitted_at;
    elsif (old.status = 'submitted' and new.status = 'approved')
       or (old.status in ('submitted', 'approved') and new.status = 'returned') then
      -- Aprobar, o devolver (también ya aprobado), sin tocar el contenido
      -- en el mismo movimiento. Devolver siempre lleva comentario.
      if new.title       is distinct from old.title
         or new.description is distinct from old.description
         or new.category    is distinct from old.category
         or new.weight      is distinct from old.weight then
        raise exception 'Edita el objetivo primero y apruébalo o devuélvelo después.';
      end if;
      if new.status = 'returned' and coalesce(btrim(new.review_comment), '') = '' then
        raise exception 'Escribe un comentario al devolver el objetivo.';
      end if;
      new.reviewed_at := now();
      new.reviewed_by := uid;
      new.submitted_at := old.submitted_at;
    else
      raise exception 'Solo puedes aprobar objetivos en revisión, o devolver objetivos en revisión o ya aprobados.';
    end if;

  else
    raise exception 'No tienes permiso para modificar este objetivo.';
  end if;

  return new;
end $$;
