import { notFound, redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import Link from 'next/link'
import AppShell from '@/components/AppShell'
import AdminTabs from '@/components/AdminTabs'
import PeriodPills from '@/components/PeriodPills'
import { requireHr, ROLE_LABEL, type Role } from '@/lib/auth'
import { loadPeriods, pickPeriod } from '@/lib/periods'
import { STATUS_LABEL, type ObjectiveStatus } from '@/lib/status'
import { evidenceCounts, evidenceLabel } from '@/lib/evidence'

type Objective = {
  id: string
  category: string
  title: string
  description: string | null
  weight: number
  status: ObjectiveStatus
  review_comment: string | null
}

/**
 * Objetivos de cualquier persona para los dos administradores (admin y
 * Desarrollo Organizacional): verlos y también editarlos. La base ya
 * permite a is_hr() leer y actualizar objetivos en cualquier estado;
 * al editar, el estado no cambia.
 */
async function editObjective(formData: FormData) {
  'use server'
  const { supabase } = await requireHr()
  const personId = String(formData.get('person_id') ?? '')
  const objectiveId = String(formData.get('id') ?? '')
  const periodId = String(formData.get('period_id') ?? '')
  const back = `/admin/empleados/${personId}/objetivos${periodId ? `?p=${periodId}` : ''}`
  const fail = (m: string): never => redirect(`${back}${back.includes('?') ? '&' : '?'}error=${encodeURIComponent(m)}`)

  const category = String(formData.get('category') ?? '').trim()
  const title = String(formData.get('title') ?? '').trim()
  const description = String(formData.get('description') ?? '').trim()
  const weight = Number(formData.get('weight'))
  if (!category || !title) fail('La categoría y el título son obligatorios.')
  if (!Number.isInteger(weight) || weight < 1 || weight > 100) fail('El peso debe ser un número entre 1 y 100.')

  const { data, error } = await supabase
    .from('objectives')
    .update({ category, title, description: description || null, weight })
    .eq('id', objectiveId)
    .eq('owner_id', personId)
    .select('id')
  if (error) fail(`No se guardó: ${error.message}`)
  if (!data?.length) fail('No se guardó ningún cambio. Revisa que el objetivo siga existiendo.')

  revalidatePath(`/admin/empleados/${personId}/objetivos`)
  redirect(`${back}${back.includes('?') ? '&' : '?'}ok=${encodeURIComponent('Objetivo actualizado.')}`)
}
export default async function VerObjetivosPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ p?: string; ok?: string; error?: string }>
}) {
  const { id } = await params
  const { p, ok, error } = await searchParams
  const { supabase } = await requireHr()

  const [{ data: person }, periods] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, full_name, employee_code, role, area_id, manager_id')
      .eq('id', id)
      .maybeSingle(),
    loadPeriods(supabase),
  ])
  if (!person) notFound()

  const [{ data: area }, { data: manager }] = await Promise.all([
    person.area_id
      ? supabase.from('areas').select('name').eq('id', person.area_id).maybeSingle()
      : Promise.resolve({ data: null }),
    person.manager_id
      ? supabase.from('profiles').select('full_name').eq('id', person.manager_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ])

  const period = pickPeriod(periods, p, 'objectives')
  const { data } = period
    ? await supabase
        .from('objectives')
        .select('id, category, title, description, weight, status, review_comment')
        .eq('scope', 'individual')
        .eq('owner_id', id)
        .eq('period_id', period.id)
        .order('created_at')
    : { data: [] }
  const rows = (data ?? []) as Objective[]
  const evCount = await evidenceCounts(supabase, rows.map((o) => o.id))
  const total = rows.reduce((acc, o) => acc + o.weight, 0)
  const approved = rows.filter((o) => o.status === 'approved').length

  return (
    <AppShell
      title="Objetivos del personal"
      subtitle="Como administrador puedes ver y editar los objetivos de esta persona. El estado no cambia al editar."
      meta={<span className="chip">Administradores</span>}
    >
      <AdminTabs active="/admin/empleados" />
      {error && <div className="alert" role="alert">{error}</div>}
      {ok && <div className="success" role="status">{ok}</div>}
      <div className="report-toolbar">
        <Link href="/admin/empleados" className="link">← Volver a Empleados</Link>
        <Link href={`/reporte/${id}/objetivos${period ? `?p=${period.id}` : ''}`} className="btn btn--inline" prefetch={true}>
          Exportar objetivos en PDF
        </Link>
      </div>

      <div className="kpi-row">
        <div className="kpi-card"><strong>{rows.length}</strong><span>Objetivos en {period?.name ?? 'el periodo'}</span></div>
        <div className="kpi-card"><strong>{total}%</strong><span>Peso total asignado</span></div>
        <div className="kpi-card"><strong>{approved}</strong><span>Aprobados</span></div>
        <div className="kpi-card"><strong>{rows.length - approved}</strong><span>En borrador, revisión o devueltos</span></div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>{person.full_name}</h2>
            <p>
              {ROLE_LABEL[person.role as Role]}
              {person.employee_code ? ` · Código ${person.employee_code}` : ''}
              {area?.name ? ` · ${area.name}` : ' · Sin área'}
              {manager?.full_name ? ` · Jefe: ${manager.full_name}` : ' · Sin jefe'}
            </p>
          </div>
          <div className="meter" data-complete={total === 100}>
            <div className="meter-label"><strong>{total}%</strong> de 100%</div>
            <div className="meter-track">
              <div className="meter-fill" style={{ width: `${Math.min(total, 100)}%` }} />
            </div>
          </div>
        </div>

        {period && (
          <div style={{ padding: '0 22px 6px' }}>
            <PeriodPills basePath={`/admin/empleados/${id}/objetivos`} periods={periods} active={period.id} />
          </div>
        )}

        {!period ? (
          <div className="empty"><h3>Sin periodo activo</h3><p>Aún no hay un periodo publicado.</p></div>
        ) : rows.length === 0 ? (
          <div className="empty">
            <h3>Sin objetivos en {period.name}</h3>
            <p>Esta persona aún no define objetivos en este periodo.</p>
          </div>
        ) : (
          <div className="person-list">
            {rows.map((o) => (
              <article key={o.id} className="person-card">
                <div className="person-main">
                  <div className="cell-title">{o.title}</div>
                  {o.description && <div className="cell-desc">{o.description}</div>}
                  {o.status === 'returned' && o.review_comment && (
                    <div className="review-note"><strong>Comentario de su jefe:</strong> {o.review_comment}</div>
                  )}
                  <div className="person-meta">
                    <span className="tag">{o.category}</span>
                    <span className={`badge badge--${o.status}`}>{STATUS_LABEL[o.status]}</span>
                    <span className="tag">Peso {o.weight}%</span>
                    {o.status === 'approved' && (
                      <Link href={`/objetivos/${o.id}/evidencias`} className="tag" style={{ textDecoration: 'none' }}>
                        {evidenceLabel(evCount.get(o.id))}
                      </Link>
                    )}
                  </div>
                  <details style={{ marginTop: 10 }}>
                    <summary className="link" style={{ cursor: 'pointer' }}>
                      Editar objetivo{o.status === 'approved' ? ' (ya aprobado)' : ''}
                    </summary>
                    <form action={editObjective} style={{ marginTop: 12 }}>
                      <input type="hidden" name="id" value={o.id} />
                      <input type="hidden" name="person_id" value={id} />
                      <input type="hidden" name="period_id" value={period.id} />
                      <label className="field">
                        <span>Categoría</span>
                        <input name="category" defaultValue={o.category} required />
                      </label>
                      <label className="field">
                        <span>Título del objetivo</span>
                        <input name="title" defaultValue={o.title} required />
                      </label>
                      <label className="field">
                        <span>Descripción</span>
                        <textarea name="description" defaultValue={o.description ?? ''} />
                      </label>
                      <label className="field" style={{ maxWidth: 160 }}>
                        <span>Peso (%)</span>
                        <input name="weight" type="number" min={1} max={100} defaultValue={o.weight} required />
                      </label>
                      <button type="submit" className="btn btn--inline btn--sm">Guardar cambios</button>
                    </form>
                  </details>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </AppShell>
  )
}
