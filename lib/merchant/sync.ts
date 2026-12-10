import { createAdminClient } from '@/lib/supabase/admin'
import { storedMessage } from '@/lib/i18n/stored'
import { logError } from '@/lib/logger'
import { storeSetup } from '@/lib/commerce/setup'
import { getAccessTokenForUser, GoogleAuthError } from '@/lib/google/oauth'
import {
  createSupplementalDataSource, deleteProductInput, insertProductInput, listDataSources, listProducts,
  MerchantApiError, priceOf, productInputName, searchReports, setDefaultRule,
  type DataSourceReference, type ReportRow,
} from '@/lib/merchant/api'
import {
  dominantFeed, foreignItems, freeLabelIndex, matchProducts, ownStatusHolds, replacesPlatformStatus, shoppingIssues, shoppingStatus,
  type OfferRef,
} from '@/lib/merchant/match'
import { PRICE_REPORT_LIMIT } from '@/lib/merchant/market'
import { readAllByKey } from '@/lib/ads/read-all'

// =============================================
// Sincronizarea cu Merchant Center-ul magazinului (cron zilnic și la cerere):
// 1. potrivește produsele de acolo cu ofertele și le citește starea și problemele;
// 2. pune eticheta Hontrio pe produsele scoase din campanii, în sursa suplimentară
//    „Hontrio" (doar la cataloagele prea mari pentru lista de ID-uri);
// 3. aduce rapoartele de piață (prețuri față de concurență, cele mai vândute).
// Hontrio nu mai trimite costuri: un cost trimis înainte se șterge la prima trecere.
// Vezi docs/campanii/SPECIFICATIE.md §4, §8.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export const SUPPLEMENTAL_NAME = 'Hontrio'
const PUSH_CONCURRENCY = 5
/** Cele mai multe produse străine ținute minte (Shopping standard duce 20.000 de noduri în arbore). */
const FOREIGN_MAX = 20_000

type StoreRow = {
  id: string; user_id: string; platform: string; store_url: string | null; currency: string | null
  country: string | null; language: string | null; platform_data: unknown
  merchant_center_id: string | null; merchant_feed_label: string | null; merchant_content_language: string | null
  merchant_data_source: string | null; merchant_label_index: number | null; merchant_synced_at: string | null
}

const STORE_COLUMNS = 'id, user_id, platform, store_url, currency, country, language, platform_data, merchant_center_id, merchant_feed_label, merchant_content_language, merchant_data_source, merchant_label_index, merchant_synced_at'

type EdinioMerchant = { google_merchant?: { cont_id?: string | null; eticheta_feed?: string | null; tara?: string | null; limba?: string | null } | null }

/**
 * Contul Merchant Center al magazinului: ales/salvat, cel din Edinio, sau cel
 * legat de contul Google Ads (din audit).
 */
export function merchantIdForStore(store: { merchant_center_id: string | null; platform: string; platform_data: unknown }, auditMerchantId: string | null): string | null {
  if (store.merchant_center_id) return store.merchant_center_id
  if (store.platform === 'edinio') {
    const id = (store.platform_data as EdinioMerchant | null)?.google_merchant?.cont_id
    if (id) return String(id)
  }
  return auditMerchantId
}

/** Eticheta feedului pe care rulează campania: din Edinio sau aflată din produse. */
export function feedLabelForStore(store: { merchant_feed_label: string | null; platform: string; platform_data: unknown }): string | null {
  if (store.platform === 'edinio') {
    const label = (store.platform_data as EdinioMerchant | null)?.google_merchant?.eticheta_feed
    if (label) return label
  }
  return store.merchant_feed_label
}

export type MerchantSyncResult =
  | {
    ok: true; merchant_id: string; products: number; matched: number; pushed: number; removed: number; insights: string[]; changed: number
    /** Lista de produse s-a citit întreagă. Altfel (timpul s-a terminat) s-au scris doar ofertele găsite, iar restul rămâne pe trecerea următoare. */
    complete: boolean
  }
  | { ok: false; reason: 'no_store' | 'no_merchant' | 'google_not_connected' | 'denied' | 'failed' }

type OfferRow = OfferRef & {
  /** Costul trimis cândva în Merchant Center (înainte să renunțăm la costuri): se șterge. */
  merchant_cogs_pushed: number | null
  merchant_label_pushed: string | null
}

