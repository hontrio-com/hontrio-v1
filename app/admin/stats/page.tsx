'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Activity, Megaphone, Plug, Store, Users, Wallet } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card, CardHeader } from '@/components/app/surface'
import { StatCard } from '@/components/app/kpi'
import { Segmented } from '@/components/app/tabs'
import { BarTrend } from '@/components/app/charts'
import { Table, Td, Th, Tr } from '@/components/app/table'
import { Callout } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useFormats } from '@/components/app/formats'
import { useAdminData } from '@/components/admin/use-admin-data'
import { LoadError, PageSkeleton, RefreshButton, UserAvatar } from '@/components/admin/parts'
import { useMoney } from '@/components/admin/money'
import type { Cohort, Metrics } from '@/lib/admin/metrics'

// =============================================
// Statisticile platformei: creșterea (înscrieri, utilizatori activi), pâlnia de
// activare pe o cohortă aleasă, retenția pe cohorte, conturile pierdute, venitul
// după grila de prețuri (cât ai factura) și reclamele, agregate și anonime.
// Banii îi văd doar proprietarul și financiarul.
// =============================================

type Stats = Metrics & { offers: number; recentUsers: { id: string; email: string; name: string | null; created_at: string }[]; cohort: Cohort }

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)

export default function AdminStatsPage() {
  const { t, intlLocale } = useT()
  const f = useFormats('RON')
  const money = useMoney()
  const [cohort, setCohort] = useState<Cohort>('all')
  const { data, loading, refresh } = useAdminData<Stats>(`/api/admin/stats?cohort=${cohort}`)

  if (loading && !data) return <PageSkeleton tiles={4} />
  if (!data?.funnel) return <LoadError />
  const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString(intlLocale, { month: 'short', year: 'numeric' })
  const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(intlLocale, { day: 'numeric', month: 'short' })
  const top = data.funnel[0]?.count ?? 0

  return (
    <FadeIn className="space-y-8">
      <PageHeader title={t('admin.stats_title')} description={t('admin.stats_desc')} actions={<RefreshButton loading={loading} onClick={refresh} />} />

      {/* Cifrele de acum */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={t('admin.st_clients')} value={f.int.format(data.totals.users)} icon={<Users />} footnote={t('admin.st_verified', { count: data.totals.verified })} />
        <StatCard label={t('admin.stats_stores')} value={f.int.format(data.totals.stores)} icon={<Store />} footnote={t('admin.st_offers', { count: data.offers, n: f.int.format(data.offers) })} />
        <StatCard label={t('admin.st_google')} value={f.int.format(data.totals.google)} icon={<Plug />} />
        <StatCard label={t('admin.st_campaigns_live')} value={f.int.format(data.totals.campaigns_live)} icon={<Megaphone />} />
      </div>

      {/* Creșterea */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.st_growth')}</h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Card>
            <CardHeader title={t('admin.st_signups')} description={t('admin.st_signups_hint')} />
            <div className="px-3 pb-4 pt-2">
              <BarTrend data={data.signups.map(w => ({ label: dayLabel(w.week), value: w.count }))} format={n => f.int.format(n)} height={200} />
            </div>
          </Card>
          <Card>
            <CardHeader title={t('admin.st_active')} description={t('admin.st_active_hint', { date: dayLabel(data.active.since) })} />
            <div className="grid grid-cols-3 gap-3 px-5 pt-3">
              {([['d1', data.active.d1], ['d7', data.active.d7], ['d30', data.active.d30]] as const).map(([k, v]) => (
                <div key={k} className="rounded-xl bg-neutral-50 px-3 py-2.5 ring-1 ring-inset ring-neutral-200/60">
                  <p className="text-[12px] text-neutral-500">{t(`admin.st_active_${k}`)}</p>
                  <p className="text-[20px] font-semibold tabular-nums text-neutral-950">{f.int.format(v)}</p>
                </div>
              ))}
            </div>
            <div className="px-3 pb-4 pt-3">
              {data.dau.length > 1
                ? <BarTrend data={data.dau.map(d => ({ label: dayLabel(d.day), value: d.users }))} format={n => f.int.format(n)} height={130} />
                : <p className="px-2 py-6 text-center text-[12.5px] text-neutral-500">{t('admin.st_active_collecting')}</p>}
            </div>
          </Card>
        </div>
      </section>

      {/* Pâlnia de activare */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.st_funnel')}</h2>
          <Segmented id="st-cohort" size="sm" value={cohort} onChange={setCohort}
            items={(['all', 'd90', 'd30'] as const).map(v => ({ value: v, label: t(`admin.st_cohort_${v}`) }))} />
        </div>
        <Card className="p-5">
          <ol className="space-y-2.5">
            {data.funnel.map((s, i) => {
              const prev = i ? data.funnel[i - 1].count : s.count
              return (
                <li key={s.step} className="grid grid-cols-[minmax(0,180px)_minmax(0,1fr)_auto] items-center gap-3 text-[13px]">
                  <span className="truncate text-neutral-700">{t(`admin.st_step_${s.step}`)}</span>
                  <span className="h-6 overflow-hidden rounded-md bg-neutral-100">
                    <span className="block h-full rounded-md bg-neutral-900 transition-[width] duration-500" style={{ width: `${pct(s.count, top)}%` }} />
                  </span>
                  <span className="w-28 text-right tabular-nums text-neutral-900">
                    {f.int.format(s.count)}
                    {i > 0 && <span className={cn('ml-1.5 text-[12px]', pct(s.count, prev) < 50 ? 'text-red-600' : 'text-neutral-400')}>{pct(s.count, prev)}%</span>}
                  </span>
                </li>
              )
            })}
          </ol>
          <p className="mt-4 text-[12px] leading-relaxed text-neutral-500">{t('admin.st_funnel_hint')}</p>
        </Card>
      </section>

      {/* Retenția pe cohorte */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.st_cohorts')}</h2>
        <Card className="overflow-hidden">
          {data.cohorts.length === 0 ? (
            <p className="p-5 text-[13px] text-neutral-500">{t('admin.st_cohorts_none')}</p>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{t('admin.st_cohort_month')}</Th>
                  <Th align="right">{t('admin.st_cohort_users')}</Th>
                  <Th align="right">{t('admin.st_cohort_store')}</Th>
                  <Th align="right">{t('admin.st_cohort_campaign')}</Th>
                  {[0, 1, 2, 3, 4, 5].map(k => <Th key={k} align="right">{t('admin.st_cohort_m', { n: k })}</Th>)}
                </tr>
              </thead>
              <tbody>
                {data.cohorts.map(c => (
                  <Tr key={c.month}>
                    <Td className="whitespace-nowrap font-medium text-neutral-900">{monthLabel(c.month)}</Td>
                    <Td align="right" className="tabular-nums">{f.int.format(c.users)}</Td>
                    <Td align="right" className="tabular-nums text-neutral-600">{pct(c.store, c.users)}%</Td>
                    <Td align="right" className="tabular-nums text-neutral-600">{pct(c.campaign, c.users)}%</Td>
                    {c.retention.map((r, k) => (
                      <Td key={k} align="right" className="tabular-nums">
                        {r === null ? <span className="text-neutral-300">·</span>
                          : <span className="inline-block min-w-10 rounded px-1.5 py-0.5" style={{ background: `rgba(10,10,10,${(pct(r, c.users) / 100) * 0.85})`, color: pct(r, c.users) > 45 ? '#fff' : '#404040' }}>{pct(r, c.users)}%</span>}
                      </Td>
                    ))}
                  </Tr>
                ))}
              </tbody>
            </Table>
          )}
          <p className="border-t border-neutral-100 px-5 py-3 text-[12px] leading-relaxed text-neutral-500">{t('admin.st_cohorts_hint', { date: dayLabel(data.active.since) })}</p>
        </Card>
      </section>

      {/* Conturile pierdute */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.st_churn')}</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label={t('admin.st_deleted_30d')} value={f.int.format(data.churn.deleted_30d)} icon={<Activity />} footnote={t('admin.st_deleted_total', { count: data.churn.deleted_total })} />
          <StatCard label={t('admin.st_deleted_campaigns')} value={f.int.format(data.churn.deleted_after_campaigns_90d)} icon={<Megaphone />} footnote={t('admin.st_last_90d')} />
          <StatCard label={t('admin.st_dormant')} value={f.int.format(data.churn.dormant)} icon={<Users />} footnote={t('admin.st_dormant_hint')} />
          <StatCard label={t('admin.st_revoked')} value={f.int.format(data.churn.stores_revoked)} icon={<Store />} footnote={t('admin.st_revoked_hint')} />
        </div>
      </section>

      {/* Venitul după grilă: doar proprietarul și financiarul */}
      {data.revenue && (
        <section className="space-y-3">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.st_revenue')}</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <StatCard label={t('admin.st_projection_sales')} value={money.many(data.revenue.projection.sales)} icon={<Wallet />} footnote={t('admin.st_projection_hint')} />
            <StatCard label={t('admin.st_projection_fees')} value={money.many(data.revenue.projection.fees)} icon={<Wallet />} footnote={t('admin.st_fees_hint')} />
          </div>
          <Card className="overflow-hidden">
            <Table>
              <thead>
                <tr>
                  <Th>{t('admin.st_month')}</Th>
                  <Th align="right">{t('admin.st_orders')}</Th>
                  <Th align="right">{t('admin.st_sales')}</Th>
                  <Th align="right">{t('admin.st_fees')}</Th>
                  <Th align="right">{t('admin.st_paying')}</Th>
                </tr>
              </thead>
              <tbody>
                {data.revenue.months.length === 0 ? (
                  <Tr><Td colSpan={5} className="text-neutral-500">{t('admin.st_revenue_none')}</Td></Tr>
                ) : data.revenue.months.map(m => (
                  <Tr key={m.month}>
                    <Td className="whitespace-nowrap font-medium text-neutral-900">{monthLabel(m.month)}</Td>
                    <Td align="right" className="tabular-nums">{f.int.format(m.orders)}</Td>
                    <Td align="right" className="tabular-nums">{money.many(m.sales)}</Td>
                    <Td align="right" className="tabular-nums font-medium text-neutral-900">{money.many(m.fees)}</Td>
                    <Td align="right" className="tabular-nums text-neutral-600">{f.int.format(m.paying)}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </section>
      )}

      {/* Reclamele, agregate și anonime */}
      {data.ads && (
        <section className="space-y-3">
          <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('admin.st_ads')}</h2>
          {data.ads.hidden ? (
            <Callout tone="info">{t('admin.st_ads_hidden', { count: 3 })}</Callout>
          ) : (
            <Card className="overflow-hidden">
              <Table>
                <thead>
                  <tr>
                    <Th>{t('admin.st_month')}</Th>
                    <Th align="right">{t('admin.st_spend')}</Th>
                    <Th align="right">{t('admin.st_value')}</Th>
                    <Th align="right">{t('admin.st_conversions')}</Th>
                    <Th align="right">ROAS</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.ads.months.map(m => (
                    <Tr key={`${m.month}-${m.currency}`}>
                      <Td className="whitespace-nowrap font-medium text-neutral-900">{monthLabel(m.month)}</Td>
                      <Td align="right" className="tabular-nums">{money.one(m.spend, m.currency)}</Td>
                      <Td align="right" className="tabular-nums">{money.one(m.value, m.currency)}</Td>
                      <Td align="right" className="tabular-nums">{f.int.format(Math.round(m.conversions))}</Td>
                      <Td align="right" className="tabular-nums font-medium text-neutral-900">{m.roas ?? '—'}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
              <p className="border-t border-neutral-100 px-5 py-3 text-[12px] text-neutral-500">{t('admin.st_ads_hint', { count: 3 })}</p>
            </Card>
          )}
        </section>
      )}

      {/* Ultimii înscriși */}
      <Card>
        <CardHeader title={t('admin.stats_recent_users')} />
        <ul className="mt-3 divide-y divide-neutral-100 border-t border-neutral-100">
          {data.recentUsers.map(user => (
            <li key={user.id}>
              <Link href={`/admin/users/${user.id}`} className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-neutral-50">
                <UserAvatar name={user.name} email={user.email} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-neutral-900">{user.name || user.email}</p>
                  <p className="truncate text-[12px] text-neutral-500">{user.email}</p>
                </div>
                <p className="shrink-0 text-[12px] tabular-nums text-neutral-400">{f.date.format(new Date(user.created_at))}</p>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </FadeIn>
  )
}
