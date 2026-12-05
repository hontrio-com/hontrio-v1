import { createAdminClient } from '@/lib/supabase/admin'
import { decrypt } from '@/lib/security/encryption'
import { logError, logWarn } from '@/lib/logger'
import { storedMessage } from '@/lib/i18n/stored'
import type { CommerceSyncResult, SyncMode } from '@/lib/commerce/sync-types'
import { dropUnseen, ordersDue, pendingLines, resetSeen, sameJson, storeCounts, writeOffers, writeOrders } from '@/lib/commerce/write'
import { EdinioClient } from './client'
import { EdinioError } from './config'
import { lineRows, offerRows, orderRow, storeFields } from './mapping'
import type { EdinioOrder, EdinioProduct } from './types'

// =============================================
// Edinio — sincronizarea catalogului și a comenzilor în modelul comun
//
// Incremental (cronul): „ce s-a schimbat de la începutul trecerii anterioare,
// minus 5 minute". Un rând schimbat chiar în timpul citirii poate scăpa din
// trecerea curentă, dar îl aduce sigur următoarea; suprapunerea acoperă
// tranzacțiile încheiate târziu și diferențele de ceas.
//
// Complet (la conectare, o dată pe zi, la „Sincronizează acum"): tot catalogul,
// plus ștergerea a ce nu mai există în Edinio. Citirea incrementală nu vede
// ștergerile, de aceea e nevoie de trecerea completă. Comenzile se recitesc
// toate doar o dată pe săptămână (și la conectare, și la „Sincronizează acum"):
// în rest le aduce citirea incrementală. Un magazin mare nu încape într-o
// rulare: poziția se scrie în `stores.sync_cursor`, iar rularea următoare
// continuă de acolo. Se scrie doar ce s-a schimbat (lib/commerce/write).
// =============================================

export type { SyncMode } from '@/lib/commerce/sync-types'

/** `orders`: trecerea recitește și comenzile. */
type Cursor = { pass_start: string; phase: 'products' | 'orders' | 'cleanup'; after: string | null; orders: boolean }

const OVERLAP_MS = 5 * 60_000
// O sincronizare „agățată" (funcția a fost oprită de Vercel) se consideră moartă după atât
const LEASE_MS = 10 * 60_000
// Cât dă Edinio într-o pagină (contractul: 1–100)
const PRODUCT_PAGE = 100
const ORDER_PAGE = 100

class DeadlineReached extends Error {}

type Supabase = ReturnType<typeof createAdminClient>
type Ctx = { storeId: string; userId: string; currency: string }
type Totals = { offers: number; orders: number; changes: number }

function check(error: { message: string } | null) {
  if (error) throw new Error(error.message)
}

/** O pagină de produse: ofertele produselor citite; cele care n-au mai venit nu mai există. */
async function saveProducts(supabase: Supabase, ctx: Ctx, products: EdinioProduct[], track: boolean, t: Totals) {
  const syncedAt = new Date().toISOString()
  const rows = products.flatMap(p => offerRows(ctx, p, syncedAt))
  const w = await writeOffers(supabase, ctx.storeId, rows, { unitColumn: 'external_product_id', units: products.map(p => p.id), track })
  t.offers += rows.length
  t.changes += w.written + w.deleted
}

async function saveOrders(supabase: Supabase, ctx: Ctx, list: EdinioOrder[], track: boolean, t: Totals) {
  if (!list.length) return
  const syncedAt = new Date().toISOString()
  const w = await writeOrders(supabase, ctx.storeId, list.map(o => {
    const row = orderRow(ctx, o, syncedAt)
    // Oferta știută a unei linii venite fără ofertă o păstrează baza (aceeași poziție, același produs, același nume)
    return { row, lines: pendingLines(lineRows(row.external_id, ctx.storeId, o, [], syncedAt)) }
  }), [], { track })
  t.orders += list.length
  t.changes += w.written + w.lines + w.deleted
}

