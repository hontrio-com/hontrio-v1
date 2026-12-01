import { createAdminClient } from '@/lib/supabase/admin'
import { decrypt } from '@/lib/security/encryption'
import { logError, logWarn } from '@/lib/logger'
import { storedMessage } from '@/lib/i18n/stored'
import type { Ctx } from '@/lib/commerce/rows'
import type { CommerceSyncResult, SyncMode } from '@/lib/commerce/sync-types'
import { dropUnits, ordersDue, pendingLines, resetSeen, sawOffers, storeCounts, unseen, writeOffers, writeOrders } from '@/lib/commerce/write'
import { PAGE_SIZE, WooApi, WooError } from './api'
import { isListed, isVariable, lineRows, offerRows, orderRow, storeFields, type WooStoreInfo } from './mapping'
import type { WooOrder, WooProduct, WooVariation } from './types'

// =============================================
// WooCommerce — sincronizarea catalogului și a comenzilor în modelul comun
//
// Completă (la conectare, o dată pe zi, la „Sincronizează acum"): produsele
// publicate și (o dată pe săptămână, la conectare și la „Sincronizează acum")
// comenzile din ultimele 400 de zile. Un magazin mare nu încape într-o rulare:
// trecerea își scrie poziția în `stores.sync_cursor`, iar rularea următoare
// continuă de acolo. La final, ce n-a fost văzut în trecere se cere din nou
// după id (nu se șterge direct: paginile se pot decala în timpul citirii, iar
// un produs sărit nu e un produs șters); ce nu mai vine nu mai e de vânzare.
// Se scrie doar ce s-a schimbat (lib/commerce/write).
//
// Incrementală (cronul): ce s-a schimbat de la începutul trecerii anterioare,
// minus 5 minute, plus produsele vândute între timp: stocul lor scade fără ca
// produsul să pară modificat.
// =============================================

export type { SyncMode } from '@/lib/commerce/sync-types'

/** `orders`: trecerea recitește și comenzile (lipsă, la o trecere începută înainte de 01.12.2026 = da). */
type Cursor = { pass_start: string; phase: 'products' | 'orders' | 'cleanup'; page: number; orders?: boolean }

const OVERLAP_MS = 5 * 60_000
// O sincronizare „agățată" (funcția a fost oprită de Vercel) se consideră moartă după atât
const LEASE_MS = 10 * 60_000
const ORDER_WINDOW_DAYS = 400
const VARIATION_CONCURRENCY = 4

class DeadlineReached extends Error {}

type Supabase = ReturnType<typeof createAdminClient>
type Totals = { offers: number; orders: number; changes: number }

function chunks<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

function check(error: { message: string } | null) {
  if (error) throw new Error(error.message)
}

/** WooCommerce filtrează după data modificării de la 5.8; înainte, parametrul e ignorat. */
function filtersByModified(version: unknown): boolean {
  const [major, minor] = String(version ?? '').split('.').map(Number)
  return major > 5 || (major === 5 && minor >= 8)
}

/** Ofertele unei pagini de produse; variațiile se cer câte patru produse deodată. */
async function saveProducts(api: WooApi, supabase: Supabase, ctx: Ctx, products: WooProduct[], deadline: number, track: boolean, t: Totals) {
  if (!products.length) return
  const syncedAt = new Date().toISOString()
  const variable = products.filter(p => isListed(p) && isVariable(p))
  const variations = new Map<number, WooVariation[]>()
  for (const batch of chunks(variable, VARIATION_CONCURRENCY)) {
    if (Date.now() > deadline) throw new DeadlineReached()
    const lists = await Promise.all(batch.map(p => api.variations(p.id)))
    batch.forEach((p, i) => variations.set(p.id, lists[i]))
  }
  const rows = products.flatMap(p => offerRows(ctx, p, variations.get(p.id) ?? [], syncedAt))
  // Ofertele acestor produse care n-au mai venit acum (variație dezactivată, produs ascuns sau fără preț) nu mai există
  const w = await writeOffers(supabase, ctx.storeId, rows, { unitColumn: 'external_product_id', units: products.map(p => String(p.id)), track })
  t.offers += rows.length
  t.changes += w.written + w.deleted
}