/** Tot catalogul, pe chei (fiecare pagină după ultima ofertă citită): cu OFFSET, paginile de la coada unui catalog mare treceau întâi prin toate cele de dinainte. */
async function readOffers(supabase: Supabase, storeId: string): Promise<OfferRow[]> {
  const rows = await readAllByKey<Record<string, unknown>>(o => String(o.offer_id), (after, size) => {
    const q = supabase.from('commerce_offers')
      .select('offer_id, external_product_id, sku, gtin, url, merchant_cogs_pushed, merchant_label_pushed')
      .eq('store_id', storeId)
    return (after === null ? q : q.gt('offer_id', after)).order('offer_id').limit(size)
  }).catch((err: unknown) => { throw new Error(`commerce_offers: ${err instanceof Error ? err.message : String(err)}`) })
  return rows.map(o => ({
    ...o,
    merchant_cogs_pushed: o.merchant_cogs_pushed === null ? null : Number(o.merchant_cogs_pushed),
  }) as OfferRow)
}

/** Câte cereri deodată, ca să nu lovim limitele Merchant API. */
async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>, deadline?: number) {
  let i = 0
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      if (deadline && Date.now() > deadline) return
      const item = items[i++]
      await fn(item)
    }
  })
  await Promise.all(workers)
}

/**
 * Sursa suplimentară „Hontrio": o găsește sau o creează și o leagă de sursele
 * principale ale produselor, ULTIMA în regula implicită. Ce e deja în feedul
 * omului câștigă; noi completăm doar ce lipsește (eticheta noastră).
 */
async function ensureSupplemental(token: string, merchantId: string, known: string | null, primaries: Set<string>): Promise<string> {
  const sources = await listDataSources(token, merchantId)
  let ours = sources.find(s => s.name === known && s.supplementalProductDataSource)
    ?? sources.find(s => s.displayName === SUPPLEMENTAL_NAME && s.supplementalProductDataSource)
  if (!ours) ours = await createSupplementalDataSource(token, merchantId, SUPPLEMENTAL_NAME)

  for (const primary of sources.filter(s => s.primaryProductDataSource && primaries.has(s.name))) {
    const current: DataSourceReference[] = primary.primaryProductDataSource?.defaultRule?.takeFromDataSources ?? []
    if (current.some(r => r.supplementalDataSourceName === ours!.name)) continue
    // Fără `self`, Google ar ignora datele din sursa principală: îl punem primul dacă lipsește
    const base = current.length ? current : [{ self: true }]
    await setDefaultRule(token, primary.name, [...base, { supplementalDataSourceName: ours.name }])
  }
  return ours.name
}

// ─── Rapoartele de piață ────────────────────────────────────────────────────

export type PriceCompetitivenessRow = { offer_id: string; title: string; price: number | null; benchmark: number | null; currency: string | null }
export type PriceInsightRow = { offer_id: string; title: string; price: number | null; suggested: number | null; conversions_change: number | null; clicks_change: number | null; effectiveness: string | null }
export type BestSellerRow = { title: string; brand: string | null; category: string | null; rank: number | null; previous_rank: number | null; demand: string | null; report_date: string | null }

const view = (r: ReportRow, key: string) => (r[key] ?? {}) as Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? null : String(v))
const num = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const dateOf = (v: unknown) => {
  const d = v as { year?: number; month?: number; day?: number } | undefined
  return d?.year ? `${d.year}-${String(d.month ?? 1).padStart(2, '0')}-${String(d.day ?? 1).padStart(2, '0')}` : null
}
const safeCode = (s: string) => s.replace(/[^A-Za-z]/g, '').toUpperCase()

