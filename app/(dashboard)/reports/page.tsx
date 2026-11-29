'use client'

import { type ReactNode } from 'react'
import Link from 'next/link'
import { AlertCircle, ArrowRight, ImageIcon, Info, Store } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { translateStored } from '@/lib/i18n/stored'
import { PageHeader } from '@/components/app/page-header'
import { Card, CardHeader } from '@/components/app/surface'
import { Badge, type Tone } from '@/components/app/badge'
import { Button } from '@/components/app/button'
import { KpiCard } from '@/components/app/kpi'
import { ChartLegend, DualTrend, StackedBars } from '@/components/app/charts'
import { Table, Td, Th, Tr } from '@/components/app/table'
import { Callout, EmptyState, Skeleton } from '@/components/app/feedback'
import { FadeIn } from '@/components/app/motion'
import { useFormats } from '@/components/app/formats'
import { useTimeAgo } from '@/components/app/time'
import { PeriodPicker, usePeriodText } from '@/components/app/period-picker'
import { dimmed, usePeriodData } from '@/components/app/use-period-data'
import { campaignKindKey } from '@/components/campaigns/live-campaigns'
import { bucketsOf, CHART_DAYS, type Bucket, type Period } from '@/lib/period'

// =============================================
// Rapoarte — ce aduc reclamele Google Ads pe perioada aleasă sus (ca la
// Prezentarea generală): cheltuiala, valoarea conversiilor, ROAS-ul și costul
// pe conversie, față de tot atâtea zile chiar dinainte, pe zi, campanie,
// produs și termen de căutare; plus vânzările de pe site pe sursă și cele
// aduse de campaniile Hontrio.
// =============================================

type Kpi = { cost: number; clicks: number; impressions: number; conversions: number; value: number; roas: number | null }
type Data = {
  store: { platform: string; supported: boolean; store_name?: string | null; currency?: string } | null
  /** Gomag nu dă sursa comenzii: vânzările din campaniile Hontrio vin din conversiile Google Ads. */
  sales_source?: 'store_orders' | 'google_ads'
  /** Vânzările și conversiile au luat comenzile din magazin acolo unde Google a numărat mai puține. */
  store_counted?: boolean
  period?: Period
  /** Perioada cifrelor Google: până la ultima zi citită; null = nicio zi a perioadei nu e citită încă. */
  ads_period?: Period | null
  live_at?: string | null
  /** `synced_at` = ultima citire a contului de către pilot; `sync_error` = de ce n-a mers ultima (cheie salvată). */
  google?: { connected: boolean; account: { id: string; name: string | null } | null; synced_at: string | null; sync_error?: string | null }
  ads?: {
    total: Kpi
    previous: Kpi
    hontrio: Kpi | null
    /** Fiecare zi a graficului: perioada, dar cel puțin 14 zile. */
    daily: { date: string; cost: number; value: number }[]
    campaigns: {
      id: string; name: string; channel: string; hontrio: boolean
      /** Felul campaniei Hontrio (pornire, PMax, grupă); null la ale omului. */
      kind: { type: 'shopping' | 'performance_max'; segment: string | null } | null
      cost: number; clicks: number; conversions: number; value: number; roas: number | null
    }[]
    products: { item_id: string; title: string; image_url: string | null; cost: number; clicks: number; conversions: number; value: number; roas: number | null; verdict: Verdict }[]
    search_terms: { term: string; cost: number; clicks: number; conversions: number; value: number }[]
    /** Ultima zi a căutărilor (ele sunt pe ultimele 30 de zile, oricare ar fi perioada). */
    terms_to: string | null
  } | null
  sales?: {
    /** Doar zilele cu comenzi, ale graficului. */
    daily: { day: string; revenue: number; google_ads: number; hontrio: number; orders: number }[]
    sources: { source: string; orders: number; revenue: number }[]
    total: { orders: number; revenue: number }
    hontrio: { orders: number; revenue: number }
  } | null
}

/** Ca pilotul: fără vânzări, sau vânzări sub costul reclamei (ROAS sub 1). */
type Verdict = 'below_cost' | 'sells' | 'no_sales' | 'none'
const VERDICT_TONE: Record<Verdict, Tone> = { below_cost: 'red', sells: 'green', no_sales: 'amber', none: 'neutral' }