/** Comenzile unei pagini, cu liniile lor. Întoarce produsele vândute. */
async function saveOrders(supabase: Supabase, ctx: Ctx, list: WooOrder[], track: boolean, t: Totals): Promise<number[]> {
  if (!list.length) return []
  const syncedAt = new Date().toISOString()
  const kept = list.map(o => ({ o, row: orderRow(ctx, o, syncedAt) }))
  // O comandă devenită ciornă sau aruncată la gunoi nu mai e comandă
  const dropped = kept.filter(k => !k.row).map(k => String(k.o.id))
  const valid = kept.filter(k => k.row)
  const w = await writeOrders(supabase, ctx.storeId, valid.map(({ o, row }) => ({
    row: row!, lines: pendingLines(lineRows(row!.external_id, ctx.storeId, o, syncedAt)),
  })), dropped, { track })
  t.orders += valid.length
  t.changes += w.written + w.lines + w.deleted
  return [...new Set(valid.flatMap(({ o }) => (o.line_items ?? []).map(l => l.product_id).filter(id => id > 0)))]
}

async function readStoreInfo(api: WooApi): Promise<WooStoreInfo> {
  // Setările sunt obligatorii (fără ele nu știm moneda și TVA-ul); restul e bun de avut
  const [site, status, general, tax, taxRates] = await Promise.all([
    api.siteInfo().catch(() => ({})),
    api.systemStatus().catch(() => null),
    api.settings('general'),
    api.settings('tax'),
    api.taxRateCount(),
  ])
  const hasGla = !!status?.active_plugins?.some(p => p.plugin.startsWith('google-listings-and-ads/'))
  const gla = hasGla ? { merchant: await api.glaConnection('mc'), ads: await api.glaConnection('ads') } : null
  return { site, status, general, tax, taxRates, gla }
}

