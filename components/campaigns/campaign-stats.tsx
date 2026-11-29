'use client'

import { useMemo } from 'react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { Button } from '@/components/app/button'
import { ChangePill, chartPoints, MetricTabs, type MetricTab } from '@/components/app/metric-tabs'
import { Callout, Skeleton } from '@/components/app/feedback'
import { PeriodPicker, usePeriodText } from '@/components/app/period-picker'
import { dimmed } from '@/components/app/use-period-data'
import { useTimeAgo } from '@/components/app/time'
import type { Formats } from '@/components/app/formats'
import { change, derive, type Totals } from '@/lib/campaigns/stats'
import { bucketsOf, CHART_DAYS, type Period, type PeriodChoice } from '@/lib/period'

// =============================================
// Cifrele din fișa unei campanii, pe perioada aleasă în fișă (la deschidere,
// cea a paginii): clicurile, cheltuiala, conversiile și valoarea ca taburi,
// cu graficul celui ales (components/app/metric-tabs.tsx), apoi celelalte
// șase cifre (toate cu schimbarea față de tot atâtea zile chiar dinainte),
// produsele cu cele mai multe clicuri și ce au căutat oamenii. Citite de fișă
// din /api/campaigns/stats, pentru campaniile Google din spatele ei.
// =============================================

export type StatsData = {
  /** Perioada aleasă și aceeași perioadă pe zilele citite din Google Ads (null = nicio zi a ei nu e citită încă). */
  period: Period
  ads: Period | null
  live_at: string | null
  currency: string | null
  totals: Totals
  previous: Totals
  /** Pe zi, fiecare zi citită: perioada dinainte și zilele graficului (perioada, dar cel puțin 14 zile). */
  daily: (Totals & { date: string })[]
  /** Sumele perioadei pe fiecare campanie Hontrio din spatele fișei (ad_campaigns.id). */
  campaigns: Record<string, Totals>
  /** Produsele, cu numele și poza din magazin (serverul le caută după ID-ul din Merchant Center). */
  products: { total: number; top: (Totals & { item_id: string; title?: string | null; variant_title?: string | null; image_url?: string | null })[] }
  terms: { total: number; from: string | null; to: string | null; top: (Totals & { term: string })[] }
  /** Conversiile și valoarea au luat comenzile din magazin acolo unde Google a numărat mai puține. */
  store_counted?: boolean
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-neutral-400">{children}</h3>
}

