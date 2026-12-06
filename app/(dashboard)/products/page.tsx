'use client'

import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertCircle, AlertTriangle, Loader2, Package, PackageX, RefreshCw, Search, ShoppingBag, Store } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { translateStored } from '@/lib/i18n/stored'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/app/page-header'
import { Card } from '@/components/app/surface'
import { Button } from '@/components/app/button'
import { Callout, EmptyState, Skeleton } from '@/components/app/feedback'
import { FadeIn, NumberTicker } from '@/components/app/motion'
import { useFormats } from '@/components/app/formats'
import { Pagination } from '@/components/app/pagination'
import { forgetPages, pageKey, prefetchPage, revealListTop, usePage, warmImages } from '@/components/app/paged'
import { PeriodPills, ProductCard, ProductCardSkeleton, SearchPill, SortPill, type CatalogOffer } from '@/components/products/parts'
import { withGoogleNote } from '@/lib/commerce/sync-note'

// =============================================
// Produse — ofertele magazinului pe carduri, cu poza în prim-plan, prețul,
// stocul, starea la Google și vânzările de pe site din perioada aleasă. Din
// ele se fac campaniile. Cifrele de sus sunt și filtre.
// Filtrele, ordinea, căutarea și pagina stau în adresă: o pagină
// reîncărcată, deschisă din istoric sau trimisă cuiva arată la fel. Pagina
// următoare se cere dinainte, iar cea peste care trece mouse-ul pornește
// înainte de clic (components/app/paged.ts).
// =============================================

type StoreInfo = {
  id: string; platform: string; platform_name: string; store_name: string | null; currency: string
  connection_status: string | null; sync_status: string | null; last_sync_at: string | null; last_error: string | null
  supported: boolean
  /** Edinio știe ce face Google cu ofertele; la WooCommerce aflăm după legarea contului Google */
  google_status_known: boolean
}
/** Ce trimite GET /api/catalog: o pagină din oferte, câte sunt cu filtrul ales și cifrele filtrelor rapide. */
type CatalogData = {
  store: StoreInfo | null; offers: CatalogOffer[]; total: number
  counts: { all: number; out: number; google_issue: number }; page: number; per_page: number; days: number
}

/** Pe 2, 3 și 4 coloane, 48 de carduri umplu fiecare rând. */
const PER_PAGE = 48
const PERIODS = [30, 90, 365] as const
const SORTS = ['sales', 'revenue', 'price', 'name'] as const
const QUICKS = ['all', 'out', 'google_issue'] as const
type Period = typeof PERIODS[number]
type Sort = typeof SORTS[number]
type Quick = typeof QUICKS[number]
/** Valorile implicite nu se scriu în adresă. */
const DEFAULTS: Record<string, string> = { days: '30', view: 'all', sort: 'sales', page: '1', search: '' }

const pick = <V extends string | number>(list: readonly V[], raw: string | null, fallback: V): V =>
  list.find(v => String(v) === raw) ?? fallback

const catalogKey = (days: Period, view: Quick, sort: Sort, q: string, page: number) =>
  pageKey(`/api/catalog?${new URLSearchParams({ days: String(days), quick: view, sort, page: String(page), per_page: String(PER_PAGE), ...(q ? { q } : {}) })}`)

/** Scrie filtrele în adresă, fără navigare și fără server (Next.js urmărește history.replaceState). */
function writeQuery(next: Record<string, string | number | null>, keepPage = false) {
  const sp = new URLSearchParams(window.location.search)
  for (const [k, v] of Object.entries(next)) {
    if (v === null || String(v) === DEFAULTS[k]) sp.delete(k)
    else sp.set(k, String(v))
  }
  if (!keepPage) sp.delete('page')
  const qs = sp.toString()
  window.history.replaceState(null, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname)
}

