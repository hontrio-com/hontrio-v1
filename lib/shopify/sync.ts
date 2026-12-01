import { createAdminClient } from '@/lib/supabase/admin'
import { decrypt } from '@/lib/security/encryption'
import { logError, logWarn } from '@/lib/logger'
import { storedMessage } from '@/lib/i18n/stored'
import type { Ctx } from '@/lib/commerce/rows'
import type { CommerceSyncResult, SyncMode } from '@/lib/commerce/sync-types'
import { dropUnseen, ordersDue, pendingLines, resetSeen, storeCounts, writeOffers, writeOrders } from '@/lib/commerce/write'
import { ShopifyApi, ShopifyError, shopifyDate } from './api'
import { lineRows, offerRow, orderRow, storeFields, type ShopifyStoreInfo } from './mapping'
import type { ShopifyOrder, ShopifyVariant } from './types'

// =============================================
// Shopify — sincronizarea catalogului și a comenzilor în modelul comun
//
// Completă (la conectare, o dată pe zi, la „Sincronizează acum"): toate
// variantele și (o dată pe săptămână, la conectare și la „Sincronizează acum")
// comenzile din ultimele 400 de zile (fără `read_all_orders`, Shopify dă doar
// ultimele 60). Paginile merg pe cursor, în ordinea id-ului, deci nu se
// decalează: ce n-a fost văzut în toată trecerea nu mai există. Un magazin mare
// continuă la rularea următoare (`stores.sync_cursor`). Se scrie doar ce s-a
// schimbat (lib/commerce/write).
//
// Incrementală (cronul, la 15 minute): produsele modificate de la trecerea
// anterioară, minus 5 minute, plus cele vândute între timp (stocul lor scade
// fără ca produsul să pară modificat), și comenzile modificate.
// =============================================

export type { SyncMode } from '@/lib/commerce/sync-types'

/** `orders`: trecerea recitește și comenzile (lipsă, la o trecere începută înainte de 01.12.2026 = da). */
type Cursor = { pass_start: string; phase: 'products' | 'orders' | 'cleanup'; after: string | null; orders?: boolean }

const OVERLAP_MS = 5 * 60_000
// O sincronizare „agățată" (funcția a fost oprită de Vercel) se consideră moartă după atât
const LEASE_MS = 10 * 60_000
const ORDER_WINDOW_DAYS = 400
// Cât din istoric arată Shopify fără `read_all_orders` (60 de zile), cu o zi de siguranță
const VISIBLE_DAYS = 59
// Produse într-o căutare de variante („product_id:1 OR product_id:2 ...")
const PRODUCTS_PER_QUERY = 25

class DeadlineReached extends Error {}

type Supabase = ReturnType<typeof createAdminClient>
type Totals = { offers: number; orders: number; changes: number }
/** Câmpurile la care Shopify poate refuza accesul; se încearcă din nou la fiecare trecere completă. */
type Access = { country: boolean; orders: boolean }

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function check(error: { message: string } | null) {
  if (error) throw new Error(error.message)
}

/** Ofertele unor variante; cele nelistate nu se scriu (curățenia le scoate). */
async function saveVariants(supabase: Supabase, ctx: Ctx, variants: ShopifyVariant[], track: boolean, t: Totals) {
  const syncedAt = new Date().toISOString()
  const rows = variants.map(v => offerRow(ctx, v, syncedAt)).filter(r => r !== null)
  const w = await writeOffers(supabase, ctx.storeId, rows, { track })
  t.offers += rows.length
  t.changes += w.written + w.deleted
}