async function fetchInsights(token: string, merchantId: string, country: string) {
  const c = safeCode(country)
  const out: { kind: 'price_competitiveness' | 'price_insights' | 'best_sellers'; rows: unknown[] }[] = []

  // Rapoartele cer un cont eligibil: unul refuzat lipsește, fără să oprească sincronizarea
  try {
    // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
    const rows = await searchReports(token, merchantId, `
      SELECT id, offer_id, title, price, benchmark_price, report_country_code
      FROM price_competitiveness_product_view
      WHERE report_country_code = '${c}'
      LIMIT ${PRICE_REPORT_LIMIT}`)
    out.push({
      kind: 'price_competitiveness',
      rows: rows.map(r => view(r, 'priceCompetitivenessProductView')).map((v): PriceCompetitivenessRow => {
        const price = v.price as { amountMicros?: string; currencyCode?: string } | undefined
        return { offer_id: String(v.offerId ?? ''), title: str(v.title) ?? '', price: priceOf(price), benchmark: priceOf(v.benchmarkPrice as never), currency: price?.currencyCode ?? null }
      }).filter(r => r.offer_id && r.benchmark !== null),
    })
  } catch (err) { if (!(err instanceof MerchantApiError)) throw err }

  try {
    // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
    const rows = await searchReports(token, merchantId, `
      SELECT id, offer_id, title, price, suggested_price, predicted_clicks_change_fraction,
             predicted_conversions_change_fraction, effectiveness
      FROM price_insights_product_view
      LIMIT 2000`)
    out.push({
      kind: 'price_insights',
      rows: rows.map(r => view(r, 'priceInsightsProductView')).map((v): PriceInsightRow => ({
        offer_id: String(v.offerId ?? ''), title: str(v.title) ?? '',
        price: priceOf(v.price as never), suggested: priceOf(v.suggestedPrice as never),
        conversions_change: num(v.predictedConversionsChangeFraction), clicks_change: num(v.predictedClicksChangeFraction),
        effectiveness: str(v.effectiveness),
      })).filter(r => r.offer_id && r.suggested !== null),
    })
  } catch (err) { if (!(err instanceof MerchantApiError)) throw err }

  try {
    const select = `SELECT report_date, report_granularity, report_country_code, report_category_id, title, brand,
             category_l1, category_l2, category_l3, rank, previous_rank, relative_demand, inventory_status, brand_inventory_status
      FROM best_sellers_product_cluster_view`
    let rows: ReportRow[]
    try {
      // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
      rows = await searchReports(token, merchantId, `${select}
        WHERE report_country_code = '${c}' AND report_granularity = 'WEEKLY'
          AND inventory_status = 'NOT_IN_INVENTORY' AND brand_inventory_status = 'IN_STOCK'
        ORDER BY rank LIMIT 100`)
    } catch (err) {
      if (!(err instanceof MerchantApiError) || err.httpStatus !== 400) throw err
      // Dacă filtrele pe stoc nu sunt primite, le aplicăm noi
      // i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
      rows = (await searchReports(token, merchantId, `${select}
        WHERE report_country_code = '${c}' AND report_granularity = 'WEEKLY'
        ORDER BY rank LIMIT 1000`))
        .filter(r => { const v = view(r, 'bestSellersProductClusterView'); return v.inventoryStatus === 'NOT_IN_INVENTORY' && v.brandInventoryStatus === 'IN_STOCK' })
        .slice(0, 100)
    }
    out.push({
      kind: 'best_sellers',
      rows: rows.map(r => view(r, 'bestSellersProductClusterView')).map((v): BestSellerRow => ({
        title: str(v.title) ?? '', brand: str(v.brand),
        category: str(v.categoryL3) ?? str(v.categoryL2) ?? str(v.categoryL1),
        rank: num(v.rank), previous_rank: num(v.previousRank), demand: str(v.relativeDemand), report_date: dateOf(v.reportDate),
      })).filter(r => r.title),
    })
  } catch (err) { if (!(err instanceof MerchantApiError)) throw err }

  return out
}

// ─── Sincronizarea ──────────────────────────────────────────────────────────

/**
 * Etichetele Hontrio de pus în Merchant Center: ofertă → etichetă; null = niciuna (se scot cele puse);
 * 'keep' = cum sunt (cine sincronizează nu știe ce campanii rulează). Le hotărăște `merchantLabels`
 * (lib/ads/listing.ts), după arborii campaniilor care rulează: un arbore care filtrează după etichetă
 * n-o pierde la o reîmprospătare oarecare.
 */
export type MerchantLabels = Map<string, string> | null | 'keep'

/** Eticheta pe care trebuie s-o poarte o ofertă în sursa suplimentară Hontrio. */
export function wantedLabel(labels: MerchantLabels, labelIndex: number | null, offerId: string, pushed: string | null): string | null {
  if (labels === 'keep') return pushed
  return labels && labelIndex !== null ? labels.get(offerId) ?? null : null
}

/** Câte oferte se scriu într-o interogare (ca la scrierea ofertelor, lib/commerce/write.ts). */
export const MERCHANT_WRITE_CHUNK = 500

/** Un lot atât de mic nu se mai împarte: dacă nici el nu încape în timp, eroarea urcă. */
export const MIN_WRITE_PART = 25

