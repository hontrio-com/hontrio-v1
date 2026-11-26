'use client'

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { motion } from 'framer-motion'
import { AlertCircle, Banknote, Megaphone, Receipt, ShoppingBag, ShoppingCart, Store, Target, Wallet } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { translateStored } from '@/lib/i18n/stored'
import { Button } from '@/components/app/button'
import { Callout, EmptyState, Skeleton } from '@/components/app/feedback'
import { Surface } from '@/components/app/surface'
import { useTimeAgo } from '@/components/app/time'
import { useFormats } from '@/components/app/formats'
import { ConfettiBurst } from '@/components/app/fx/feedback'
import { StatCards, type Bar, type Stat } from '@/components/dashboard/stat-cards'
import { LaunchWizard } from '@/components/dashboard/launch-wizard'
import { CampaignSurface } from '@/components/dashboard/campaign-surface'
import { StoreSection, type SeriesDay } from '@/components/dashboard/store-section'
import { PeriodPicker, usePeriodText } from '@/components/dashboard/period-picker'
import { setupOf, type StepId } from '@/components/dashboard/setup'
import type { OverviewData } from '@/components/dashboard/types'
import { isRunning } from '@/components/campaigns/live-campaigns'
import type { CampaignsData } from '@/components/campaigns/types'
import type { Plan } from '@/lib/campaigns/plan'
import { DEFAULT_PERIOD, bucketsOf, periodQuery, type Bucket, type PeriodChoice } from '@/lib/dashboard/period'

// =============================================
// Dashboard-ul, în designul Bezeno: salutul (cu data, o pastilă de stare și
// perioada), patru cifre (primul card negru), suprafața mare cu ce ai de
// făcut (până la prima campanie, asistentul de lansare; după, ce aduc
// reclamele) și, sub ea, „Magazinul tău". Toate arată perioada aleasă sus
// (implicit ultimele 30 de zile), comparată cu tot atâtea zile dinainte.
// =============================================

const subscribe = () => () => {}
const EASE = [0.22, 1, 0.36, 1] as const

/** Schimbarea relativă (0,12 = +12%); fără perioadă de comparat, nimic. */
function change(cur: number, prev: number): number | null {
  return prev === 0 ? null : (cur - prev) / prev
}

/** Suma unei valori pe zilele unei bare. */
function sumDays(days: string[], get: (day: string) => number): number {
  return days.reduce((s, d) => s + get(d), 0)
}

/** Locul celor patru cifre cât se încarcă (primul card e negru). */
function CardsSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:gap-4">
      <div className="h-[236px] animate-pulse rounded-[1.6rem] bg-neutral-900" />
      {[0, 1, 2].map(i => <Skeleton key={i} className="h-[236px] rounded-[1.6rem]" />)}
    </div>
  )
}

