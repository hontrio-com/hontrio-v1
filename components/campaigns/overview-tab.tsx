'use client'

import { useMemo, useState } from 'react'
import { ArrowRight, Bot, ChartLine, Inbox, Sparkles } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { Card, CardHeader } from '@/components/app/surface'
import { Button, textActionStyles } from '@/components/app/button'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/app/badge'
import { KpiCard } from '@/components/app/kpi'
import { TrendChart, CHART } from '@/components/app/charts'
import { Segmented } from '@/components/app/tabs'
import { FadeIn } from '@/components/app/motion'
import { Callout, EmptyState, Skeleton } from '@/components/app/feedback'
import { useTimeAgo } from '@/components/app/time'
import { usePeriodText } from '@/components/app/period-picker'
import { dimmed } from '@/components/app/use-period-data'
import { CampaignTable } from '@/components/campaigns/campaign-table'
import type { Formats } from '@/components/app/formats'
import type { CampaignView } from '@/components/campaigns/views'
import type { ActionItem } from '@/components/campaigns/types'
import type { CampaignFigures } from '@/lib/campaigns/figures'
import type { Mode, Plan } from '@/lib/campaigns/plan'
import { bucketsOf, CHART_DAYS, daysBetween } from '@/lib/period'

// =============================================
// Prezentarea campaniilor: cele patru cifre care contează (vânzările aduse,
// ROAS-ul, cheltuiala și conversiile, pe perioada aleasă sus, față de tot
// atâtea zile chiar dinainte), evoluția lor, ce așteaptă pilotul de la tine
// și campaniile.
// =============================================

type Metric = 'value' | 'cost'
type Sum = { cost: number; value: number; conversions: number }
const ZERO: Sum = { cost: 0, value: 0, conversions: 0 }