/** Baza a oprit interogarea pentru că a depășit timpul îngăduit (8 secunde prin API). */
export function isStatementTimeout(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && (error.code === '57014' || /statement timeout/i.test(error.message ?? ''))
}

/**
 * Scrie rândurile în loturi și adună câte spune baza că a schimbat. Un lot oprit de limita de timp a unei
 * interogări se împarte în două și se reîncearcă: scrierea unui lot este atomică, deci nu rămâne nimic pe
 * jumătate, iar jumătățile încap în timp.
 * ⚠ Prima citire de după o schimbare de regulă rescrie aproape toate ofertele (starea citită de Hontrio la
 * magazinele Edinio, migrations/055). La un magazin cu 44.000 de oferte, un lot de 1.000 a depășit cele
 * 8 secunde, iar trecerea s-a oprit după 35.000 de oferte (6 decembrie 2026).
 */
export async function writeInParts<T>(
  rows: T[], size: number,
  write: (part: T[]) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>,
  what: string,
): Promise<number> {
  const queue: T[][] = []
  for (let i = 0; i < rows.length; i += size) queue.push(rows.slice(i, i + size))
  let changed = 0
  while (queue.length) {
    const part = queue.shift()!
    const { data, error } = await write(part)
    if (!error) {
      changed += Number(data) || 0
      continue
    }
    if (!isStatementTimeout(error) || part.length <= MIN_WRITE_PART) throw new Error(`${what}: ${error.message}`)
    const half = Math.ceil(part.length / 2)
    queue.unshift(part.slice(0, half), part.slice(half))
  }
  return changed
}

/** Pauza dintre două citiri ale aceluiași cont pornite de om (cardul Merchant Center, „Sincronizează acum”). */
export const MERCHANT_MIN_GAP_MS = 60_000

/** Cu mai puțin timp rămas, citirea de după sincronizarea magazinului nu mai pornește: ar ieși o listă tăiată. */
export const MERCHANT_MIN_TIME_MS = 60_000

/**
 * De ce nu se citește Merchant Center după „Sincronizează acum” (null = se citește).
 * Starea produselor la Google vine din Merchant Center, nu din magazin, iar omul care apasă sincronizarea le
 * așteaptă pe amândouă. Fără cont Google legat nu este nimic de citit, iar o încercare ar scrie pe magazin o
 * eroare despre un cont pe care omul nu l-a legat niciodată.
 */
export function afterSyncSkip(i: { googleActive: boolean; syncedAt: string | null; nowMs: number; deadlineMs: number }): 'no_google' | 'no_time' | 'recent' | null {
  if (!i.googleActive) return 'no_google'
  if (i.deadlineMs - i.nowMs < MERCHANT_MIN_TIME_MS) return 'no_time'
  if (i.syncedAt && i.nowMs - Date.parse(i.syncedAt) < MERCHANT_MIN_GAP_MS) return 'recent'
  return null
}

