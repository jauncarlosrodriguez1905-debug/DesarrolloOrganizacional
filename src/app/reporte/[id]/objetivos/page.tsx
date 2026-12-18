import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { createClient } from '@/lib/supabase/server'
import { currentUser } from '@/lib/session'
import { loadPeriods, pickPeriod } from '@/lib/periods'
import { STATUS_LABEL, type ObjectiveStatus } from '@/lib/status'
import { formatDate } from '@/lib/goals'
import AppShell from '@/components/AppShell'
import PeriodPills from '@/components/PeriodPills'
import PrintButton from '@/components/PrintButton'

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
 * Hoja de objetivos de una persona, lista para PDF, en cualquier estado
 * (borrador, en revisión, aprobado o devuelto) y sin necesidad de que
 * ya esté evaluada. RLS decide quién puede ver a quién: la persona a sí
 * misma, su jefe a su equipo y los administradores a todos.
 */
export default async function ObjetivosPdfPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ p?: string }>
}) {
  const { id } = await params
  const { p } = await searchParams
  const supabase = await createClient()
  const user = await currentUser(supabase)
  if (!user) redirect('/login')

  const [{ data: person }, periods] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, full_name, employee_code, area_id, manager_id')
      .eq('id', id)
      .maybeSingle(),
    loadPeriods(supabase),
  ])
  if (!person) notFound()

  const period = pickPeriod(periods, p, 'objectives')
  if (!period) notFound()

  const [{ data: area }, { data: boss }, { data: objs }] = await Promise.all([
    person.area_id
      ? supabase.from('areas').select('name').eq('id', person.area_id).maybeSingle()
      : Promise.resolve({ data: null }),
    person.manager_id
      ? supabase.from('profiles').select('full_name').eq('id', person.manager_id).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from('objectives')
      .select('id, category, title, description, weight, status, review_comment')
      .eq('owner_id', id)
      .eq('scope', 'individual')
      .eq('period_id', period.id)
      .order('created_at'),
  ])
  const objectives = (objs ?? []) as Objective[]
  const totalWeight = objectives.reduce((sum, o) => sum + Number(o.weight), 0)
  const filename = `Objetivos - ${person.full_name} - ${period.name}`

  return (
    <AppShell
      title="Objetivos en PDF"
      subtitle="Hoja de objetivos de la persona, en cualquier estado, sin esperar la evaluación."
      meta={<span className="chip">{period.name}</span>}
    >
      <div className="no-print">
        <PeriodPills basePath={`/reporte/${id}/objetivos`} periods={periods} active={period.id} />
        <div className="report-toolbar">
          <Link href={`/reporte/${id}?p=${period.id}`} className="link">← Reporte de desempeño</Link>
          <div className="row-actions" style={{ alignItems: 'center' }}>
            <span className="muted" style={{ fontSize: 13 }}>En el diálogo, elige “Guardar como PDF”.</span>
            <PrintButton filename={filename} />
          </div>
        </div>
      </div>

      <article className="report">
        <table className="print-frame">
          <thead><tr><td><div className="print-pad" /></td></tr></thead>
          <tbody><tr><td>
            <header className="report-head">
              <div className="report-brand">
                <Image src="/jbi-logo.png" alt="JBI" width={96} height={96} className="brand-logo" />
                <div>
                  <div className="report-kicker">Objetivos del periodo</div>
                  <h1 className="report-title">{person.full_name}</h1>
                </div>
              </div>
              <div className="report-period">
                <div><strong>{period.name}</strong></div>
                <div>{formatDate(period.starts_on)} a {formatDate(period.ends_on)}</div>
              </div>
            </header>

            <dl className="report-meta">
              <div><dt>Código de empleado</dt><dd>{person.employee_code ?? '—'}</dd></div>
              <div><dt>Área</dt><dd>{area?.name ?? '—'}</dd></div>
              <div><dt>Jefe directo</dt><dd>{boss?.full_name ?? '—'}</dd></div>
              <div><dt>Peso total</dt><dd>{totalWeight}% de 100%</dd></div>
            </dl>

            {objectives.length === 0 ? (
              <p className="muted" style={{ margin: '28px 0' }}>
                Esta persona aún no tiene objetivos registrados en este periodo.
              </p>
            ) : (
              <>
                <h2 className="report-h2">Objetivos</h2>
                <table className="report-table">
                  <thead>
                    <tr>
                      <th>Objetivo</th>
                      <th>Estado</th>
                      <th className="num">Peso</th>
                    </tr>
                  </thead>
                  <tbody>
                    {objectives.map((o) => (
                      <tr key={o.id}>
                        <td>
                          <div className="cell-title">{o.title}</div>
                          <div className="cell-desc">{o.category}</div>
                          {o.description && <div className="cell-desc">{o.description}</div>}
                          {o.status === 'returned' && o.review_comment && (
                            <div className="cell-desc"><strong>Comentario del jefe:</strong> {o.review_comment}</div>
                          )}
                        </td>
                        <td><span className={`badge badge--${o.status}`}>{STATUS_LABEL[o.status]}</span></td>
                        <td className="num">{Number(o.weight)}%</td>
                      </tr>
                    ))}
                    <tr>
                      <td><strong>Total</strong></td>
                      <td />
                      <td className="num"><strong>{totalWeight}%</strong></td>
                    </tr>
                  </tbody>
                </table>
              </>
            )}

            <section className="report-block" style={{ marginTop: 48 }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 48 }}>
                <div>
                  <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                    <strong>{person.full_name}</strong>
                    <div className="muted" style={{ fontSize: 13 }}>Colaborador</div>
                  </div>
                </div>
                <div>
                  <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                    <strong>{boss?.full_name ?? '—'}</strong>
                    <div className="muted" style={{ fontSize: 13 }}>Jefe directo</div>
                  </div>
                </div>
              </div>
            </section>
          </td></tr></tbody>
        </table>
      </article>
    </AppShell>
  )
}