/** Toate variantele unor produse, apoi ce nu mai e ofertă la ele (variantă ștearsă, produs arhivat). */
async function refreshProducts(api: ShopifyApi, supabase: Supabase, ctx: Ctx, productIds: string[], deadline: number, t: Totals) {
  for (const ids of chunks(productIds, PRODUCTS_PER_QUERY)) {
    if (Date.now() > deadline) throw new DeadlineReached()
    const variants: ShopifyVariant[] = []
    const query = ids.map(id => `product_id:${id}`).join(' OR ')
    for (let after: string | null = null; ;) {
      const page = await api.variants({ after, query })
      variants.push(...page.items)
      if (!page.hasNext) break
      after = page.endCursor
    }
    const syncedAt = new Date().toISOString()
    const rows = variants.map(v => offerRow(ctx, v, syncedAt)).filter(r => r !== null)
    const w = await writeOffers(supabase, ctx.storeId, rows, { unitColumn: 'external_product_id', units: ids })
    t.offers += rows.length
    t.changes += w.written + w.deleted
  }
}

/** Comenzile unei pagini, cu liniile lor. Întoarce produsele vândute. */
async function saveOrders(supabase: Supabase, ctx: Ctx, list: ShopifyOrder[], track: boolean, t: Totals): Promise<string[]> {
  if (!list.length) return []
  const syncedAt = new Date().toISOString()
  const kept = list.map(o => ({ o, row: orderRow(ctx, o, syncedAt) }))
  // O comandă de test nu e vânzare
  const dropped = kept.filter(k => !k.row).map(k => k.o.legacyResourceId)
  const valid = kept.filter(k => k.row)
  const w = await writeOrders(supabase, ctx.storeId, valid.map(({ o, row }) => ({
    row: row!, lines: pendingLines(lineRows(row!.external_id, ctx.storeId, o, syncedAt)),
  })), dropped, { track })
  t.orders += valid.length
  t.changes += w.written + w.lines + w.deleted
  return [...new Set(valid.flatMap(({ o }) => (o.lineItems?.nodes ?? []).map(l => l.product?.legacyResourceId).filter((id): id is string => !!id)))]
}

async function readStoreInfo(api: ShopifyApi): Promise<ShopifyStoreInfo> {
  const [{ shop, scopes }, locale] = await Promise.all([api.shop(), api.primaryLocale()])
  return { shop, scopes, locale }
}