export async function syncMerchant(storeId: string, opts: { auditMerchantId?: string | null; labels: MerchantLabels; deadline?: number }): Promise<MerchantSyncResult> {
  const supabase = createAdminClient()
  const { data: store } = await supabase.from('stores').select(STORE_COLUMNS).eq('id', storeId).maybeSingle<StoreRow>()
  if (!store) return { ok: false, reason: 'no_store' }

  let auditMerchantId = opts.auditMerchantId ?? null
  if (auditMerchantId === null && !store.merchant_center_id) {
    const { data: audit } = await supabase.from('google_audits').select('result').eq('store_id', storeId).maybeSingle()
    auditMerchantId = (audit?.result as { merchant_id?: string | null } | null)?.merchant_id ?? null
  }
  const merchantId = merchantIdForStore(store, auditMerchantId)
  if (!merchantId) return { ok: false, reason: 'no_merchant' }

  const fail = async (reason: 'denied' | 'failed' | 'google_not_connected', message: string) => {
    await supabase.from('stores').update({ merchant_error: message }).eq('id', storeId)
    return { ok: false as const, reason }
  }

  let token: string
  try {
    token = await getAccessTokenForUser(store.user_id)
  } catch (err) {
    if (!(err instanceof GoogleAuthError)) throw err
    if (err.code === 'invalid_grant') return fail('google_not_connected', storedMessage('sync.merchant_google_missing'))
    // Google n-a dat tokenul de această dată, dar conexiunea e în regulă: o eroare trecătoare, cu urmă, fără
    // „contul Google nu este conectat” scris pe magazin
    logError('merchant-sync', 'Tokenul Google nu a putut fi obținut', { storeId, code: err.code, error: err.message })
    return { ok: false, reason: 'failed' }
  }

  try {
    // ⚠ Toate produsele: o listă tăiată (înainte, la 20.000) lăsa restul ofertelor fără ID-ul din
    // Merchant Center, fără probleme și (în afară de Edinio) fără stare, deci afară din campanii
    const { products, complete } = await listProducts(token, merchantId, { deadline: opts.deadline })
    const offers = await readOffers(supabase, storeId)
    const setup = storeSetup(store as never)
    const country = (setup?.feed.country || store.country || '').toUpperCase() || null
    const matches = matchProducts(store.platform, offers, products, feedLabelForStore(store))

    // 1. ID-ul din Merchant Center, problemele și starea.
    //    Edinio își spune singur starea produselor, dar pe toate destinațiile la un loc: un produs aprobat la
    //    reclame și încă în verificare la listările gratuite ajunge la noi „respins”. De aceea, unde Hontrio a citit
    //    produsul și are un verdict (status_own), rămâne starea citită aici, iar sincronizarea magazinului nu o mai
    //    schimbă decât când Edinio exclude produsul. Fără verdict, rămâne cuvântul platformei (migrations/055).
    const tellsStatus = store.platform === 'edinio'
    // O listă tăiată de timp își pune verdictul doar cât mai ține cel de la ultima citire întreagă. Altfel
    // sincronizarea magazinului l-ar înlocui cu al platformei la fiecare trecere, iar starea s-ar tot schimba
    const claims = complete || ownStatusHolds(store.merchant_synced_at, Date.now())
    // Fără lista întreagă, o ofertă negăsită poate fi doar necitită: se scriu numai cele găsite
    const rows = offers.filter(o => complete || matches.has(o.offer_id)).map(o => {
      const p = matches.get(o.offer_id)
      const issues = p ? shoppingIssues(p, country) : null
      const status = p ? shoppingStatus(p, country) : null
      return {
        offer_id: o.offer_id,
        merchant_offer_id: p ? p.offerId : null,
        merchant_issues: issues,
        google_status: status,
        ...(tellsStatus ? { status_own: claims && replacesPlatformStatus(status, issues ?? []) } : {}),
      }
    })
    // Baza scrie doar ofertele la care s-a schimbat ceva și spune câte (migrations/055)
    const changed = await writeInParts(rows, MERCHANT_WRITE_CHUNK,
      part => supabase.rpc('commerce_set_merchant_data', { p_store_id: storeId, p_rows: part, p_set_status: !tellsStatus }),
      'commerce_set_merchant_data')

    const matched = [...matches.values()]
    const feed = dominantFeed(matched)
    // Indicele etichetei se alege o singură dată și rămâne: doar din lista întreagă (pe una tăiată, o etichetă
    // folosită de om în produsele necitite ar părea liberă)
    const labelIndex = store.merchant_label_index ?? (complete ? freeLabelIndex(products) : null)

    // 2. Etichetele, în sursa suplimentară (un cost trimis cândva se scoate odată cu ele)
    let pushed = 0
    let removed = 0
    let dataSource = store.merchant_data_source
    const wanted = (o: OfferRow) => ({
      cogs: null as number | null,
      label: wantedLabel(opts.labels, labelIndex, o.offer_id, o.merchant_label_pushed),
    })
    // Fără indice (lista tăiată la prima sincronizare) nu se trimite și nu se șterge nicio etichetă
    const sendList = labelIndex === null && !complete ? [] : offers.filter(o => {
      if (!matches.has(o.offer_id)) return false
      const w = wanted(o)
      return w.cogs !== o.merchant_cogs_pushed || w.label !== o.merchant_label_pushed
    })

    if (sendList.length) {
      const primaries = new Set(matched.map(p => p.dataSource).filter((x): x is string => !!x))
      dataSource = await ensureSupplemental(token, merchantId, store.merchant_data_source, primaries)
      const done: { offer_id: string; cogs: number | null; label: string | null }[] = []
      await pool(sendList, PUSH_CONCURRENCY, async o => {
        const p = matches.get(o.offer_id)!
        const w = wanted(o)
        const cogs = w.cogs
        try {
          if (cogs === null && w.label === null) {
            await deleteProductInput(token, productInputName(merchantId, p.contentLanguage, p.feedLabel, p.offerId), dataSource!)
            removed++
          } else {
            const attrs: Record<string, unknown> = {}
            if (w.label !== null && labelIndex !== null) attrs[`customLabel${labelIndex}`] = w.label
            await insertProductInput(token, merchantId, dataSource!, { offerId: p.offerId, contentLanguage: p.contentLanguage, feedLabel: p.feedLabel, productAttributes: attrs })
            pushed++
          }
          done.push({ offer_id: o.offer_id, cogs, label: w.label })
        } catch (err) {
          // Un produs refuzat nu oprește restul; se reîncearcă la următoarea trecere
          if (err instanceof MerchantApiError && err.httpStatus === 404 && cogs === null && w.label === null) {
            done.push({ offer_id: o.offer_id, cogs: null, label: null })
            return
          }
          if (!(err instanceof MerchantApiError)) throw err
          logError('merchant-sync', 'Produs netrimis în sursa suplimentară', { storeId, offerId: p.offerId, error: err.message })
        }
      }, opts.deadline)
      for (let i = 0; i < done.length; i += 1000) {
        const { error } = await supabase.rpc('commerce_mark_merchant_pushed', { p_store_id: storeId, p_rows: done.slice(i, i + 1000) })
        if (error) throw new Error(`commerce_mark_merchant_pushed: ${error.message}`)
      }
    }

    // Lista de produse s-a oprit la timp: s-au scris doar ofertele găsite. Produsele străine, eticheta feedului și
    // ora sincronizării s-ar socoti pe o parte din cont (lista străinelor s-ar goli, iar produsele lor ar reintra
    // în campanie), deci rămân cum erau, iar trecerea următoare citește lista întreagă
    if (!complete) {
      if (dataSource !== store.merchant_data_source) await supabase.from('stores').update({ merchant_data_source: dataSource }).eq('id', storeId)
      return { ok: true, merchant_id: merchantId, products: products.length, matched: matches.size, pushed, removed, insights: [], changed, complete: false }
    }

    // 3. Rapoartele de piață. Un raport de prețuri gol nu îl înlocuiește pe ultimul plin: regula prețului din plan
    //    l-ar citi ca „fără reper” și ar pune la loc într-o zi tot ce scosese prețul (îl uită singură după
    //    MARKET_MAX_AGE_DAYS zile, dacă rămâne gol)
    const insights = (country ? await fetchInsights(token, merchantId, country) : [])
      .filter(i => i.kind !== 'price_competitiveness' || i.rows.length > 0)
    const now = new Date().toISOString()
    if (insights.length) {
      await supabase.from('merchant_insights').upsert(insights.map(i => ({ store_id: storeId, kind: i.kind, rows: i.rows, fetched_at: now })), { onConflict: 'store_id,kind' })
    }

    // 4. Produsele din cont care nu sunt ale magazinului: planul le scoate din campania principală.
    //    Se scrie și lista goală, ca una veche să nu mai rămână.
    const foreign = foreignItems(products, new Set(matched.map(p => p.offerId)), feed.feedLabel ?? store.merchant_feed_label, country)
    const { error: eForeign } = await supabase.from('merchant_insights')
      .upsert({ store_id: storeId, kind: 'foreign_items', rows: foreign.slice(0, FOREIGN_MAX), fetched_at: now }, { onConflict: 'store_id,kind' })
    if (eForeign) logError('merchant-sync', 'Produsele străine din Merchant Center nu s-au salvat', { storeId, error: eForeign.message })

    await supabase.from('stores').update({
      merchant_center_id: merchantId,
      merchant_feed_label: feed.feedLabel ?? store.merchant_feed_label,
      merchant_content_language: feed.contentLanguage ?? store.merchant_content_language,
      merchant_data_source: dataSource,
      merchant_label_index: labelIndex,
      merchant_synced_at: now,
      merchant_error: null,
    }).eq('id', storeId)

    return { ok: true, merchant_id: merchantId, products: products.length, matched: matches.size, pushed, removed, insights: insights.map(i => i.kind), changed, complete: true }
  } catch (err) {
    if (err instanceof MerchantApiError) {
      const denied = err.httpStatus === 401 || err.httpStatus === 403
      logError('merchant-sync', 'Merchant API a refuzat sincronizarea', { storeId, status: err.httpStatus, reason: err.reason, error: err.message })
      return fail(denied ? 'denied' : 'failed', storedMessage(denied ? 'sync.merchant_denied' : 'sync.merchant_failed', { merchant: merchantId, detail: err.message.slice(0, 300) }))
    }
    throw err
  }
}