export async function syncEdinioStore(
  storeId: string, requestedMode: SyncMode, opts: { deadline?: number; manual?: boolean } = {},
): Promise<CommerceSyncResult> {
  const supabase = createAdminClient()
  const deadline = opts.deadline ?? Date.now() + 270_000

  const { data: store } = await supabase.from('stores')
    .select('id, user_id, platform, api_key, currency, products_watermark, orders_watermark, connection_status, sync_cursor, orders_full_sync_at, products_count, orders_count, external_id, store_url, store_name, country, language, timezone, platform_data, sync_failures')
    .eq('id', storeId)
    .maybeSingle()
  if (!store || store.platform !== 'edinio' || !store.api_key) return { ok: false, reason: 'not_found' }
  if (store.connection_status === 'revoked') return { ok: false, reason: 'revoked' }

  // Lease: o singură sincronizare pe magazin. Condiția e atomică, deci din
  // două porniri simultane (cron + buton) exact una primește magazinul.
  const startedAt = new Date()
  const staleBefore = new Date(startedAt.getTime() - LEASE_MS).toISOString()
  const { data: claimed } = await supabase.from('stores')
    .update({ sync_status: 'syncing', sync_started_at: startedAt.toISOString() })
    .eq('id', storeId)
    .or(`sync_status.is.null,sync_status.neq.syncing,sync_started_at.lt."${staleBefore}"`)
    .select('id')
  if (!claimed?.length) return { ok: false, reason: 'locked' }

  let cursor = store.sync_cursor as Cursor | null
  // O trecere completă începută se termină înainte de orice altceva; fără un punct
  // de plecare, „incremental" n-ar ști de unde să înceapă
  const mode: SyncMode = cursor || requestedMode === 'full' || !store.products_watermark || !store.orders_watermark ? 'full' : 'incremental'
  const saveCursor = async (c: Cursor | null) => {
    cursor = c
    const { error } = await supabase.from('stores').update({ sync_cursor: c }).eq('id', storeId)
    check(error)
  }
  const sinceOf = (w: string | null) => (w ? new Date(new Date(w).getTime() - OVERLAP_MS).toISOString() : null)

  const t: Totals = { offers: 0, orders: 0, changes: 0 }
  const totals = async () => {
    if (!t.changes) return { offersTotal: Number(store.products_count) || 0, ordersTotal: Number(store.orders_count) || 0 }
    const c = await storeCounts(supabase, storeId)
    await supabase.from('stores').update({ products_count: c.offersTotal, orders_count: c.ordersTotal }).eq('id', storeId)
    return c
  }

  try {
    const client = new EdinioClient(decrypt(store.api_key))
    const edinioStore = await client.getStore()
    const ctx: Ctx = { storeId, userId: store.user_id, currency: edinioStore.moneda || store.currency || 'RON' }

    // Datele magazinului se scriu doar când s-au schimbat
    const fields = storeFields(edinioStore)
    const current = store as unknown as Record<string, unknown>
    const fieldsChanged = Object.entries(fields).some(([k, v]) => !sameJson(v, current[k]))

    if (mode === 'full') {
      if (!cursor) {
        await resetSeen(supabase, storeId)
        await saveCursor({ pass_start: startedAt.toISOString(), phase: 'products', after: null, orders: ordersDue(store, opts.manual) })
      }
      const c = cursor!

      if (c.phase === 'products') {
        for (let after = c.after; ;) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const page = await client.getProducts({ after, updatedSince: null, limit: PRODUCT_PAGE })
          await saveProducts(supabase, ctx, page.produse, true, t)
          if (!page.urmatorul) break
          after = page.urmatorul
          await saveCursor({ ...c, after })
        }
        await saveCursor({ ...c, phase: c.orders ? 'orders' : 'cleanup', after: null })
      }

      if (cursor!.phase === 'orders') {
        for (let after = cursor!.after; ;) {
          if (Date.now() > deadline) throw new DeadlineReached()
          const page = await client.getOrders({ after, updatedSince: null, limit: ORDER_PAGE })
          await saveOrders(supabase, ctx, page.comenzi, true, t)
          if (!page.urmatorul) break
          after = page.urmatorul
          await saveCursor({ ...cursor!, after })
        }
        await saveCursor({ ...cursor!, phase: 'cleanup', after: null })
      }

      // Tot ce n-a fost văzut în trecerea completă a dispărut din Edinio
      // (o trecere care n-a văzut nimic nu șterge nimic)
      t.changes += await dropUnseen(supabase, storeId, 'offer')
      if (cursor!.orders) t.changes += await dropUnseen(supabase, storeId, 'order')
      await resetSeen(supabase, storeId)
    } else {
      for (let after: string | null = null; ;) {
        if (Date.now() > deadline) throw new DeadlineReached()
        const page = await client.getProducts({ after, updatedSince: sinceOf(store.products_watermark), limit: PRODUCT_PAGE })
        await saveProducts(supabase, ctx, page.produse, false, t)
        if (!page.urmatorul) break
        after = page.urmatorul
      }
      for (let after: string | null = null; ;) {
        if (Date.now() > deadline) throw new DeadlineReached()
        const page = await client.getOrders({ after, updatedSince: sinceOf(store.orders_watermark), limit: ORDER_PAGE })
        await saveOrders(supabase, ctx, page.comenzi, false, t)
        if (!page.urmatorul) break
        after = page.urmatorul
      }
    }

    const { offersTotal, ordersTotal } = await totals()
    const finishedAt = new Date().toISOString()
    const full = mode === 'full'
    const ordersRead = !full || cursor!.orders
    const watermark = full ? cursor!.pass_start : startedAt.toISOString()
    const { error } = await supabase.from('stores').update({
      ...(fieldsChanged ? fields : {}),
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
    // Timpul magazinului s-a terminat sau Edinio cere o pauză: trecerea completă continuă de unde a rămas,
    // iar cea incrementală reia de la același punct (watermark-urile nu avansează)
    if (err instanceof DeadlineReached || (err instanceof EdinioError && err.code === 'rate_limited')) {
      await supabase.from('stores').update({ sync_status: 'active', last_error: null }).eq('id', storeId)
      const { offersTotal, ordersTotal } = await totals()
      return { ok: true, mode, complete: false, offers: t.offers, orders: t.orders, offersTotal, ordersTotal, changes: t.changes }
    }
    // Watermark-urile NU avansează: trecerea următoare reia de unde știm sigur
    if (err instanceof EdinioError && err.code === 'unauthorized') {
      await supabase.from('stores').update({
        sync_status: 'active', connection_status: 'revoked', last_error: storedMessage('sync.edinio_access_revoked'),
      }).eq('id', storeId)
      logWarn('edinio/sync', 'Jeton Edinio revocat', { storeId })
      return { ok: false, reason: 'revoked' }
    }
    const message = (err as Error).message
    // Omul vede mesajul tradus; o eroare din afara Edinio (ex. a bazei) rămâne în jurnal
    const lastError = err instanceof EdinioError ? err.stored : storedMessage('sync.failed_internal')
    // Edinio nu răspunde a treia oară la rând: legătura e „cu eroare”, ca la celelalte platforme (anunțul din
    // Prezentare generală și Produse, lansarea oprită pe date vechi). O singură eroare trecătoare nu ridică nimic;
    // prima sincronizare reușită o pune la loc
    const unreachable = err instanceof EdinioError && (Number((store as { sync_failures?: unknown }).sync_failures) || 0) >= 2
    await supabase.from('stores').update({ sync_status: 'error', last_error: lastError, ...(unreachable ? { connection_status: 'error' } : {}) }).eq('id', storeId)
    // Ce s-a scris înainte de eroare se vede și în totaluri: altfel rămâneau cele vechi până la următoarea schimbare
    if (t.changes) {
      try {
        await totals()
      } catch (countError) {
        logError('edinio/sync', 'Totalurile magazinului nu s-au putut socoti', { storeId, error: (countError as Error).message })
      }
    }
    logError('edinio/sync', 'Sincronizare Edinio eșuată', { storeId, mode, error: message })
    return { ok: false, reason: 'failed', message }
  }
}