export default function DashboardPage() {
  const { data: session } = useSession()
  const { t, intlLocale } = useT()
  const ago = useTimeAgo()
  const text = usePeriodText()
  const [choice, setChoice] = useState<PeriodChoice>({ key: DEFAULT_PERIOD })
  const query = periodQuery(choice)
  const [data, setData] = useState<OverviewData | null>(null)
  // Perioada cifrelor de pe ecran: cât timp nu e cea aleasă, cele noi se încarcă
  const [shown, setShown] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  // Planul campaniei: pașii până la lansare, campaniile, propunerile și jurnalul pilotului
  const [campaigns, setCampaigns] = useState<CampaignsData | null>(null)
  const [planLoading, setPlanLoading] = useState(true)
  const [picked, setPicked] = useState<StepId | null>(null)
  const [launched, setLaunched] = useState<{ text: string; key: number } | null>(null)
  // Salutul și data, în fusul omului (calculate în browser, ca la Bezeno)
  const hour = useSyncExternalStore(subscribe, () => new Date().getHours(), () => 12)
  const today = useSyncExternalStore(subscribe, () => new Date().toLocaleDateString(intlLocale, { weekday: 'long', day: 'numeric', month: 'long' }), () => '')

  // Starea se schimbă doar în callback-urile răspunsului, nu în efectele care pornesc încărcarea. O cerere
  // rămasă de la o perioadă aleasă înainte se oprește: cifrele de pe ecran sunt mereu ale ultimei alegeri
  const load = useCallback((q: string, signal?: AbortSignal) =>
    fetch(`/api/overview?${q}`, { signal })
      .then(r => { if (!r.ok) throw new Error(); return r.json() as Promise<OverviewData> })
      .then(body => {
        if (signal?.aborted) return
        setData(body)
        setShown(q)
        setFailed(false)
      })
      .catch(() => { if (!signal?.aborted) setFailed(true) })
      .finally(() => { if (!signal?.aborted) setLoading(false) }), [])

  const loadPlan = useCallback((): Promise<Plan | null> =>
    // Doar cifrele planului: lista ofertelor nu se arată aici (la un catalog mare ar fi zeci de MB)
    fetch('/api/campaigns/plan?offers=0')
      .then(r => { if (!r.ok) throw new Error(); return r.json() as Promise<CampaignsData> })
      .then(body => { setCampaigns(body); return body.plan })
      .catch(() => null)
      .finally(() => setPlanLoading(false)), [])

  useEffect(() => {
    const ctrl = new AbortController()
    load(query, ctrl.signal)
    return () => ctrl.abort()
  }, [query, load])
  useEffect(() => { loadPlan() }, [loadPlan])

  const f = useFormats(data?.store?.currency || 'RON')
  const busy = !!data && shown !== query && !failed
  // Tranziția globală din globals.css nu atinge opacitatea: o spunem aici
  const dim = { opacity: busy ? 0.55 : 1, transition: 'opacity 200ms ease' } // i18n-ignore: stil, nu text

  const plan = campaigns?.plan ?? null
  const piloting = (campaigns?.campaigns ?? []).some(isRunning)
  const setup = plan && !piloting ? setupOf(plan) : null
  const proposals = campaigns?.proposals ?? []
  const p = data?.period ?? null
  const periodLabel = p ? text.label(choice, p.today) : ''
  const reloadAll = async () => {
    const [next] = await Promise.all([loadPlan(), load(query)])
    return next
  }

  // ── Salutul ────────────────────────────────────────────────────────────────
  const first = (session?.user?.name || '').split(' ')[0]
  const part = t(hour >= 5 && hour < 12 ? 'dashboard.good_morning' : hour >= 12 && hour < 18 ? 'dashboard.good_afternoon' : 'dashboard.good_evening')
  const status = setup
    ? { text: setup.left <= 1 ? t('home.status_ready') : t('home.status_setup', { count: setup.left }), href: null as string | null }
    : piloting
      ? (proposals.length > 0 ? { text: t('home.proposals_waiting', { count: proposals.length }), href: '/campaigns?tab=pilot' } : { text: t('home.status_pilot'), href: null })
      : null
  const store = data?.store ?? null
  const greeting = (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }} className="mb-7 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <div className="text-sm text-neutral-400">
          <span className="inline-block first-letter:uppercase">{today}</span>
          {store && <span> · {store.store_name || store.store_url}{store.last_sync_at ? ` · ${t('home.synced', { time: ago(store.last_sync_at) })}` : ''}</span>}
        </div>
        <h1 className="mt-1 text-3xl font-bold tracking-[-0.04em] text-neutral-950 sm:text-4xl">{part}{first ? `, ${first}` : ''}.</h1>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {status && (() => {
          const pill = (
            <span className="flex h-9 items-center gap-2 rounded-full border border-line bg-white px-3 text-sm text-neutral-800">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-black/50 motion-reduce:animate-none" />
                <span className="relative inline-flex size-2 rounded-full bg-black" />
              </span>
              {status.text}
            </span>
          )
          return status.href ? <Link href={status.href} className="transition hover:opacity-80">{pill}</Link> : pill
        })()}
        {p && store?.supported && <PeriodPicker value={choice} onChange={setChoice} today={p.today} busy={busy} />}
      </div>
    </motion.div>
  )

  if (loading) {
    return (
      <div>
        <div className="mb-7 space-y-2.5"><Skeleton className="h-4 w-56" /><Skeleton className="h-10 w-96 max-w-full" /></div>
        <CardsSkeleton />
        <Skeleton className="mt-6 h-[420px] rounded-[1.75rem]" />
      </div>
    )
  }

  if (failed && !data) {
    return (
      <div>
        {greeting}
        <Surface>
          <EmptyState icon={<AlertCircle />} title={t('overview.load_error')} description={t('campaigns.load_error_hint')}
            action={<Button variant="primary" onClick={() => load(query)}>{t('catalog.retry')}</Button>} />
        </Surface>
      </div>
    )
  }

  if (!data?.store || !data.store.supported || !p) {
    return (
      <div>
        {greeting}
        <Surface dotted>
          <EmptyState icon={<Store />}
            title={data?.store ? t('catalog.unsupported_title') : t('overview.no_store_title')}
            description={data?.store ? t('catalog.unsupported_desc') : t('overview.no_store_desc')}
            action={!data?.store && <Button asChild variant="primary" size="lg"><Link href="/settings?tab=integrations">{t('catalog.connect_store')}</Link></Button>} />
        </Surface>
      </div>
    )
  }

  // ── Zilele perioadei, pe bare și în grafice ────────────────────────────────
  const daily = new Map((data.overview?.daily ?? []).map(d => [d.day, d]))
  const adsDay = new Map(data.ads_daily.map(d => [d.date, d]))
  const rev = (b: Bucket) => sumDays(b.days, d => Number(daily.get(d)?.revenue ?? 0))
  const ord = (b: Bucket) => sumDays(b.days, d => Number(daily.get(d)?.orders ?? 0))

  // Google nu vede toate vânzările (în UE, conversia pleacă doar cu acordul vizitatorului pentru cookie-uri).
  // Când magazinul are mai multe comenzi venite din Google Ads în perioadă, cifrele le iau pe ele, ca pilotul
  // (lib/ads/store-sales.ts), pe toate zilele perioadei, iar fraza de sub cifră spune de unde vin
  const ads = data.ads
  const adsPrev = data.ads_previous
  const cur = data.overview?.current
  const prev = data.overview?.previous
  const salesFromStore = (cur?.google_ads_revenue ?? 0) > (ads?.value ?? 0)
  const ordersFromStore = (cur?.google_ads_orders ?? 0) > (ads?.conversions ?? 0)
  const adSales = (b: Bucket) => sumDays(b.days, d => (salesFromStore ? Number(daily.get(d)?.google_ads_revenue ?? 0) : adsDay.get(d)?.value ?? 0))
  const adCost = (b: Bucket) => sumDays(b.days, d => adsDay.get(d)?.cost ?? 0)
  const adOrders = (b: Bucket) => sumDays(b.days, d => (ordersFromStore ? Number(daily.get(d)?.google_ads_orders ?? 0) : adsDay.get(d)?.conversions ?? 0))

  // Barele: pe zile până la o lună, apoi pe săptămâni, apoi pe luni; o perioadă scurtă se vede între zilele dinainte
  const bars = bucketsOf(p.window_from, p.to, 31, 18)
  const barsOf = (get: (b: Bucket) => number): Bar[] => bars.map(b => ({ value: get(b), label: text.bucket(b, p.today), before: b.to < p.from }))
  const lastBar = bars[bars.length - 1]
  const axis: [string, string] = [text.start(bars[0], p.today), lastBar.to === p.today ? t('home.axis_today') : text.start(lastBar, p.today)]
  // Graficele: pe zile până la trei luni, apoi pe săptămâni
  const chart = bucketsOf(p.window_from, p.to, 92)
  const storeSeries: SeriesDay[] = chart.map(b => ({ day: b.from, revenue: rev(b), orders: ord(b) }))
  const adsPoints = chart.map(b => ({ date: b.from, value: adSales(b), cost: adCost(b) }))

  // ── Cele patru cifre ───────────────────────────────────────────────────────
  const trend = (d: number | null) => (d === null ? undefined : { text: `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(Math.round(d * 100))}%`, up: d > 0.005 ? true : d < -0.005 ? false : null })
  let stats: Stat[]
  if (piloting) {
    const cost = ads?.cost ?? 0
    const storeOrders = cur?.google_ads_orders ?? 0
    const sales = Math.max(ads?.value ?? 0, cur?.google_ads_revenue ?? 0)
    const conversions = Math.max(ads?.conversions ?? 0, storeOrders)
    const prevCost = adsPrev?.cost ?? 0
    const prevSales = Math.max(adsPrev?.value ?? 0, prev?.google_ads_revenue ?? 0)
    const prevConversions = Math.max(adsPrev?.conversions ?? 0, prev?.google_ads_orders ?? 0)
    const fromStore = salesFromStore || ordersFromStore ? t('home.stat_store_unseen', { count: storeOrders }) : periodLabel
    stats = [
      { key: 'sales', icon: ShoppingBag, label: t('home.stat_sales'), value: sales, format: n => f.money.format(Math.round(n)), hint: fromStore,
        series: barsOf(adSales), axis, trend: trend(change(sales, prevSales)) },
      { key: 'spend', icon: Wallet, label: t('overview.ads_spend'), value: cost, format: n => f.money.format(Math.round(n)), hint: periodLabel,
        series: barsOf(adCost), axis, trend: trend(change(cost, prevCost)) },
      { key: 'roas', icon: Target, label: 'ROAS', value: cost > 0 ? Math.round((sales / cost) * 100) / 100 : 0, format: n => f.num.format(n), hint: periodLabel,
        series: barsOf(b => { const c = adCost(b); return c > 0 ? adSales(b) / c : 0 }), axis,
        trend: trend(cost > 0 && prevCost > 0 ? change(sales / cost, prevSales / prevCost) : null) },
      { key: 'conversions', icon: ShoppingCart, label: t('campaigns.kpi_conversions'), value: conversions, format: n => f.num.format(Math.round(n * 10) / 10), hint: fromStore,
        series: barsOf(adOrders), axis, trend: trend(change(conversions, prevConversions)) },
    ]
  } else {
    const aov = cur && cur.orders ? cur.revenue / cur.orders : 0
    const prevAov = prev && prev.orders ? prev.revenue / prev.orders : 0
    const share = cur && cur.revenue ? Math.round((cur.google_ads_revenue / cur.revenue) * 100) : 0
    stats = [
      { key: 'revenue', icon: Banknote, label: t('overview.kpi_revenue'), value: cur?.revenue ?? 0, format: n => f.money.format(Math.round(n)), hint: periodLabel,
        series: barsOf(rev), axis, trend: trend(change(cur?.revenue ?? 0, prev?.revenue ?? 0)) },
      { key: 'orders', icon: ShoppingCart, label: t('overview.kpi_orders'), value: cur?.orders ?? 0, format: n => f.int.format(Math.round(n)), hint: periodLabel,
        series: barsOf(ord), axis, trend: trend(change(cur?.orders ?? 0, prev?.orders ?? 0)) },
      { key: 'aov', icon: Receipt, label: t('home.chart_aov_short'), value: aov, format: n => f.money.format(Math.round(n)), hint: periodLabel,
        series: barsOf(b => { const n = ord(b); return n ? rev(b) / n : 0 }), axis, trend: trend(change(aov, prevAov)) },
      { key: 'google', icon: Megaphone, label: t('overview.kpi_google_ads'), value: cur?.google_ads_revenue ?? 0, format: n => f.money.format(Math.round(n)),
        hint: t('common.orders_count', { count: cur?.google_ads_orders ?? 0 }), trend: trend(change(cur?.google_ads_revenue ?? 0, prev?.google_ads_revenue ?? 0)),
        footer: (
          <div>
            <div className="mb-1.5 flex justify-between text-[11px] text-neutral-400"><span>{t('home.ads_share')}</span><span className="font-semibold text-neutral-900">{share}%</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-neutral-100">
              <motion.div className="h-full rounded-full bg-black" initial={{ width: 0 }} animate={{ width: `${share}%` }} transition={{ duration: 0.9, ease: EASE }} />
            </div>
          </div>
        ) },
    ]
  }

  return (
    <div>
      {greeting}

      {(data.store.connection_status === 'revoked' || data.store.connection_status === 'error') && (
        <Callout tone="warning" className="mb-6"
          action={data.store.connection_status === 'revoked' && <Button asChild size="sm"><Link href="/settings?tab=integrations">{t('catalog.reconnect')}</Link></Button>}>
          {data.store.connection_status === 'revoked' ? t('catalog.revoked', { platform: data.store.platform_name }) : t('catalog.store_error', { platform: data.store.platform_name })}
          {data.store.connection_status === 'error' && data.store.last_error && <span className="block opacity-80">{translateStored(t, data.store.last_error)}</span>}
        </Callout>
      )}

      {/* Cifrele perioadei alese nu s-au putut încărca: pe ecran au rămas cele de dinainte */}
      {failed && (
        <Callout tone="warning" className="mb-6" action={<Button size="sm" onClick={() => load(query)}>{t('catalog.retry')}</Button>}>
          {t('overview.period_load_error')}
        </Callout>
      )}

      {launched && (
        <>
          <ConfettiBurst key={launched.key} />
          <Callout tone="success" onClose={() => setLaunched(null)} className="mb-6">{launched.text}</Callout>
        </>
      )}

      {/* Ce cifre se arată depinde de plan (rulează reclame sau nu). Prezentarea vine de obicei mai repede decât
          planul, iar fără așteptare cardurile arătau întâi venitul de pe site, apoi pe cel din reclame. Cât se
          încarcă o perioadă nouă, cifrele vechi se estompează */}
      <div aria-busy={busy} style={dim}>
        {planLoading ? <CardsSkeleton /> : <StatCards stats={stats} />}
      </div>

      {/* Ce ai de făcut: lansarea sau ce aduc reclamele */}
      <div className="mt-6">
        {planLoading ? (
          <Skeleton className="h-[420px] rounded-[1.75rem]" />
        ) : setup && plan ? (
          <LaunchWizard plan={plan} audit={campaigns?.audit ?? null} f={f}
            store={{ name: data.store.store_name, offers: data.store.offers_count, orders: data.store.orders_count }}
            picked={picked} onPick={setPicked} onChanged={reloadAll}
            onLaunched={message => {
              setPicked(null)
              setLaunched({ text: message, key: Date.now() })
              window.scrollTo({ top: 0, behavior: 'smooth' })
              reloadAll()
            }} />
        ) : piloting ? (
          <div style={dim}><CampaignSurface plan={plan} points={adsPoints} f={f} /></div>
        ) : null}
      </div>

      {/* Magazinul tău (Bezeno · „Your projects") */}
      <section className="mt-12" style={dim}>
        <h2 className="text-xl font-semibold tracking-tight text-neutral-950">{t('home.store_title')}</h2>
        <p className="mt-0.5 text-sm text-neutral-500">{t('home.store_hint')}</p>
        <div className="mt-6">
          <StoreSection data={data} series={storeSeries} weekly={chart[0]?.unit === 'week'} f={f} plan={plan} periodLabel={periodLabel}
            proposals={piloting ? proposals : null} journal={campaigns?.journal ?? []} onChanged={reloadAll} />
        </div>
      </section>
    </div>
  )
}