export async function syncWooStore(
  storeId: string, requestedMode: SyncMode, opts: { deadline?: number; manual?: boolean } = {},
): Promise<CommerceSyncResult> {
  const supabase = createAdminClient()
  const deadline = opts.deadline ?? Date.now() + 270_000

  const { data: store } = await supabase.from('stores')
    .select('id, user_id, platform, store_url, api_key, api_secret, currency, country, connection_status, products_watermark, orders_watermark, sync_cursor, platform_data, orders_full_sync_at, products_count, orders_count')
    .eq('id', storeId)
    .maybeSingle()
  if (!store || store.platform !== 'woocommerce' || !store.api_key || !store.api_secret) return { ok: false, reason: 'not_found' }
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

  try {
    const plain = (v: string) => (v.includes(':') ? decrypt(v) : v)
    const api = new WooApi(store.store_url, plain(store.api_key), plain(store.api_secret), { deadline })
    let pd = (store.platform_data ?? {}) as Record<string, unknown>
    let currency = store.currency || 'RON'

    if (mode === 'full' && !cursor) {
      // Trecere nouă: întâi magazinul (moneda, TVA-ul, pluginurile)
      const { platform_data, ...fields } = storeFields(await readStoreInfo(api))
      currency = fields.currency || currency
      pd = platform_data
      // Ce nu știe magazinul (nume, țară) nu șterge ce aveam
      const known = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null))
      const { error } = await supabase.from('stores').update({ ...known, currency, platform_data }).eq('id', storeId)
      check(error)
      await resetSeen(supabase, storeId)
      await saveCursor({ pass_start: startedAt.toISOString(), phase: 'products', page: 1, orders: ordersDue(store, opts.manual) })
    }
    const ctx: Ctx = { storeId, userId: store.user_id, currency }

    if (mode === 'full') {
      const c = cursor!
      const withOrders = c.orders !== false
      const windowStart = new Date(Date.parse(c.pass_start) - ORDER_WINDOW_DAYS * 86_400_000).toISOString()

      if (c.phase === 'products') {
        for (let page = c.page; ; page++) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const r = await api.products({ page })
          await saveProducts(api, supabase, ctx, r.items, deadline, true, t)
          if (page >= r.totalPages || r.items.length < PAGE_SIZE) break
          await saveCursor({ ...c, page: page + 1 })
        }
        await saveCursor({ ...c, phase: withOrders ? 'orders' : 'cleanup', page: 1 })
      }

      if (cursor!.phase === 'orders') {
        for (let page = cursor!.page; ; page++) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const r = await api.orders({ page, createdAfter: windowStart })
          await saveOrders(supabase, ctx, r.items, true, t)
          if (page >= r.totalPages || r.items.length < PAGE_SIZE) break
          await saveCursor({ ...cursor!, page: page + 1 })
        }
        await saveCursor({ ...cursor!, phase: 'cleanup', page: 1 })
      }

      // Curățenia: ce n-a fost văzut se cere după id; ce nu mai vine (șters, nepublicat) nu mai e de vânzare.
      // ⚠ O trecere care n-a văzut nicio ofertă nu verifică nimic: o gazdă care răspunde ciudat
      // ne-ar face să ștergem toate ofertele, cu alegerile omului cu tot
      if (await sawOffers(supabase, storeId)) {
        const unseenProducts = await unseen(supabase, storeId, 'offer', { unitColumn: 'external_product_id' })
        for (const batch of chunks(unseenProducts, PAGE_SIZE)) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const ids = batch.map(Number).filter(n => Number.isFinite(n) && n > 0)
          const found = ids.length ? (await api.products({ page: 1, include: ids })).items : []
          await saveProducts(api, supabase, ctx, found, deadline, true, t)
          const present = new Set(found.map(p => String(p.id)))
          t.changes += await dropUnits(supabase, storeId, 'external_product_id', batch.filter(id => !present.has(id)))
        }
      }
      if (withOrders) {
        const unseenOrders = await unseen(supabase, storeId, 'order', { placedSince: windowStart })
        for (const batch of chunks(unseenOrders, PAGE_SIZE)) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const ids = batch.map(Number).filter(n => Number.isFinite(n) && n > 0)
          const found = ids.length ? (await api.orders({ page: 1, include: ids })).items : []
          await saveOrders(supabase, ctx, found, true, t)
          const present = new Set(found.map(o => String(o.id)))
          const gone = batch.filter(id => !present.has(id))
          if (gone.length) t.changes += (await writeOrders(supabase, storeId, [], gone)).deleted
        }
      }
      await resetSeen(supabase, storeId)
    } else {
      const since = (w: string) => new Date(Date.parse(w) - OVERLAP_MS).toISOString()
      if (filtersByModified(pd.wc_version)) {
        for (let page = 1; ; page++) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const r = await api.products({ page, modifiedAfter: since(store.products_watermark!) })
          await saveProducts(api, supabase, ctx, r.items, deadline, false, t)
          if (page >= r.totalPages || r.items.length < PAGE_SIZE) break
        }
      }
      const sold = new Set<number>()
      for (let page = 1; ; page++) {
        if (Date.now() > deadline) throw new DeadlineReached()
        const r = await api.orders({ page, modifiedAfter: since(store.orders_watermark!) })
        const ids = await saveOrders(supabase, ctx, r.items, false, t)
        ids.forEach(id => sold.add(id))
        if (page >= r.totalPages || r.items.length < PAGE_SIZE) break
      }
      // Produsele vândute: stocul lor s-a schimbat
      for (const ids of chunks([...sold], PAGE_SIZE)) {
        if (Date.now() > deadline) throw new DeadlineReached()
        const r = await api.products({ page: 1, include: ids })
        await saveProducts(api, supabase, ctx, r.items, deadline, false, t)
      }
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
      ...(full ? { last_full_sync_at: finishedAt } : {}),
      ...(full && ordersRead ? { orders_full_sync_at: finishedAt } : {}),
    }).eq('id', storeId)
    check(error)
    return { ok: true, mode, complete: true, offers: t.offers, orders: t.orders, offersTotal, ordersTotal, changes: t.changes }
  } catch (err) {
    // Timpul magazinului s-a terminat între cereri (nu o pană a lui): trecerea continuă data viitoare
    if (err instanceof DeadlineReached || (err instanceof WooError && err.code === 'deadline')) {
      // Poziția e deja salvată: rularea următoare continuă de acolo
      await supabase.from('stores').update({ sync_status: 'active', last_error: null }).eq('id', storeId)
      const { offersTotal, ordersTotal } = await totals()
      return { ok: true, mode, complete: false, offers: t.offers, orders: t.orders, offersTotal, ordersTotal, changes: t.changes }
    }
    if (err instanceof WooError && err.code === 'unauthorized') {
      // Cheia refuzată sau fără drept de citire (sync.woo_key_rejected / sync.woo_key_no_read)
      await supabase.from('stores').update({
        sync_status: 'active', connection_status: 'revoked', last_error: err.stored,
      }).eq('id', storeId)
      logWarn('woocommerce/sync', 'Cheie WooCommerce refuzată', { storeId })
      return { ok: false, reason: 'revoked' }
    }
    // Watermark-urile NU avansează: trecerea următoare reia de unde știm sigur
    const message = (err as Error).message
    await supabase.from('stores').update({
      sync_status: 'error',
      // Omul vede mesajul tradus al erorii magazinului; o eroare de-a noastră (ex. a bazei) rămâne în jurnal
      last_error: err instanceof WooError ? err.stored : storedMessage('sync.failed_internal'),
      // Magazinul nu răspunde sau ne blochează: îl arătăm ca problemă, dar continuăm să încercăm
      ...(err instanceof WooError ? { connection_status: 'error' } : {}),
    }).eq('id', storeId)
    logError('woocommerce/sync', 'Sincronizare WooCommerce eșuată', { storeId, mode, error: message })
    return { ok: false, reason: 'failed', message }
  }
}
