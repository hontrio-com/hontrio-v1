'use client'

import { useMemo } from 'react'
import { ArrowRight, Bot, ChartLine, Inbox, Sparkles } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { Card, CardHeader } from '@/components/app/surface'
import { Button, textActionStyles } from '@/components/app/button'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/app/badge'
import { FadeIn } from '@/components/app/motion'
import { Callout, EmptyState, Skeleton } from '@/components/app/feedback'
import { useTimeAgo } from '@/components/app/time'
import { usePeriodText } from '@/components/app/period-picker'
import { dimmed } from '@/components/app/use-period-data'
import { chartPoints, MetricTabs, type MetricTab } from '@/components/app/metric-tabs'
import { CampaignTable } from '@/components/campaigns/campaign-table'
import type { Formats } from '@/components/app/formats'
import type { CampaignView } from '@/components/campaigns/views'
import type { ActionItem } from '@/components/campaigns/types'
import type { CampaignFigures, FiguresDay } from '@/lib/campaigns/figures'
import type { Mode, Plan } from '@/lib/campaigns/plan'
import { bucketsOf, CHART_DAYS, daysBetween, type Bucket } from '@/lib/period'

// =============================================
// Prezentarea campaniilor: cifrele care contează (vânzările aduse, ROAS-ul,
// cheltuiala și conversiile), pe perioada aleasă sus, față de tot atâtea zile
// chiar dinainte, într-o bandă de taburi cu graficul cifrei alese
// (components/app/metric-tabs.tsx); apoi campaniile și ce așteaptă pilotul.
// =============================================

type Sum = { cost: number; value: number; conversions: number }
const ZERO: Sum = { cost: 0, value: 0, conversions: 0 }
const total = (rows: FiguresDay[], key: keyof Sum) => rows.reduce((s, r) => s + r[key], 0)
// O zi fără cheltuială n-are ROAS (nu e un ROAS de zero)
const roasOf = (rows: FiguresDay[]) => { const c = total(rows, 'cost'); return c > 0 ? total(rows, 'value') / c : null }

export function OverviewTab({ plan, views, figures, busy, failed, onRetry, mode, proposals, journal, f, onOpen, onTab, onNew }: {
  plan: Plan
  views: CampaignView[]
  /** Cifrele perioadei alese; null = încă se încarcă (sau n-au putut fi citite). */
  figures: CampaignFigures | null
  /** Pe ecran sunt încă cifrele altei perioade. */
  busy: boolean
  failed: boolean
  onRetry: () => void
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

  // Până la primele afișări ale reclamelor (și prima citire de după ele) nu e nimic de arătat
  const noData = !ads || (figures?.daily ?? []).every(p => p.cost === 0 && p.value === 0)
  const delta = (a: number | null, b: number | null) => (noData || a === null || b === null || b === 0 ? null : (a - b) / Math.abs(b))
  const roas = (p: Sum) => (p.cost > 0 ? p.value / p.cost : null)
  const label = (b: Bucket) => text.bucket(b, today)
  const points = (agg: (rows: FiguresDay[]) => number | null) => (ads ? chartPoints(ads, byDay, agg, label) : [])
  const money = (n: number) => f.money.format(n)
  const tabs: MetricTab[] = [
    { key: 'value', label: t('campaigns.kpi_value'), value: cur.value, format: money, axisFormat: n => f.compact.format(n), delta: delta(cur.value, prev.value),
      points: points(rows => total(rows, 'value')), note: t('campaigns.kpi_value_help') },
    { key: 'roas', label: t('campaigns.kpi_roas'), value: roas(cur), format: n => f.num.format(n), delta: delta(roas(cur), roas(prev)),
      points: points(roasOf), note: t('campaigns.kpi_roas_help') },
    { key: 'spend', label: t('campaigns.kpi_spend'), value: cur.cost, format: money, axisFormat: n => f.compact.format(n), delta: delta(cur.cost, prev.cost),
      points: points(rows => total(rows, 'cost')), note: t('campaigns.kpi_spend_help') },
    { key: 'conversions', label: t('campaigns.kpi_conversions'), value: cur.conversions, format: n => f.num.format(Math.round(n * 10) / 10), delta: delta(cur.conversions, prev.conversions),
      points: points(rows => total(rows, 'conversions')), note: t('campaigns.kpi_conversions_help') },
  ]
  const weekly = ads ? bucketsOf(ads.window_from, ads.to, CHART_DAYS)[0]?.unit === 'week' : false
  // O perioadă scurtă se vede printre zilele dinaintea ei
  const focus = ads && ads.window_from < ads.from ? text.day(ads.from, today) : undefined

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
        <Skeleton className="h-[380px] rounded-[1.25rem]" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3"><Skeleton className="h-[260px] rounded-xl lg:col-span-2" /><Skeleton className="h-[260px] rounded-xl" /></div>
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

      {/* Cifrele-cheie și graficul cifrei alese */}
      <FadeIn>
        <div aria-busy={busy} style={dimmed(busy)}>
          <MetricTabs tabs={tabs} focus={focus}
            caption={ads ? t(`campaigns.trend_hint${weekly ? '_weeks' : ''}${figures?.live_at ? '_live' : ''}`, {
              from: text.day(ads.window_from, today), to: text.day(ads.to, today), ago: figures?.live_at ? ago(figures.live_at) : '',
            }) : undefined}
            empty={noData ? <EmptyState icon={<ChartLine />} title={emptyText.title} description={emptyText.body} className="py-14" /> : undefined} />
          {figures?.store_counted && <p className="mt-2 text-[12px] leading-relaxed text-neutral-500">{t('common.store_counted_note')}</p>}
        </div>
      </FadeIn>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Campaniile */}
        <FadeIn delay={0.05} className="lg:col-span-2">
          <Card className="h-full overflow-hidden">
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
    </div>
  )
}