function ProductsView() {
  const { t } = useT()
  // Căutarea din antet trimite aici cu ?search=; recomandările cu ?view= (ex. google_issue)
  const params = useSearchParams()
  const days = pick(PERIODS, params.get('days'), 30)
  const view = pick(QUICKS, params.get('view'), 'all')
  const sort = pick(SORTS, params.get('sort'), 'sales')
  const urlSearch = params.get('search') ?? ''
  const q = urlSearch.trim()
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1))

  // Căutarea se scrie în adresă după o scurtă pauză în scris. O căutare nouă venită din afară (antetul) intră în câmp.
  const [input, setInput] = useState(urlSearch)
  const [written, setWritten] = useState(urlSearch)
  const [seenSearch, setSeenSearch] = useState(urlSearch)
  if (seenSearch !== urlSearch) {
    setSeenSearch(urlSearch)
    if (urlSearch !== written) { setInput(urlSearch); setWritten(urlSearch) }
  }
  useEffect(() => {
    const next = input.trim()
    if (next === written.trim()) return
    const id = setTimeout(() => { setWritten(next); writeQuery({ search: next || null }) }, 300)
    return () => clearTimeout(id)
  }, [input, written])

  const key = catalogKey(days, view, sort, q, page)
  const { data, loading, pending, failed, reload } = usePage<CatalogData>(key, d => {
    const pages = Math.ceil(d.total / PER_PAGE)
    return [page < pages ? catalogKey(days, view, sort, q, page + 1) : null, page > 1 ? catalogKey(days, view, sort, q, page - 1) : null]
  })
  const [syncing, setSyncing] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const topRef = useRef<HTMLDivElement>(null)

  const store = data?.store ?? null
  const offers = data?.offers ?? []
  const counts = data?.counts ?? { all: 0, out: 0, google_issue: 0 }
  const total = data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PER_PAGE))

  // O adresă cu o pagină care nu mai există (lista s-a scurtat): ultima pagină
  useEffect(() => {
    if (data && !pending && total > 0 && page > pages) writeQuery({ page: pages }, true)
  }, [data, pending, total, page, pages])

  // Prima sincronizare după conectare: pagina o urmărește până apar ofertele
  const firstSyncRunning = !!store?.supported && counts.all === 0
    && (store.sync_status === 'syncing' || (!store.last_sync_at && store.connection_status === 'active'))
  useEffect(() => {
    if (!firstSyncRunning) return
    const id = setInterval(reload, 5000)
    return () => clearInterval(id)
  }, [firstSyncRunning, reload])

  const f = useFormats(store?.currency || offers[0]?.currency || 'RON')

  /** Altă pagină: lista urcă la început dacă omul era mai jos (paginile sunt la capătul grilei). */
  function goToPage(p: number) {
    writeQuery({ page: p }, true)
    revealListTop(topRef.current)
  }
  /** Mouse-ul pe o pagină: datele ei pleacă, iar primele poze se descarcă. */
  function prefetch(p: number) {
    prefetchPage<CatalogData>(catalogKey(days, view, sort, q, p)).then(d => { if (d) warmImages(d.offers.map(o => o.image_url)) })
  }

  async function handleSync() {
    if (!store) return
    setSyncing(true); setNotice(null)
    try {
      const r = await fetch(`/api/stores/${store.id}/sync`, { method: 'POST' })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) setNotice({ ok: false, text: d.error || t('catalog.sync_error') })
      // Un magazin mare nu încape într-o rulare: restul vine la sincronizările următoare
      else setNotice({ ok: true, text: withGoogleNote(t, t(d.complete === false ? 'catalog.sync_partial' : 'edinio.sync_done', { offers: t('common.offers_count', { count: Number(d.synced ?? 0) }), orders: t('common.orders_count', { count: Number(d.orders ?? 0) }) }), d.google) })
      forgetPages('/api/catalog')
      reload()
    } catch {
      setNotice({ ok: false, text: t('catalog.sync_error') })
    } finally {
      setSyncing(false)
    }
  }

  const periodLabel = t(`catalog.period_short_${days}`)
  const description = store?.supported && counts.all > 0
    ? `${t('catalog.subtitle', { count: counts.all, store: store.store_name || '' })}${store.last_sync_at ? ` · ${t('catalog.synced_at', { time: f.dateTime.format(new Date(store.last_sync_at)) })}` : ''}`
    : t('catalog.subtitle_empty')
  const header = (
    <PageHeader title={t('catalog.title')} description={description}
      actions={store?.supported && (
        <>
          <PeriodPills value={days} onChange={d => writeQuery({ days: d })}
            options={PERIODS.map(p => ({ value: p, label: t(`catalog.period_short_${p}`) }))} />
          <Button variant="primary" onClick={handleSync} disabled={syncing || store.connection_status === 'revoked'}>
            <RefreshCw className={cn(syncing && 'animate-spin')} />{t('settings.sync_now')}
          </Button>
        </>
      )} />
  )

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="space-y-2"><Skeleton className="h-9 w-40" /><Skeleton className="h-4 w-80 max-w-full" /></div>
        <Skeleton className="h-[86px] rounded-[1.25rem]" />
        <Skeleton className="h-11 rounded-full" />
        <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => <ProductCardSkeleton key={i} />)}
        </div>
      </div>
    )
  }

  if (failed && !data) {
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<AlertCircle />} title={t('catalog.load_error')} description={t('campaigns.load_error_hint')}
            action={<Button variant="primary" onClick={reload}>{t('catalog.retry')}</Button>} />
        </Card>
      </div>
    )
  }

  if (!store || !store.supported) {
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<Store />}
            title={store ? t('catalog.unsupported_title') : t('catalog.no_store_title')}
            description={store ? t('catalog.unsupported_desc') : t('catalog.no_store_desc')}
            action={!store && <Button asChild variant="primary"><Link href="/settings?tab=integrations">{t('catalog.connect_store')}</Link></Button>} />
        </Card>
      </div>
    )
  }

  const filters: { key: Quick; label: string; value: number; icon: ReactNode; hint: string }[] = [
    { key: 'all', label: t('catalog.filter_all'), value: counts.all, icon: <ShoppingBag />, hint: t('catalog.filter_all_hint') },
    { key: 'out', label: t('catalog.stat_out'), value: counts.out, icon: <PackageX />, hint: t('catalog.filter_out_hint') },
    ...(store.google_status_known
      ? [{ key: 'google_issue' as const, label: t('catalog.stat_google_issue'), value: counts.google_issue, icon: <AlertTriangle />, hint: t('catalog.filter_google_hint') }]
      : []),
  ]
  const topUnits = Math.max(0, ...offers.map(o => o.sales.units))

  return (
    <div className="space-y-6">
      {header}

      {(store.connection_status === 'revoked' || store.connection_status === 'error') && (
        <Callout tone="warning"
          action={store.connection_status === 'revoked' && <Button asChild size="sm"><Link href="/settings?tab=integrations">{t('catalog.reconnect')}</Link></Button>}>
          {store.connection_status === 'revoked' ? t('catalog.revoked', { platform: store.platform_name }) : t('catalog.store_error', { platform: store.platform_name })}
          {store.connection_status === 'error' && store.last_error && <span className="block opacity-80">{translateStored(t, store.last_error)}</span>}
        </Callout>
      )}

      {notice && <Callout tone={notice.ok ? 'success' : 'warning'} onClose={() => setNotice(null)}>{notice.text}</Callout>}

      {counts.all === 0 ? (
        <Card>
          <EmptyState icon={firstSyncRunning ? <Loader2 className="animate-spin" /> : <Package />}
            title={firstSyncRunning ? t('catalog.first_sync_title') : t('catalog.empty_title')}
            description={firstSyncRunning ? t('catalog.first_sync_desc') : t('catalog.empty_desc')} />
        </Card>
      ) : (
        <>
          {/* Cifrele de sus sunt și filtre, într-o bandă ca taburile din Campanii și Rapoarte */}
          <FadeIn>
            <div ref={topRef} className={cn('grid scroll-mt-20 overflow-hidden rounded-[1.25rem] border border-line bg-white shadow-card lg:scroll-mt-6',
              filters.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
              {filters.map((x, i) => {
                const on = view === x.key
                return (
                  <button key={x.key} type="button" aria-pressed={on} onClick={() => writeQuery({ view: on && x.key !== 'all' ? 'all' : x.key })}
                    className={cn('relative flex items-center gap-4 px-5 py-4 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-black/10',
                      i > 0 && 'border-t border-neutral-100 sm:border-l sm:border-t-0', on ? 'bg-white' : 'bg-neutral-50/60 hover:bg-neutral-50')}>
                    <span className={cn('absolute inset-x-0 top-0 h-0.5 transition-colors', on ? 'bg-black' : 'bg-transparent')} />
                    <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl transition-colors [&_svg]:size-4',
                      on ? 'bg-neutral-950 text-white' : 'bg-white text-neutral-500 ring-1 ring-neutral-200')}>{x.icon}</span>
                    <span className="min-w-0">
                      <span className={cn('block text-[13px] font-medium', on ? 'text-neutral-950' : 'text-neutral-500')}>{x.label}</span>
                      <span className="mt-0.5 flex items-baseline gap-2">
                        <span className="text-[24px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-neutral-950">
                          <NumberTicker value={x.value} format={n => f.int.format(n)} />
                        </span>
                        <span className="truncate text-[12px] text-neutral-400">{x.hint}</span>
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </FadeIn>

          {/* Căutarea și ordinea rămân sus când derulezi */}
          <div className="sticky top-14 z-20 -mx-1 bg-canvas/80 px-1 py-2 backdrop-blur-xl lg:top-0">
            <div className="flex flex-col gap-2 sm:flex-row">
              <SearchPill value={input} onChange={setInput} placeholder={t('catalog.search_placeholder')} closeLabel={t('common.close')} className="flex-1" />
              <SortPill value={sort} onChange={s => writeQuery({ sort: s })} label={t('catalog.sort_label')}
                options={SORTS.map(s => ({ value: s, label: t(`catalog.sort_${s}`) }))} />
            </div>
          </div>

          {total === 0 ? (
            <div className="grid place-items-center rounded-[1.25rem] border border-dashed border-neutral-300 bg-white/60 px-6 py-20 text-center">
              <Search className="size-6 text-neutral-300" />
              <p className="mt-3 text-[14px] font-medium text-neutral-900">{t('catalog.no_results')}</p>
            </div>
          ) : (
            <div className={cn('grid grid-cols-2 gap-3 transition-opacity duration-200 sm:gap-4 md:grid-cols-3 xl:grid-cols-4', pending && 'opacity-60')}
              aria-busy={pending}>
              {offers.map((o, i) => (
                <ProductCard key={o.offer_id} o={o} f={f} t={t} topUnits={topUnits} period={periodLabel}
                  googleKnown={store.google_status_known} eager={i < 4} />
              ))}
            </div>
          )}

          <Pagination page={page} total={total} perPage={PER_PAGE} onChange={goToPage} onPrefetch={prefetch} className="pt-2" />
        </>
      )}
    </div>
  )
}

// useSearchParams cere o graniță Suspense la randarea statică
export default function ProductsPage() {
  return <Suspense fallback={null}><ProductsView /></Suspense>
}