export function OverviewTab({ plan, views, figures, busy, failed, onRetry, periodLabel, mode, proposals, journal, f, onOpen, onTab, onNew }: {
  plan: Plan
  views: CampaignView[]
  /** Cifrele perioadei alese; null = încă se încarcă (sau n-au putut fi citite). */
  figures: CampaignFigures | null
  /** Pe ecran sunt încă cifrele altei perioade. */
  busy: boolean
  failed: boolean
  onRetry: () => void
  /** Numele perioadei alese (ex. „Ultimele 30 de zile”). */
  periodLabel: string
  mode: Mode
  proposals: ActionItem[]
  journal: ActionItem[]
  f: Formats
  onOpen: (v: CampaignView) => void
  onTab: (tab: 'campaigns' | 'pilot') => void
  onNew: () => void
}) {
  const { t } = useT()
  const text = usePeriodText()
  const [metric, setMetric] = useState<Metric>('value')
  const ago = useTimeAgo()
  const ads = figures?.ads ?? null
  const today = figures?.period.today ?? ''

  const { cur, prev, byDay } = useMemo(() => {
    const byDay = new Map((figures?.daily ?? []).map(d => [d.date, d]))
    const sum = (from: string, to: string) => {
      let s = ZERO
      for (const [d, p] of byDay) if (d >= from && d <= to) s = { cost: s.cost + p.cost, value: s.value + p.value, conversions: s.conversions + p.conversions }
      return s
    }
    return figures?.ads ? { cur: sum(figures.ads.from, figures.ads.to), prev: sum(figures.ads.prev_from, figures.ads.prev_to), byDay } : { cur: ZERO, prev: ZERO, byDay }
  }, [figures])

  // Graficul: perioada (cel puțin 14 zile), pe zile până la trei luni, apoi pe săptămâni
  const buckets = ads ? bucketsOf(ads.window_from, ads.to, CHART_DAYS) : []
  const weekly = buckets[0]?.unit === 'week'
  const sumOf = (days: string[], key: keyof Sum) => days.reduce((s, d) => s + (byDay.get(d)?.[key] ?? 0), 0)
  // Până la primele afișări ale reclamelor (și prima citire de după ele) nu e nimic de arătat
  const noData = !ads || (figures?.daily ?? []).every(p => p.cost === 0 && p.value === 0)
  const delta = (a: number | null, b: number | null) => (noData || a === null || b === null || b === 0 ? null : (a - b) / Math.abs(b))
  const roas = (p: Sum) => (p.cost > 0 ? p.value / p.cost : null)
  const line = (key: keyof Sum) => (noData ? undefined : buckets.map(b => ({ label: text.bucket(b, today), value: sumOf(b.days, key) })))
  // O zi fără cheltuială n-are ROAS (nu e un ROAS de zero)
  const roasLine = noData ? undefined : buckets.flatMap(b => {
    const cost = sumOf(b.days, 'cost')
    return cost > 0 ? [{ label: text.bucket(b, today), value: sumOf(b.days, 'value') / cost }] : []
  })
  // O perioadă scurtă se vede printre zilele dinaintea ei
  const focus = ads && ads.window_from < ads.from ? text.day(ads.from, today) : undefined
  // Perioada aleasă trece de ultima zi citită din Google Ads: cifrele merg până la ea
  const footnote = ads && figures && ads.to < figures.period.to ? t('campaigns.kpi_period_until', { period: periodLabel, to: text.day(ads.to, today) }) : periodLabel

  // De ce graficul e gol: perioada nu e citită încă, campaniile nu rulau atunci, primele cifre vin sau n-au cheltuit
  const launches = views.flatMap(v => v.google.map(c => c.launched_at?.slice(0, 10))).filter((d): d is string => !!d).sort()
  const firstLaunch = launches[0] ?? null
  const emptyText = !ads ? { title: t('campaigns.period_unread_title'), body: t('campaigns.period_unread') }
    : firstLaunch && firstLaunch > ads.to ? { title: t('campaigns.period_before_launch_title'), body: t('campaigns.period_before_launch') }
    : firstLaunch && today && daysBetween(firstLaunch, today) <= 2 ? { title: t('campaigns.trend_empty_title'), body: t('campaigns.trend_empty') }
    : { title: t('campaigns.period_empty_title'), body: t('campaigns.period_empty') }

  if (!figures && !failed) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-[136px] rounded-xl" />)}</div>
        <Skeleton className="h-[320px] rounded-xl" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {failed && (
        <Callout tone="warning" action={<Button size="sm" onClick={onRetry}>{t('catalog.retry')}</Button>}>
          {t(figures ? 'overview.period_load_error' : 'campaigns.figures_load_error')}
        </Callout>
      )}

      {/* Cifrele-cheie */}
      <FadeIn>
        <div aria-busy={busy} style={dimmed(busy)}>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label={t('campaigns.kpi_value')} value={cur.value} format={n => f.money.format(n)} delta={delta(cur.value, prev.value)}
              series={line('value')} help={t('campaigns.kpi_value_help')} footnote={footnote} />
            <KpiCard label={t('campaigns.kpi_roas')} value={roas(cur)} format={n => f.num.format(n)} delta={delta(roas(cur), roas(prev))}
              series={roasLine} help={t('campaigns.kpi_roas_help')} footnote={footnote} />
            <KpiCard label={t('campaigns.kpi_spend')} value={cur.cost} format={n => f.money.format(n)} delta={delta(cur.cost, prev.cost)} good="up"
              series={line('cost')} color={CHART.neutral} help={t('campaigns.kpi_spend_help')} footnote={footnote} />
            <KpiCard label={t('campaigns.kpi_conversions')} value={cur.conversions} format={n => f.num.format(Math.round(n * 10) / 10)} delta={delta(cur.conversions, prev.conversions)}
              series={line('conversions')} help={t('campaigns.kpi_conversions_help')} footnote={footnote} />
          </div>
          {figures?.store_counted && <p className="mt-2 text-[12px] leading-relaxed text-neutral-500">{t('common.store_counted_note')}</p>}
        </div>
      </FadeIn>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Evoluția */}
        <FadeIn delay={0.05} className="lg:col-span-2">
          <Card className="flex h-full flex-col" style={dimmed(busy)}>
            <CardHeader title={t('campaigns.trend_title')}
              description={ads && buckets.length ? t(`campaigns.trend_hint${weekly ? '_weeks' : ''}${figures?.live_at ? '_live' : ''}`, {
                from: text.day(ads.window_from, today), to: text.day(ads.to, today), ago: figures?.live_at ? ago(figures.live_at) : '',
              }) : undefined}
              action={noData ? undefined : <Segmented id="trend-metric" size="sm" value={metric} onChange={setMetric}
                items={[{ value: 'value', label: t('campaigns.trend_value') }, { value: 'cost', label: t('campaigns.trend_cost') }]} />} />
            {noData ? (
              <EmptyState icon={<ChartLine />} title={emptyText.title} description={emptyText.body} className="py-16" />
            ) : (
              // Graficul umple cardul cât e de înalt (îl întinde cardul pilotului de alături)
              <div className="relative min-h-[240px] flex-1">
                <div className="absolute inset-x-3 bottom-4 top-4">
                  <TrendChart data={line(metric) ?? []} format={n => f.money.format(n)} axisFormat={n => f.compact.format(n)} height="100%"
                    color={metric === 'cost' ? CHART.neutral : CHART.brand} focus={focus} />
                </div>
              </div>
            )}
          </Card>
        </FadeIn>

        {/* Pilotul */}
        <FadeIn delay={0.1}>
          <Card className="flex h-full flex-col">
            <CardHeader icon={<Bot />} title={t('campaigns.pilot_title')}
              action={<Badge tone={mode === 'auto' ? 'brand' : 'neutral'} dot live={mode === 'auto'}>{t(`campaigns.mode_${mode}`)}</Badge>} />
            <div className="flex flex-1 flex-col px-5 pb-5 pt-4">
              <button onClick={() => onTab('pilot')}
                className="group flex items-center gap-3 rounded-xl bg-neutral-50 p-3 text-left ring-1 ring-neutral-200/70 transition-all hover:bg-white hover:shadow-card">
                <span className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${proposals.length ? 'bg-brand-600 text-white' : 'bg-white text-neutral-400 ring-1 ring-neutral-200'}`}>
                  {proposals.length ? <Sparkles className="size-4" /> : <Inbox className="size-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold text-neutral-900">
                    {proposals.length ? t('campaigns.overview_proposals', { count: proposals.length }) : t('campaigns.overview_proposals_zero')}
                  </span>
                  <span className="block text-[12px] text-neutral-500">{t(proposals.length ? 'campaigns.overview_proposals_hint' : 'campaigns.overview_proposals_none')}</span>
                </span>
                <ArrowRight className="size-4 text-neutral-300 transition-transform group-hover:translate-x-0.5 group-hover:text-neutral-500" />
              </button>
              <p className="mt-5 text-[12px] font-medium text-neutral-500">{t('campaigns.overview_recent')}</p>
              {journal.length === 0 ? (
                <p className="mt-2 text-[13px] text-neutral-400">{t('campaigns.journal_empty')}</p>
              ) : (
                <ul className="mt-2 space-y-3">
                  {journal.slice(0, 4).map(a => (
                    <li key={a.id} className="flex items-start gap-2.5">
                      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${a.status === 'applied' ? 'bg-emerald-500' : a.status === 'failed' ? 'bg-red-500' : 'bg-neutral-300'}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] text-neutral-800">{t(`campaigns.kind_action_${a.kind}`)}</span>
                        <span className="block text-[12px] text-neutral-400">{ago(a.created_at)} · {t(a.source === 'user' ? 'campaigns.by_you' : 'campaigns.by_pilot')}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {journal.length > 0 && (
                <button onClick={() => onTab('pilot')} className={cn(textActionStyles, 'mt-auto self-start pt-4 text-[13px]')}>
                  {t('campaigns.overview_see_journal')}<ArrowRight />
                </button>
              )}
            </div>
          </Card>
        </FadeIn>
      </div>

      {/* Campaniile */}
      <FadeIn delay={0.15}>
        <Card className="overflow-hidden">
          <CardHeader title={t('campaigns.board_title')} description={t('campaigns.overview_campaigns_hint')}
            action={<>
              <Button size="sm" variant="ghost" onClick={() => onTab('campaigns')}>{t('campaigns.overview_see_all')}<ArrowRight /></Button>
              <Button size="sm" onClick={onNew}>{t('campaigns.board_new')}</Button>
            </>} />
          <div className="mt-4" style={dimmed(busy)}>
            <CampaignTable views={views} plan={plan} f={f} onOpen={onOpen} compact />
          </div>
        </Card>
      </FadeIn>
    </div>
  )
}