/** Schimbarea față de perioada de dinainte; fără bază, nimic. */
const change = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : (now - before) / Math.abs(before))

export default function ReportsPage() {
  const { t } = useT()
  const text = usePeriodText()
  const ago = useTimeAgo()
  const report = usePeriodData<Data>('/api/reports')
  const data = report.data
  const busy = report.busy

  const f = useFormats(data?.store?.currency || 'RON')
  const p = data?.period ?? null
  const today = p?.today ?? ''
  const periodLabel = p ? text.label(report.choice, today) : ''

  const header = (
    <PageHeader title={t('reports.title')} description={t('reports.subtitle')}
      actions={p && data?.store?.supported ? <PeriodPicker value={report.choice} onChange={report.setChoice} today={today} busy={busy} /> : undefined} />
  )

  if (report.loading) {
    return (
      <div className="space-y-6">
        <div className="space-y-2"><Skeleton className="h-8 w-40" /><Skeleton className="h-4 w-[420px] max-w-full" /></div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-[136px] rounded-xl" />)}</div>
        <Skeleton className="h-[320px] rounded-xl" />
      </div>
    )
  }

  if (report.failed && !data) {
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<AlertCircle />} title={t('reports.load_error')} description={t('campaigns.load_error_hint')}
            action={<Button variant="primary" onClick={report.reload}>{t('catalog.retry')}</Button>} />
        </Card>
      </div>
    )
  }

  if (!data?.store || !data.store.supported || !p) {
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<Store />}
            title={data?.store ? t('catalog.unsupported_title') : t('reports.no_store_title')}
            description={data?.store ? t('catalog.unsupported_desc') : t('reports.no_store_desc')}
            action={!data?.store && <Button asChild variant="primary"><Link href="/settings?tab=integrations">{t('catalog.connect_store')}</Link></Button>} />
        </Card>
      </div>
    )
  }

  const ads = data.ads ?? null
  const adsPeriod = data.ads_period ?? null
  const sales = data.sales ?? null
  const noSource = data.sales_source === 'google_ads'
  // „Fără cheltuieli" doar după o citire reușită a contului; până atunci (sau cât timp nu reușește), cifrele vin
  const syncError = data.google?.sync_error ?? null
  const noAdsReason = !data.google?.connected ? 'reports.no_ads_google' : !data.google.account ? 'reports.no_ads_account'
    : !data.google.synced_at || syncError ? 'reports.no_ads_waiting'
    : !adsPeriod ? 'reports.no_ads_unread' : 'reports.no_ads_empty'

  // Graficele: perioada (cel puțin 14 zile), pe zile până la trei luni, apoi pe săptămâni
  const label = (b: Bucket) => text.bucket(b, today)
  const adsBuckets = adsPeriod ? bucketsOf(adsPeriod.window_from, adsPeriod.to, CHART_DAYS) : []
  const adsByDay = new Map((ads?.daily ?? []).map(d => [d.date, d]))
  const adsSum = (b: Bucket, key: 'cost' | 'value') => b.days.reduce((s, d) => s + (adsByDay.get(d)?.[key] ?? 0), 0)
  const adsPoints = adsBuckets.map(b => ({ label: label(b), cost: adsSum(b, 'cost'), value: adsSum(b, 'value') }))
  const spark = (pick: (d: { cost: number; value: number }) => number | null) =>
    adsPoints.length > 1 ? adsPoints.flatMap(d => { const v = pick(d); return v === null ? [] : [{ label: d.label, value: v }] }) : undefined
  const adsFocus = adsPeriod && adsPeriod.window_from < adsPeriod.from ? text.day(adsPeriod.from, today) : undefined
  const salesBuckets = bucketsOf(p.window_from, p.to, CHART_DAYS)
  const salesByDay = new Map((sales?.daily ?? []).map(d => [String(d.day), d]))
  const salesSum = (b: Bucket, key: 'revenue' | 'google_ads') => b.days.reduce((s, d) => s + Number(salesByDay.get(d)?.[key] ?? 0), 0)
  const salesFocus = p.window_from < p.from ? text.day(p.from, today) : undefined

  // Cifrele-cheie, față de tot atâtea zile chiar dinainte
  const cpa = (k: Kpi) => (k.conversions > 0 ? k.cost / k.conversions : null)
  const partial = adsPeriod && adsPeriod.to < p.to ? t('reports.ads_until', { to: text.day(adsPeriod.to, today) }) : null

  return (
    <div className="space-y-6">
      {header}

      {/* Google Ads: de ce n-a putut citi pilotul contul, la ultima trecere */}
      {syncError && data.google?.account && (
        <Callout tone="warning" title={t('reports.sync_error_title')}>{translateStored(t, syncError)}</Callout>
      )}
      {report.failed && (
        <Callout tone="warning" action={<Button size="sm" onClick={report.reload}>{t('catalog.retry')}</Button>}>{t('overview.period_load_error')}</Callout>
      )}

      <div className="space-y-6" aria-busy={busy} style={dimmed(busy)}>
        {!ads ? (
          <Callout tone="info"
            action={(noAdsReason === 'reports.no_ads_google' || noAdsReason === 'reports.no_ads_account') && (
              <Button asChild size="sm"><Link href="/settings?tab=integrations">{t('reports.go_settings')}<ArrowRight /></Link></Button>
            )}>
            {t(noAdsReason)}
          </Callout>
        ) : (
          <>
            <FadeIn>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                <KpiCard label={t('reports.kpi_spend')} value={ads.total.cost} format={n => f.money.format(n)} series={spark(d => d.cost)} color="#a3a3a3"
                  delta={change(ads.total.cost, ads.previous.cost)} good="up"
                  footnote={t('reports.kpi_clicks', { count: ads.total.clicks, value: f.int.format(ads.total.clicks) })} />
                <KpiCard label={t('reports.kpi_value')} value={ads.total.value} format={n => f.money.format(n)} series={spark(d => d.value)}
                  delta={change(ads.total.value, ads.previous.value)}
                  footnote={t('reports.kpi_conversions_count', { count: Math.round(ads.total.conversions), value: f.num.format(ads.total.conversions) })} />
                <KpiCard label={t('reports.kpi_roas')} value={ads.total.roas} format={n => f.num.format(n)} series={spark(d => (d.cost > 0 ? d.value / d.cost : null))}
                  delta={change(ads.total.roas, ads.previous.roas)}
                  footnote={t('reports.kpi_roas_sub')} />
                <KpiCard label={t('reports.kpi_cpa')} value={cpa(ads.total)} format={n => f.money.format(n)} color="#a3a3a3"
                  delta={change(cpa(ads.total), cpa(ads.previous))} good="down"
                  footnote={t('reports.kpi_cpa_sub')} />
              </div>
              {adsPeriod && (
                <p className="mt-2 text-[12px] leading-relaxed text-neutral-500">
                  {t('reports.compare_note', { period: periodLabel, count: adsPeriod.days })}{partial ? ` ${partial}` : ''}
                </p>
              )}
            </FadeIn>
            {ads.hontrio && (
              <p className="-mt-2 text-[13px] text-neutral-500">
                {t('reports.hontrio_line', { spend: f.money.format(ads.hontrio.cost), value: f.money.format(ads.hontrio.value), roas: ads.hontrio.roas === null ? '—' : f.num.format(ads.hontrio.roas) })}
              </p>
            )}
            {data.store_counted && <p className="-mt-2 text-[12px] leading-relaxed text-neutral-500">{t('common.store_counted_note')}</p>}

            {/* Pe zile: valoarea vânzărilor față de cheltuială */}
            {adsPeriod && (
              <FadeIn delay={0.04}>
                <Card>
                  <CardHeader title={t(adsBuckets[0]?.unit === 'week' ? 'reports.weekly_title' : 'reports.daily_title')}
                    description={`${t('reports.daily_range', { from: text.day(adsPeriod.window_from, today), to: text.day(adsPeriod.to, today) })}${data.live_at ? ` · ${t('campaigns.st_updated', { ago: ago(data.live_at) })}` : ''}`}
                    action={<ChartLegend items={[{ label: t('reports.kpi_value'), className: 'bg-neutral-900' }, { label: t('reports.kpi_spend'), className: 'bg-neutral-400' }]} />} />
                  <div className="px-3 pb-4 pt-4">
                    <DualTrend data={adsPoints.map(d => ({ label: d.label, a: d.value, b: d.cost }))} names={{ a: t('reports.kpi_value'), b: t('reports.kpi_spend') }}
                      format={n => f.money.format(n)} axisFormat={n => f.compact.format(n)} focus={adsFocus} />
                  </div>
                </Card>
              </FadeIn>
            )}

            {/* Campaniile */}
            <FadeIn delay={0.06}>
              <ReportTable title={t('reports.campaigns_title')} hint={periodLabel} empty={t('reports.empty')} count={ads.campaigns.length}
                head={<tr>
                  <Th>{t('reports.col_campaign')}</Th>
                  <Th align="right">{t('reports.kpi_spend')}</Th><Th align="right">{t('reports.kpi_value')}</Th>
                  <Th align="right">{t('reports.kpi_roas')}</Th><Th align="right">{t('reports.kpi_conversions')}</Th>
                </tr>}>
                {ads.campaigns.map(c => (
                  <Tr key={c.id}>
                    <Td className="max-w-[340px]">
                      <p className="truncate font-medium text-neutral-900">{c.name}</p>
                      <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-neutral-500">
                        {c.kind ? t(campaignKindKey(c.kind)) : t.has(`reports.channel_${c.channel.toLowerCase()}`) ? t(`reports.channel_${c.channel.toLowerCase()}`) : c.channel}
                        {c.hontrio && <Badge tone="brand" className="h-[18px] px-1 text-[10px]">{t('reports.by_hontrio')}</Badge>}
                      </p>
                    </Td>
                    <Td align="right">{f.money.format(c.cost)}</Td>
                    <Td align="right">{f.money.format(c.value)}</Td>
                    <Td align="right" className={c.roas !== null && c.roas < 1 ? 'font-semibold text-red-600' : 'font-medium text-neutral-900'}>{c.roas === null ? '—' : f.num.format(c.roas)}</Td>
                    <Td align="right">{f.num.format(c.conversions)}</Td>
                  </Tr>
                ))}
              </ReportTable>
            </FadeIn>

            {/* Produsele */}
            <FadeIn delay={0.08}>
              <ReportTable title={t('reports.products_title')} hint={t('reports.products_hint')} empty={t('reports.empty')} count={ads.products.length}
                head={<tr>
                  <Th>{t('catalog.col_product')}</Th>
                  <Th align="right">{t('reports.kpi_spend')}</Th><Th align="right">{t('reports.kpi_value')}</Th>
                  <Th align="right">{t('reports.kpi_roas')}</Th><Th>{t('reports.col_verdict')}</Th>
                </tr>}>
                {ads.products.map(x => (
                  <Tr key={x.item_id}>
                    <Td className="max-w-[340px]">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md bg-neutral-50 ring-1 ring-inset ring-neutral-200/70">
                          {x.image_url
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={x.image_url} alt="" loading="lazy" className="size-full object-cover" />
                            : <ImageIcon className="size-3.5 text-neutral-300" />}
                        </div>
                        <span className="line-clamp-2 text-neutral-900">{x.title}</span>
                      </div>
                    </Td>
                    <Td align="right">{f.money.format(x.cost)}</Td>
                    <Td align="right">{f.money.format(x.value)}</Td>
                    <Td align="right" className="font-medium text-neutral-900">{x.roas === null ? '—' : f.num.format(x.roas)}</Td>
                    <Td><Badge tone={VERDICT_TONE[x.verdict]} dot>{t(`reports.verdict_${x.verdict}`)}</Badge></Td>
                  </Tr>
                ))}
              </ReportTable>
            </FadeIn>

            {/* Termenii de căutare: ultimele 30 de zile, oricare ar fi perioada aleasă */}
            {ads.search_terms.length > 0 && (
              <FadeIn delay={0.1}>
                <ReportTable title={t('reports.terms_title')}
                  hint={ads.terms_to ? t('reports.terms_hint_until', { to: text.day(ads.terms_to, today) }) : t('reports.terms_hint')}
                  empty={t('reports.empty')} count={ads.search_terms.length}
                  head={<tr>
                    <Th>{t('reports.col_term')}</Th>
                    <Th align="right">{t('reports.kpi_spend')}</Th><Th align="right">{t('reports.kpi_clicks_short')}</Th>
                    <Th align="right">{t('reports.kpi_conversions')}</Th><Th align="right">{t('reports.kpi_value')}</Th>
                  </tr>}>
                  {ads.search_terms.map(s => (
                    <Tr key={s.term}>
                      <Td className="max-w-[340px] truncate font-medium text-neutral-900">{s.term}</Td>
                      <Td align="right">{f.money.format(s.cost)}</Td>
                      <Td align="right">{f.int.format(s.clicks)}</Td>
                      <Td align="right">{f.num.format(s.conversions)}</Td>
                      <Td align="right">{f.money.format(s.value)}</Td>
                    </Tr>
                  ))}
                </ReportTable>
              </FadeIn>
            )}
          </>
        )}

        {/* Vânzările de pe site */}
        {sales && (
          <FadeIn delay={0.12}>
            <Card>
              <CardHeader title={t('reports.sales_title')}
                description={<>
                  {t('reports.sales_hint', { revenue: f.money.format(Number(sales.total.revenue)), orders: t('common.orders_count', { count: Number(sales.total.orders) }) })}
                  {!noSource && Number(sales.hontrio.orders) > 0 && ` ${t('reports.sales_hontrio', { revenue: f.money.format(Number(sales.hontrio.revenue)), orders: t('common.orders_count', { count: Number(sales.hontrio.orders) }) })}`}
                </>}
                action={noSource
                  ? <ChartLegend items={[{ label: t('reports.sales_site'), className: 'bg-neutral-900' }]} />
                  : <ChartLegend items={[{ label: t('reports.source_google_ads'), className: 'bg-neutral-900' }, { label: t('reports.sales_other'), className: 'bg-neutral-300' }]} />} />
              {noSource && (
                <p className="mx-5 mt-3 rounded-lg bg-neutral-50 px-3.5 py-2.5 text-[13px] leading-relaxed text-neutral-600">
                  {ads?.hontrio
                    ? t('reports.sales_gomag_hontrio', { value: f.money.format(ads.hontrio.value), conversions: f.num.format(ads.hontrio.conversions) })
                    : t('reports.sales_gomag')}
                </p>
              )}
              {sales.daily.length === 0 ? (
                <p className="px-5 py-12 text-center text-[13px] text-neutral-400">{t('reports.sales_empty')}</p>
              ) : (
                <div className="px-3 pb-2 pt-4">
                  {/* Fără sursa comenzii (Gomag), vânzările nu se pot împărți pe surse */}
                  <StackedBars data={salesBuckets.map(b => {
                    const revenue = salesSum(b, 'revenue')
                    const fromAds = salesSum(b, 'google_ads')
                    return noSource ? { label: label(b), a: revenue, b: 0 } : { label: label(b), a: fromAds, b: Math.max(0, revenue - fromAds) }
                  })}
                    names={noSource ? { a: t('reports.sales_site'), b: t('reports.sales_other') } : { a: t('reports.source_google_ads'), b: t('reports.sales_other') }}
                    format={n => f.money.format(n)} axisFormat={n => f.compact.format(n)} focus={salesFocus} />
                </div>
              )}
              {!noSource && sales.sources.length > 0 && (
                <ul className="mx-5 mb-5 mt-2 divide-y divide-neutral-100 border-t border-neutral-100">
                  {sales.sources.map(s => (
                    <li key={s.source} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                      <span className="text-neutral-700">{t.has(`overview.source_${s.source}`) ? t(`overview.source_${s.source}`) : s.source}</span>
                      <span className="tabular-nums text-neutral-500">{t('common.orders_count', { count: Number(s.orders) })} · <span className="font-medium text-neutral-900">{f.money.format(Number(s.revenue))}</span></span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </FadeIn>
        )}
      </div>

      <p className="flex items-start gap-2 text-[12px] leading-relaxed text-neutral-400">
        <Info className="mt-0.5 size-3.5 shrink-0" />{t('reports.footer')}
      </p>
    </div>
  )
}

/** Un tabel al raportului, într-un card cu titlul lui. */
function ReportTable({ title, hint, head, count, empty, children }: { title: string; hint?: string; head: ReactNode; count: number; empty: string; children: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader title={title} description={hint} />
      {count === 0 ? (
        <p className="px-5 py-12 text-center text-[13px] text-neutral-400">{empty}</p>
      ) : (
        <div className="mt-4">
          <Table className="min-w-[720px]">
            <thead>{head}</thead>
            <tbody>{children}</tbody>
          </Table>
        </div>
      )}
    </Card>
  )
}
