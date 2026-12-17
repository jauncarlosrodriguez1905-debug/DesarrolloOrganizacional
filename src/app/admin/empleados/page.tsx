import { revalidatePath } from 'next/cache'
import Link from 'next/link'
import AppShell from '@/components/AppShell'
import AdminTabs from '@/components/AdminTabs'
import { requireHr, back, done, ROLE_LABEL, type Role } from '@/lib/auth'
import { adminOrBack } from '@/lib/supabase/admin'
import { resolveAreaId } from '@/lib/areas'

const PATH = '/admin/empleados'

type Person = {
  id: string
  full_name: string
  employee_code: string | null
  role: Role
  active: boolean
  area_id: string | null
  manager_id: string | null
  deleted_at: string | null
}

/** Solo los dos administradores (admin y Desarrollo Organizacional) llegan aquí: requireHr. */
async function guardTarget(id: string) {
  const { supabase, user, role: callerRole } = await requireHr()
  if (id === user.id) back(PATH, 'No puedes enviarte a la papelera a ti mismo.')
  const admin = adminOrBack(PATH)
  const { data: target } = await admin
    .from('profiles')
    .select('full_name, role, deleted_at')
    .eq('id', id)
    .maybeSingle()
  if (!target) back(PATH, 'No se encontró a la persona.')
  if (callerRole !== 'admin' && (target.role === 'admin' || target.role === 'do_coordinator'))
    back(PATH, 'Solo un administrador puede mover a otro administrador.')
  return { supabase, user, admin, target }
}

async function trashPerson(formData: FormData) {
  'use server'
  const id = String(formData.get('id'))
  const { user, admin, target } = await guardTarget(id)
  const { data, error } = await admin
    .from('profiles')
    .update({ deleted_at: new Date().toISOString(), deleted_by: user.id, active: false })
    .eq('id', id)
    .select('id')
  if (error) back(PATH, error.message.includes('deleted_at') ? 'Falta correr la migración 019 en Supabase.' : error.message)
  if (!data || data.length === 0) back(PATH, 'No se movió: la base de datos no permitió el cambio.')
  // Bloquear el acceso mientras esté en la papelera.
  await admin.auth.admin.updateUserById(id, { ban_duration: '876000h' })
  revalidatePath(PATH)
  done(PATH, `${target.full_name} se fue a la papelera. Su historial se conserva y puedes restaurarla cuando quieras.`)
}

async function restorePerson(formData: FormData) {
  'use server'
  const id = String(formData.get('id'))
  const { admin, target } = await guardTarget(id)
  const { data, error } = await admin
    .from('profiles')
    .update({ deleted_at: null, deleted_by: null, active: true })
    .eq('id', id)
    .select('id')
  if (error) back(PATH, error.message)
  if (!data || data.length === 0) back(PATH, 'No se restauró: la base de datos no permitió el cambio.')
  await admin.auth.admin.updateUserById(id, { ban_duration: 'none' })
  revalidatePath(PATH)
  done(PATH, `${target.full_name} salió de la papelera y ya puede iniciar sesión.`)
}

async function deleteForever(formData: FormData) {
  'use server'
  const id = String(formData.get('id'))
  const { admin, target } = await guardTarget(id)
  if (!target.deleted_at) back(PATH, 'Primero envía a la persona a la papelera.')
  const { count } = await admin
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('manager_id', id)
  if (count && count > 0)
    back(PATH, `${target.full_name} es jefe de ${count} persona(s). Reasígnalas a otro jefe antes de eliminar definitivamente.`)
  // Borrar el usuario de Auth borra en cascada su perfil, objetivos y evaluaciones.
  const { error } = await admin.auth.admin.deleteUser(id)
  if (error) back(PATH, error.message)
  revalidatePath(PATH)
  done(PATH, `${target.full_name} se eliminó definitivamente, con todo su historial.`)
}

async function createEmployee(formData: FormData) {
  'use server'
  const { role: callerRole } = await requireHr()

  const fullName = String(formData.get('full_name') ?? '').trim()
  const code = String(formData.get('employee_code') ?? '').trim()
  let email = String(formData.get('email') ?? '').trim().toLowerCase()
  const password = String(formData.get('password') ?? '')
  const role = String(formData.get('role') ?? 'employee') as Role
  let areaId = String(formData.get('area_id') ?? '') || null
  const managerId = String(formData.get('manager_id') ?? '') || null

  if (!fullName) back(PATH, 'Escribe el nombre completo.')
  if (!(role in ROLE_LABEL)) back(PATH, 'Rol no válido.')
  if ((role === 'admin' || role === 'do_coordinator') && callerRole !== 'admin')
    back(PATH, 'Solo un administrador puede asignar ese rol.')
  if (password.length < 8) back(PATH, 'La contraseña temporal debe tener al menos 8 caracteres.')
  if (!email) {
    if (!code) back(PATH, 'Escribe un correo o un código de empleado.')
    email = `${code.toLowerCase()}@planta.local`
  }

  const admin = adminOrBack(PATH)
  areaId = await resolveAreaId(admin, areaId, String(formData.get('new_area') ?? ''), PATH)
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName, employee_code: code || null },
  })
  const newUser = data?.user
  if (error || !newUser) back(PATH, error?.message ?? 'No se pudo crear el usuario.')

  const { data: profileRows, error: profileError } = await admin
    .from('profiles')
    .update({ full_name: fullName, employee_code: code || null, area_id: areaId, manager_id: managerId, role })
    .eq('id', newUser.id)
    .select('id')

  if (profileError || !profileRows || profileRows.length === 0) {
    await admin.auth.admin.deleteUser(newUser.id) // evita dejar un usuario a medias
    back(PATH, profileError?.message.includes('employee_code') ? 'Ese código de empleado ya existe.' : (profileError?.message ?? 'No se creó el perfil del empleado.'))
  }

  revalidatePath(PATH)
  done(PATH, `Empleado creado: ${fullName}.`)
}

