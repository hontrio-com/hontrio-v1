'use client'

import { Database, Gauge, Timer } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card, CardHeader } from '@/components/app/surface'
import { StatCard } from '@/components/app/kpi'
import { BarTrend } from '@/components/app/charts'
import { Table, Td, Th, Tr } from '@/components/app/table'
import { FadeIn } from '@/components/app/motion'
import { useFormats } from '@/components/app/formats'
import { useTimeAgo } from '@/components/app/time'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, PageSkeleton, RefreshButton } from '@/components/admin/parts'

// =============================================
// Costuri și consum: cât ocupă baza de date (și care tabele), câte operații
// face Hontrio pe zi la Google Ads API față de limita accesului Basic, câte
// rulări au fost în ultimele 7 zile și cât au durat, plus durata fiecărui cron.
// =============================================

type Costs = {
  db: { db_bytes: number; tables: { name: string; bytes: number; rows: number }[] }
  api: { limit: number; today: string; days: { day: string; operations: number; requests: number; errors: number; mutate: number }[] }
  runs: { kind: string; trigger: string; runs: number; failed: number; avg_ms: number | null; total_ms: number | null }[]
  crons: { name: string; finished_at: string | null; ok: boolean | null; summary: string | null; duration_ms: number | null }[]
}

export default function CostsPage() {
  const { t, intlLocale } = useT()
  const f = useFormats('RON')
  const ago = useTimeAgo()
  const { data, loading, refresh } = useAdminData<Costs>('/api/admin/costs')

  if (loading && !data) return <PageSkeleton tiles={3} />
  if (!data?.db) return <LoadError />
  const mb = (bytes: number) => new Intl.NumberFormat(intlLocale, { maximumFractionDigits: bytes < 10 * 1048576 ? 1 : 0 }).format(bytes / 1048576)
  const today = data.api.days.find(d => d.day === data.api.today)
  const usedToday = today?.operations ?? 0
  const share = Math.round((usedToday / data.api.limit) * 100)
  const seconds = (ms: number | null) => (ms == null ? '—' : new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 1 }).format(ms / 1000))
  const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(intlLocale, { day: 'numeric', month: 'short' })

  return (
    <FadeIn className="space-y-6">
      <PageHeader title={t('admin.costs_title')} description={t('admin.costs_desc')} actions={<RefreshButton loading={loading} onClick={refresh} />} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label={t('admin.costs_db')} value={t('admin.costs_mb', { value: mb(data.db.db_bytes) })} icon={<Database />} footnote={t('admin.costs_db_hint')} />
        <StatCard label={t('admin.costs_api_today')} value={`${f.int.format(usedToday)} / ${f.int.format(data.api.limit)}`} icon={<Gauge />}
          footnote={<span className={cn(share >= 80 && 'font-medium text-red-600')}>{t('admin.costs_api_share', { value: share })}</span>} />
        <StatCard label={t('admin.costs_api_errors')} value={f.int.format(today?.errors ?? 0)} icon={<Timer />} footnote={t('admin.costs_api_errors_hint')} />
      </div>

      <Card>
        <CardHeader title={t('admin.costs_api_title')} description={t('admin.costs_api_hint', { limit: f.int.format(data.api.limit) })} />
        <div className="px-3 pb-4 pt-2">
          {data.api.days.length
            ? <BarTrend data={data.api.days.map(d => ({ label: dayLabel(d.day), value: d.operations }))} format={n => f.int.format(n)} height={200} />
            : <p className="px-2 py-8 text-center text-[13px] text-neutral-500">{t('admin.costs_api_none')}</p>}
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader title={t('admin.costs_tables')} description={t('admin.costs_tables_hint')} />
          <div className="mt-3">
            <Table>
              <thead><tr><Th>{t('admin.costs_table')}</Th><Th align="right">{t('admin.costs_rows')}</Th><Th align="right">{t('admin.costs_mb_col')}</Th></tr></thead>
              <tbody>
                {data.db.tables.map(tb => (
                  <Tr key={tb.name}>
                    <Td className="font-mono text-[12.5px] text-neutral-800">{tb.name}</Td>
                    <Td align="right" className="tabular-nums text-neutral-600">{f.int.format(tb.rows)}</Td>
                    <Td align="right" className="tabular-nums text-neutral-900">{mb(tb.bytes)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHeader title={t('admin.costs_runs')} description={t('admin.costs_runs_hint')} />
            <div className="mt-3">
              {data.runs.length === 0 ? <p className="px-5 pb-5 text-[13px] text-neutral-500">{t('admin.runs_none')}</p> : (
                <Table>
                  <thead><tr><Th>{t('admin.costs_run_kind')}</Th><Th align="right">{t('admin.costs_run_count')}</Th><Th align="right">{t('admin.runs_failed')}</Th><Th align="right">{t('admin.costs_run_avg')}</Th></tr></thead>
                  <tbody>
                    {data.runs.map(r => (
                      <Tr key={`${r.kind}-${r.trigger}`}>
                        <Td className="text-neutral-800">{t(`admin.runs_kind_${r.kind}`)} <span className="text-neutral-400">· {t(`admin.runs_trigger_${r.trigger}`)}</span></Td>
                        <Td align="right" className="tabular-nums">{f.int.format(r.runs)}</Td>
                        <Td align="right" className={cn('tabular-nums', r.failed > 0 ? 'text-red-600' : 'text-neutral-500')}>{f.int.format(r.failed)}</Td>
                        <Td align="right" className="tabular-nums text-neutral-600">{t('admin.costs_seconds', { value: seconds(r.avg_ms) })}</Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </div>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader title={t('admin.health_crons')} description={t('admin.costs_crons_hint')} />
            <ul className="mt-2 divide-y divide-neutral-100">
              {data.crons.length === 0 ? <li className="px-5 py-3 text-[13px] text-neutral-500">{t('admin.health_no_beat')}</li> : data.crons.map(c => (
                <li key={c.name} className="flex items-center justify-between gap-3 px-5 py-2.5 text-[13px]">
                  <span className="min-w-0">
                    <span className="block font-mono text-[12.5px] text-neutral-900">{c.name}</span>
                    <span className="block truncate text-[12px] text-neutral-500">{c.finished_at ? ago(c.finished_at) : '—'}{c.summary ? ` · ${c.summary}` : ''}</span>
                  </span>
                  <span className={cn('shrink-0 tabular-nums', c.ok === false ? 'text-red-600' : 'text-neutral-700')}>{t('admin.costs_seconds', { value: seconds(c.duration_ms) })}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </FadeIn>
  )
}