export function CampaignStats({ stats, busy, failed, onRetry, choice, onChoice, f }: {
  stats: StatsData | null
  /** Pe ecran sunt încă cifrele altei perioade. */
  busy: boolean
  failed: boolean
  onRetry: () => void
  choice: PeriodChoice
  onChoice: (choice: PeriodChoice) => void
  f: Formats
}) {
  const { t, intlLocale } = useT()
  const ago = useTimeAgo()
  const text = usePeriodText()
  const pct = useMemo(() => new Intl.NumberFormat(intlLocale, { style: 'percent', maximumFractionDigits: 2 }), [intlLocale])

  if (!stats && !failed) return <div className="space-y-3"><Skeleton className="h-8 w-64" /><Skeleton className="h-40" /><Skeleton className="h-52" /></div>
  if (!stats) {
    return <Callout tone="danger" action={<Button size="sm" onClick={onRetry}>{t('catalog.retry')}</Button>}>{t('campaigns.st_error')}</Callout>
  }

  const ads = stats.ads
  const today = stats.period.today
  const now = derive(stats.totals)
  const before = derive(stats.previous)
  const money2 = (n: number) => f.money2.format(n)
  // Graficul: pe zile până la trei luni, apoi pe săptămâni; o perioadă scurtă se vede printre zilele dinaintea ei
  const byDay = new Map(stats.daily.map(p => [p.date, p]))
  const sumOf = (key: 'clicks' | 'cost' | 'conversions' | 'value') => (rows: Totals[]) => rows.reduce((s, r) => s + r[key], 0)
  const points = (key: 'clicks' | 'cost' | 'conversions' | 'value') => (ads ? chartPoints(ads, byDay, sumOf(key), b => text.bucket(b, today)) : [])
  const weekly = ads ? bucketsOf(ads.window_from, ads.to, CHART_DAYS)[0]?.unit === 'week' : false
  const focus = ads && ads.window_from < ads.from ? text.day(ads.from, today) : undefined
  // Doar zilele graficului: fără afișări și fără cheltuială, graficul n-are ce arăta
  const empty = !ads || stats.daily.every(p => p.date < ads.window_from || (!p.impressions && !p.cost))
  const money = (n: number) => f.money.format(n)
  const tabs: MetricTab[] = [
    { key: 'clicks', label: t('campaigns.st_clicks'), value: stats.totals.clicks, format: n => f.int.format(n), delta: change(stats.totals.clicks, stats.previous.clicks), points: points('clicks') },
    { key: 'cost', label: t('campaigns.st_spend'), value: stats.totals.cost, format: money, axisFormat: n => f.compact.format(n), delta: change(stats.totals.cost, stats.previous.cost), points: points('cost') },
    { key: 'conversions', label: t('campaigns.st_conversions'), value: stats.totals.conversions, format: n => f.num.format(n), delta: change(stats.totals.conversions, stats.previous.conversions), points: points('conversions') },
    { key: 'value', label: t('campaigns.st_value'), value: stats.totals.value, format: money, axisFormat: n => f.compact.format(n), delta: change(stats.totals.value, stats.previous.value), points: points('value') },
  ]
  // Celelalte cifre, mai mici, sub grafic
  const tiles: { label: string; value: string; delta: number | null; bad?: boolean }[] = [
    { label: t('campaigns.st_impressions'), value: f.int.format(stats.totals.impressions), delta: change(stats.totals.impressions, stats.previous.impressions) },
    { label: t('campaigns.st_ctr'), value: now.ctr === null ? '—' : pct.format(now.ctr), delta: change(now.ctr, before.ctr) },
    { label: t('campaigns.st_cpc'), value: now.cpc === null ? '—' : money2(now.cpc), delta: change(now.cpc, before.cpc) },
    { label: t('campaigns.st_conv_rate'), value: now.conv_rate === null ? '—' : pct.format(now.conv_rate), delta: change(now.conv_rate, before.conv_rate) },
    { label: t('campaigns.st_cost_per_conv'), value: now.cost_per_conv === null ? '—' : money2(now.cost_per_conv), delta: change(now.cost_per_conv, before.cost_per_conv) },
    // Sub 1, reclamele au costat mai mult decât au adus vânzările
    { label: t('campaigns.st_roas'), value: now.roas === null ? '—' : f.num.format(now.roas), delta: change(now.roas, before.roas), bad: now.roas !== null && now.roas < 1 },
  ]

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <SectionTitle>{t('campaigns.st_title')}</SectionTitle>
          {ads && (
            <p className="mt-1 text-[12px] text-neutral-400">
              {t('campaigns.st_range', { from: text.day(ads.from, today), to: text.day(ads.to, today) })}
              {stats.live_at ? ` · ${t('campaigns.st_updated', { ago: ago(stats.live_at) })}` : ''}
            </p>
          )}
        </div>
        <PeriodPicker size="sm" value={choice} onChange={onChoice} today={today} busy={busy} />
      </div>

      {failed && <Callout tone="warning" action={<Button size="sm" onClick={onRetry}>{t('catalog.retry')}</Button>}>{t('overview.period_load_error')}</Callout>}

      {!ads ? (
        <p className="rounded-xl border border-dashed border-neutral-200 px-4 py-5 text-center text-[13px] text-neutral-500">{t('campaigns.period_unread')}</p>
      ) : (
        <div className="space-y-5" aria-busy={busy} style={dimmed(busy)}>
          <MetricTabs tabs={tabs} focus={focus} height={190}
            caption={t(weekly ? 'campaigns.st_per_week' : 'campaigns.st_per_day')}
            empty={empty ? <p className="mx-5 mb-5 mt-3 rounded-xl border border-dashed border-neutral-200 px-4 py-5 text-center text-[13px] text-neutral-500">{t('campaigns.period_empty')}</p> : undefined} />

          <div>
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-neutral-200/70 ring-1 ring-neutral-200/70 sm:grid-cols-3">
              {tiles.map(k => (
                <div key={k.label} className="bg-white px-3.5 py-3">
                  <dt className="text-[12px] text-neutral-500">{k.label}</dt>
                  <dd className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={cn('text-[17px] font-semibold tabular-nums tracking-[-0.015em]', k.bad ? 'text-red-600' : 'text-neutral-950')}>{k.value}</span>
                    <ChangePill value={k.delta} />
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-[12px] text-neutral-400">{t('campaigns.st_compare', { count: ads.days })}</p>
            {stats.store_counted && <p className="mt-1 text-[12px] leading-relaxed text-neutral-500">{t('common.store_counted_note')}</p>}
          </div>

          <div>
            <SectionTitle>{t('campaigns.st_products_title')}</SectionTitle>
            {stats.products.top.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-neutral-200 px-4 py-5 text-center text-[13px] text-neutral-500">{t('campaigns.st_products_none')}</p>
            ) : (
              <>
                <div className="mt-3 overflow-x-auto rounded-xl border border-neutral-200/80">
                  <table className="w-full min-w-[520px] text-left text-[13px]">
                    <thead className="text-[12px] text-neutral-500">
                      <tr className="border-b border-neutral-100">
                        <th className="px-3 py-2 font-medium">{t('campaigns.st_col_product')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_clicks')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_spend')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_cpc')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_conversions')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_value')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {stats.products.top.map(p => {
                        const cpc = derive(p).cpc
                        return (
                          <tr key={p.item_id}>
                            <td className="px-3 py-2">
                              <div className="flex min-w-0 items-center gap-2.5">
                                {p.image_url
                                  // eslint-disable-next-line @next/next/no-img-element
                                  ? <img src={p.image_url} alt="" className="size-8 shrink-0 rounded-md object-cover ring-1 ring-neutral-200/70" />
                                  : <span className="size-8 shrink-0 rounded-md bg-neutral-100" />}
                                <span className="min-w-0">
                                  <span className="block max-w-[220px] truncate text-neutral-900">{p.title || p.item_id}</span>
                                  {p.variant_title && <span className="block max-w-[220px] truncate text-[12px] text-neutral-400">{p.variant_title}</span>}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">{f.int.format(p.clicks)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{f.money.format(p.cost)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{cpc === null ? '—' : money2(cpc)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{f.num.format(p.conversions)}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{f.money.format(p.value)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[12px] text-neutral-400">{t('campaigns.st_products_hint', { count: stats.products.total })}</p>
              </>
            )}
          </div>

          <div>
            <SectionTitle>{t('campaigns.st_terms_title')}</SectionTitle>
            {stats.terms.top.length === 0 ? (
              <p className="mt-3 rounded-xl border border-dashed border-neutral-200 px-4 py-5 text-center text-[13px] text-neutral-500">{t('campaigns.st_terms_none')}</p>
            ) : (
              <>
                <div className="mt-3 overflow-x-auto rounded-xl border border-neutral-200/80">
                  <table className="w-full min-w-[440px] text-left text-[13px]">
                    <thead className="text-[12px] text-neutral-500">
                      <tr className="border-b border-neutral-100">
                        <th className="px-3 py-2 font-medium">{t('campaigns.st_col_term')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_clicks')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_spend')}</th>
                        <th className="px-3 py-2 text-right font-medium">{t('campaigns.st_conversions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {stats.terms.top.map(s => (
                        <tr key={s.term}>
                          <td className="max-w-[260px] truncate px-3 py-2 text-neutral-900">{s.term}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{f.int.format(s.clicks)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{f.money.format(s.cost)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{f.num.format(s.conversions)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {/* Căutările vin din trecerea zilnică, pe ultimele 30 de zile, oricare ar fi perioada aleasă */}
                {stats.terms.to && (
                  <p className="mt-2 text-[12px] text-neutral-400">{t('campaigns.st_terms_hint', { count: stats.terms.total, to: text.day(stats.terms.to, today) })}</p>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