export default async function EmpleadosPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; ok?: string; q?: string }>
}) {
  const { error, ok, q } = await searchParams
  const query = (q ?? '').trim().toLowerCase()
  const { supabase, role: callerRole } = await requireHr()

  const [{ data: profiles, error: profilesError }, { data: areas }] = await Promise.all([
    supabase.from('profiles').select('id, full_name, employee_code, role, active, area_id, manager_id, deleted_at').order('full_name'),
    supabase.from('areas').select('id, name').order('name'),
  ])
  // Si la migración 019 aún no se corre, la papelera simplemente no aparece.
  const allPeople = (profilesError ? [] : (profiles ?? [])) as Person[]
  const areaList = (areas ?? []) as { id: string; name: string }[]
  const areaName = new Map(areaList.map((a) => [a.id, a.name]))
  const matches = (x: Person) =>
    !query ||
    x.full_name.toLowerCase().includes(query) ||
    (x.employee_code ?? '').toLowerCase().includes(query) ||
    ROLE_LABEL[x.role].toLowerCase().includes(query) ||
    (x.area_id ? (areaName.get(x.area_id) ?? '').toLowerCase().includes(query) : false)
  const people = allPeople.filter((x) => !x.deleted_at && matches(x))
  const trash = allPeople.filter((x) => x.deleted_at && matches(x))
  const totalPeople = allPeople.filter((x) => !x.deleted_at).length
  const personName = new Map(allPeople.map((p) => [p.id, p.full_name]))
  const roles = (Object.keys(ROLE_LABEL) as Role[]).filter(
    (r) => callerRole === 'admin' || (r !== 'admin' && r !== 'do_coordinator')
  )

  return (
    <AppShell title="Administración" subtitle="Da de alta al personal y define su área, su jefe y su rol.">
      <AdminTabs active={PATH} />
      {error && <div className="alert" role="alert">{error}</div>}
      {ok && <div className="success" role="status">{ok}</div>}
      <div className="kpi-row">
        <div className="kpi-card"><strong>{totalPeople}</strong><span>Personas registradas</span></div>
        <div className="kpi-card"><strong>{allPeople.filter((x) => !x.deleted_at && x.active && x.role === 'employee' && (!x.area_id || !x.manager_id)).length}</strong><span>Sin área o jefe</span></div>
        <div className="kpi-card"><strong>{areaList.length}</strong><span>Áreas</span></div>
        <div className="kpi-card"><strong>{allPeople.filter((x) => x.deleted_at).length}</strong><span>En papelera</span></div>
      </div>
      <form method="get" action={PATH} style={{ display: 'flex', gap: 10, marginBottom: 20, flexWrap: 'wrap' }}>
        <input
          name="q"
          defaultValue={q ?? ''}
          placeholder="Buscar por nombre, código, área o rol…"
          aria-label="Buscar personal"
          style={{ flex: '1 1 280px' }}
        />
        <button type="submit" className="btn btn--inline">Buscar</button>
        {query && <a href={PATH} className="btn btn--inline btn--ghost">Ver todos</a>}
      </form>
      {people.filter((x) => x.active && x.role === 'employee' && (!x.area_id || !x.manager_id)).length > 0 && (
        <div className="notice">
          {people.filter((x) => x.active && x.role === 'employee' && (!x.area_id || !x.manager_id)).length} personas aún no tienen área o jefe asignado
          (por ejemplo, quienes se registraron solas). Usa <strong>Editar</strong> para asignárselos.
        </div>
      )}

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Personal</h2>
              <p>
                {query
                  ? `${people.length} de ${totalPeople} personas coinciden con «${q}».`
                  : `${people.length} ${people.length === 1 ? 'persona registrada' : 'personas registradas'}.`}
              </p>
            </div>
          </div>
          {people.length === 0 ? (
            <div className="empty">
              <h3>Sin resultados</h3>
              <p>Nadie coincide con «{q}». Revisa el nombre o el código.</p>
            </div>
          ) : (
            <div className="person-list">
              {people.map((p) => (
                <article key={p.id} className="person-card">
                  <div className="person-avatar" aria-hidden="true">
                    {p.full_name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}
                  </div>
                  <div className="person-main">
                    <div className="cell-title">{p.full_name}</div>
                    <div className="cell-desc">
                      {p.employee_code ? `Código ${p.employee_code}` : 'Sin código'}
                      {!p.active && ' · Inactivo'}
                    </div>
                    <div className="person-meta">
                      <span className="tag">{ROLE_LABEL[p.role]}</span>
                      <span className="tag">{p.area_id ? areaName.get(p.area_id) : 'Sin área'}</span>
                      <span className="tag">{p.manager_id ? `Jefe: ${personName.get(p.manager_id) ?? '—'}` : 'Sin jefe'}</span>
                    </div>
                  </div>
                  <div className="person-actions">
                    <Link href={`${PATH}/${p.id}/objetivos`} className="btn btn--inline btn--ghost btn--sm">Objetivos</Link>
                    <Link href={`${PATH}/${p.id}`} className="btn btn--inline btn--ghost btn--sm">Editar</Link>
                    <form action={trashPerson}>
                      <input type="hidden" name="id" value={p.id} />
                      <button type="submit" className="btn btn--inline btn--ghost btn--sm" style={{ color: '#b3261e' }}>Papelera</button>
                    </form>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <aside className="panel panel-form">
          <h2>Nuevo empleado</h2>
          {!process.env.SUPABASE_SERVICE_ROLE_KEY && (
            <div className="notice">
              Falta la llave SUPABASE_SERVICE_ROLE_KEY en .env.local. Sin ella no se pueden crear usuarios.
            </div>
          )}
          <form action={createEmployee}>
            <label className="field">
              <span>Nombre completo</span>
              <input name="full_name" required />
            </label>
            <label className="field">
              <span>Código de empleado</span>
              <input name="employee_code" />
            </label>
            <label className="field">
              <span>Correo</span>
              <input name="email" type="email" />
              <div className="field-hint">Si no tiene correo, déjalo vacío: se crea uno interno con su código.</div>
            </label>
            <label className="field">
              <span>Contraseña temporal</span>
              <input name="password" type="text" minLength={8} required />
              <div className="field-hint">Mínimo 8 caracteres. No se le envía ningún correo: comparte la contraseña directamente con la persona.</div>
            </label>
            <label className="field">
              <span>Área</span>
              <select name="area_id" defaultValue="">
                <option value="">Sin área</option>
                {areaList.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>¿Área nueva? Agrégala aquí</span>
              <input name="new_area" placeholder="Nombre del área nueva" />
              <div className="field-hint">Si escribes un área nueva, se crea y se le asigna a esta persona.</div>
            </label>
            <label className="field">
              <span>Jefe directo</span>
              <select name="manager_id" defaultValue="">
                <option value="">Sin jefe</option>
                {people.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Rol</span>
              <select name="role" defaultValue="employee">
                {roles.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </label>
            <button type="submit" className="btn">Crear empleado</button>
          </form>
        </aside>
      </div>

      <section className="panel" style={{ marginTop: 20 }}>
        <div className="panel-head">
          <div>
            <h2>Papelera</h2>
            <p>
              {trash.length === 0
                ? 'Nadie en la papelera. Al enviar a una persona aquí deja de entrar y de aparecer en equipos y seguimiento, pero su historial se conserva.'
                : `${trash.length} ${trash.length === 1 ? 'persona' : 'personas'} en la papelera: no entran ni aparecen en equipos, y su historial se conserva.`}
            </p>
          </div>
        </div>
        {trash.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nombre</th>
                  <th>Área</th>
                  <th>Rol</th>
                  <th>En papelera desde</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {trash.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <div className="cell-title">{p.full_name}</div>
                      <div className="cell-desc">{p.employee_code ? `Código ${p.employee_code}` : 'Sin código'}</div>
                    </td>
                    <td>{p.area_id ? areaName.get(p.area_id) : <span className="muted">Sin área</span>}</td>
                    <td><span className="tag">{ROLE_LABEL[p.role]}</span></td>
                    <td>{p.deleted_at ? new Date(p.deleted_at).toLocaleDateString('es-MX') : '—'}</td>
                    <td className="num">
                      <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                        <form action={restorePerson}>
                          <input type="hidden" name="id" value={p.id} />
                          <button type="submit" className="link">Restaurar</button>
                        </form>
                        <details>
                          <summary className="link-danger" style={{ cursor: 'pointer' }}>Eliminar definitivamente</summary>
                          <form action={deleteForever} style={{ marginTop: 8 }}>
                            <input type="hidden" name="id" value={p.id} />
                            <button type="submit" className="btn btn--inline btn--sm">Sí, eliminar con todo su historial</button>
                          </form>
                        </details>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  )
}