export async function syncShopifyStore(
  storeId: string, requestedMode: SyncMode, opts: { deadline?: number; manual?: boolean } = {},
): Promise<CommerceSyncResult> {
  const supabase = createAdminClient()
  const deadline = opts.deadline ?? Date.now() + 270_000

  const { data: store } = await supabase.from('stores')
    .select('id, user_id, platform, store_url, api_key, currency, country, connection_status, products_watermark, orders_watermark, sync_cursor, platform_data, orders_full_sync_at, products_count, orders_count')
    .eq('id', storeId)
    .maybeSingle()
  if (!store || store.platform !== 'shopify' || !store.api_key) return { ok: false, reason: 'not_found' }
  if (store.connection_status === 'revoked') return { ok: false, reason: 'revoked' }

  // Lease: o singură sincronizare pe magazin (cron + buton pornite deodată)
  const startedAt = new Date()
  const staleBefore = new Date(startedAt.getTime() - LEASE_MS).toISOString()
  const { data: claimed } = await supabase.from('stores')
    .update({ sync_status: 'syncing', sync_started_at: startedAt.toISOString() })
    .eq('id', storeId)
    .or(`sync_status.is.null,sync_status.neq.syncing,sync_started_at.lt."${staleBefore}"`)
    .select('id')
  if (!claimed?.length) return { ok: false, reason: 'locked' }

  let cursor = store.sync_cursor as Cursor | null
  // O trecere completă începută se termină înainte de orice altceva
  const mode: SyncMode = cursor || requestedMode === 'full' || !store.products_watermark || !store.orders_watermark ? 'full' : 'incremental'
  const saveCursor = async (c: Cursor | null) => {
    cursor = c
    const { error } = await supabase.from('stores').update({ sync_cursor: c }).eq('id', storeId)
    check(error)
  }

  const t: Totals = { offers: 0, orders: 0, changes: 0 }
  const totals = async () => {
    if (!t.changes) return { offersTotal: Number(store.products_count) || 0, ordersTotal: Number(store.orders_count) || 0 }
    const c = await storeCounts(supabase, storeId)
    await supabase.from('stores').update({ products_count: c.offersTotal, orders_count: c.ordersTotal }).eq('id', storeId)
    return c
  }
  let pd = (store.platform_data ?? {}) as Record<string, unknown>
  const access: Access = { country: pd.order_country_access !== false, orders: pd.orders_access !== false }
  // Ce a aflat rularea despre drepturi rămâne pe magazin, ca rulările următoare să nu reîncerce degeaba
  const accessData = () => ({ ...pd, order_country_access: access.country, orders_access: access.orders })
  try {
    const token = store.api_key.includes(':') ? decrypt(store.api_key) : store.api_key
    const api = new ShopifyApi(store.store_url, token)
    let currency = store.currency || 'RON'

    if (mode === 'full' && !cursor) {
      // Trecere nouă: întâi magazinul (moneda, TVA-ul, drepturile aplicației)
      const { platform_data, ...fields } = storeFields(await readStoreInfo(api))
      currency = fields.currency || currency
      pd = platform_data
      Object.assign(access, { country: true, orders: true })
      // Ce nu știe magazinul (limba fără `read_locales`) nu șterge ce aveam
      const known = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null))
      const { error } = await supabase.from('stores').update({ ...known, currency, platform_data }).eq('id', storeId)
      check(error)
      await resetSeen(supabase, storeId)
      await saveCursor({ pass_start: startedAt.toISOString(), phase: 'products', after: null, orders: ordersDue(store, opts.manual) })
    }
    const ctx: Ctx = { storeId, userId: store.user_id, currency }

    /** Comenzile unui filtru, pagină cu pagină. Fără acces la comenzi, se trece mai departe. */
    const eachOrders = async (query: string, from: string | null, track: boolean, onPage: (productIds: string[], next: string | null) => Promise<void>) => {
      if (!access.orders) return
      for (let after = from; ;) {
        if (Date.now() > deadline) throw new DeadlineReached()
        let page
        try {
          page = await api.orders({ after, query, withCountry: access.country })
        } catch (err) {
          if (err instanceof ShopifyError && err.code === 'access_denied') {
            // Comenzile cer aprobarea Shopify pentru datele clienților: catalogul merge și fără ele
            access.orders = false
            logWarn('shopify/sync', 'Shopify nu dă acces la comenzi', { storeId, error: err.message })
            return
          }
          throw err
        }
        if (page.countryDenied) access.country = false
        const productIds = await saveOrders(supabase, ctx, page.items, track, t)
        await onPage(productIds, page.hasNext ? page.endCursor : null)
        if (!page.hasNext) return
        after = page.endCursor
      }
    }

    if (mode === 'full') {
      const c = cursor!
      const withOrders = c.orders !== false
      const windowStart = new Date(Date.parse(c.pass_start) - ORDER_WINDOW_DAYS * 86_400_000).toISOString()

      if (c.phase === 'products') {
        for (let after = c.after; ;) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const page = await api.variants({ after })
          await saveVariants(supabase, ctx, page.items, true, t)
          if (!page.hasNext) break
          after = page.endCursor
          await saveCursor({ ...c, after })
        }
        await saveCursor({ ...c, phase: withOrders ? 'orders' : 'cleanup', after: null })
      }

      if (cursor!.phase === 'orders') {
        await eachOrders(`created_at:>=${shopifyDate(windowStart)}`, cursor!.after, true, async (_, next) => {
          if (next) await saveCursor({ ...cursor!, after: next })
        })
        await saveCursor({ ...cursor!, phase: 'cleanup', after: null })
      }

      // Curățenia: ce n-a fost văzut în toată trecerea nu mai e în magazin.
      // ⚠ O trecere care n-a văzut nimic nu șterge nimic (verificat în bază): un răspuns ciudat
      // ne-ar face să pierdem toate ofertele, cu alegerile omului cu tot
      if (Date.now() > deadline) throw new DeadlineReached()
      const passStart = cursor!.pass_start
      t.changes += await dropUnseen(supabase, storeId, 'offer')
      // Comenzile doar cât le arată Shopify aplicației: istoricul mai vechi rămâne
      if (withOrders && access.orders) {
        const visibleStart = pd.all_orders === true ? windowStart
          : new Date(Math.max(Date.parse(windowStart), Date.parse(passStart) - VISIBLE_DAYS * 86_400_000)).toISOString()
        t.changes += await dropUnseen(supabase, storeId, 'order', visibleStart)
      }
      await resetSeen(supabase, storeId)
    } else {
      const since = (w: string) => shopifyDate(new Date(Date.parse(w) - OVERLAP_MS).toISOString())
      const changed = new Set<string>()
      for (let after: string | null = null; ;) {
        if (Date.now() > deadline) throw new DeadlineReached()
        const page = await api.productIds({ after, query: `updated_at:>${since(store.products_watermark!)}` })
        page.items.forEach(p => changed.add(p.legacyResourceId))
        if (!page.hasNext) break
        after = page.endCursor
      }
      // Produsele vândute: stocul lor s-a schimbat
      await eachOrders(`updated_at:>${since(store.orders_watermark!)}`, null, false, async productIds => {
        productIds.forEach(id => changed.add(id))
      })
      await refreshProducts(api, supabase, ctx, [...changed], deadline, t)
    }

    const { offersTotal, ordersTotal } = await totals()
    const finishedAt = new Date().toISOString()
    const full = mode === 'full'
    const ordersRead = !full || cursor!.orders !== false
    const watermark = full ? cursor!.pass_start : startedAt.toISOString()
    const { error } = await supabase.from('stores').update({
      sync_status: 'active',
      connection_status: 'active',
      last_error: null,
      last_sync_at: finishedAt,
      products_watermark: watermark,
      // O trecere completă fără comenzi lasă comenzile de unde le-a lăsat ultima lor citire
      ...(ordersRead ? { orders_watermark: watermark } : {}),
      sync_cursor: null,
      platform_data: accessData(),
      ...(full ? { last_full_sync_at: finishedAt } : {}),
      ...(full && ordersRead ? { orders_full_sync_at: finishedAt } : {}),
    }).eq('id', storeId)
    check(error)
    return { ok: true, mode, complete: true, offers: t.offers, orders: t.orders, offersTotal, ordersTotal, changes: t.changes }
  } catch (err) {
    if (err instanceof DeadlineReached) {
      // Poziția e deja salvată: rularea următoare continuă de acolo
      await supabase.from('stores').update({ sync_status: 'active', last_error: null, platform_data: accessData() }).eq('id', storeId)
      const { offersTotal, ordersTotal } = await totals()
      return { ok: true, mode, complete: false, offers: t.offers, orders: t.orders, offersTotal, ordersTotal, changes: t.changes }
    }
    if (err instanceof ShopifyError && err.code === 'unauthorized') {
      await supabase.from('stores').update({
        sync_status: 'active', connection_status: 'revoked', last_error: storedMessage('sync.shopify_access_revoked'),
      }).eq('id', storeId)
      logWarn('shopify/sync', 'Acces Shopify refuzat', { storeId })
      return { ok: false, reason: 'revoked' }
    }
    // Watermark-urile NU avansează: trecerea următoare reia de unde știm sigur
    const message = (err as Error).message
    await supabase.from('stores').update({
      sync_status: 'error',
      // Omul vede mesajul tradus al erorii Shopify; o eroare de-a noastră (ex. a bazei) rămâne în jurnal
      last_error: err instanceof ShopifyError ? err.stored : storedMessage('sync.failed_internal'),
      // Magazinul nu răspunde sau e închis: îl arătăm ca problemă, dar continuăm să încercăm
      ...(err instanceof ShopifyError && ['network', 'unavailable', 'not_found'].includes(err.code) ? { connection_status: 'error' } : {}),
    }).eq('id', storeId)
    logError('shopify/sync', 'Sincronizare Shopify eșuată', { storeId, mode, error: message })
    return { ok: false, reason: 'failed', message }
  }
}
