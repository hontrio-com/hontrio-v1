import type { createAdminClient } from '@/lib/supabase/admin'
import type { LineRow, OfferRow, OrderRow } from './rows'

// =============================================
// Scrierile sincronizării, aceleași pentru toate platformele (migrations/042).
//
// Baza primește tot ce s-a citit și scrie doar ce este nou sau diferit: un
// produs sau o comandă neschimbată nu se rescrie (fiecare rescriere lasă un
// rând vechi și intrări noi în toate indexurile). Data citirii nu se mai pune
// pe fiecare rând, deci ștergerile de la finalul trecerii complete se află din
// ce s-a văzut în trecere (commerce_sync_seen), nu din data citirii.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type UnitColumn = 'offer_id' | 'external_product_id'

/** Câte rânduri pleacă într-o cerere (corpul cererii, nu adresa: fără limita de lungime). */
export const WRITE_CHUNK = 500

export type OfferWrite = { written: number; deleted: number }
export type OrderWrite = { written: number; lines: number; deleted: number }

/** O linie a comenzii înainte să știm id-ul comenzii în Hontrio. */
export type PendingLine = Omit<LineRow, 'order_id'>

function check(error: { message: string } | null, what: string) {
  if (error) throw new Error(`${what}: ${error.message}`)
}

/**
 * Grupuri de produse întregi, cu cel mult `size` oferte fiecare (un produs mai
 * mare rămâne întreg): ofertele unui produs citit acum trebuie să ajungă în
 * aceeași cerere cu el, altfel ar fi șterse ca dispărute.
 */
export function unitBatches(rows: OfferRow[], units: string[], unitColumn: UnitColumn, size = WRITE_CHUNK): { rows: OfferRow[]; units: string[] }[] {
  const byUnit = new Map<string, OfferRow[]>()
  for (const u of units) byUnit.set(u, [])
  const loose: OfferRow[] = []
  for (const r of rows) {
    const list = byUnit.get(r[unitColumn])
    if (list) list.push(r)
    else loose.push(r)
  }
  const out: { rows: OfferRow[]; units: string[] }[] = []
  let current: { rows: OfferRow[]; units: string[] } = { rows: [], units: [] }
  for (const [unit, list] of byUnit) {
    if (current.units.length && current.rows.length + list.length > size) {
      out.push(current)
      current = { rows: [], units: [] }
    }
    current.units.push(unit)
    current.rows.push(...list)
  }
  if (current.units.length) out.push(current)
  // Rândurile fără produs printre cele citite (nu se întâmplă la conectorii de acum) pleacă fără ștergeri
  for (let i = 0; i < loose.length; i += size) out.push({ rows: loose.slice(i, i + size), units: [] })
  return out
}

/**
 * Ofertele citite acum. Cu `units`, ofertele acelor produse care nu sunt în
 * `rows` nu mai există (variantă scoasă, produs stins) și se șterg. Cu `track`,
 * ofertele se notează ca văzute în trecerea completă.
 */
export async function writeOffers(
  supabase: Supabase, storeId: string, rows: OfferRow[],
  opts: { unitColumn?: UnitColumn; units?: string[]; track?: boolean } = {},
): Promise<OfferWrite> {
  const total: OfferWrite = { written: 0, deleted: 0 }
  const batches = opts.unitColumn && opts.units?.length
    ? unitBatches(rows, opts.units, opts.unitColumn)
    : Array.from({ length: Math.ceil(rows.length / WRITE_CHUNK) }, (_, i) => ({ rows: rows.slice(i * WRITE_CHUNK, (i + 1) * WRITE_CHUNK), units: [] as string[] }))
  for (const b of batches) {
    if (!b.rows.length && !b.units.length) continue
    const { data, error } = await supabase.rpc('commerce_write_offers', {
      p_store_id: storeId,
      p_rows: b.rows,
      p_unit_column: b.units.length ? opts.unitColumn : null,
      p_units: b.units.length ? b.units : null,
      p_track: !!opts.track,
    })
    check(error, 'commerce_write_offers')
    const r = (data ?? {}) as { written?: number; deleted?: number }
    total.written += Number(r.written) || 0
    total.deleted += Number(r.deleted) || 0
  }
  return total
}

/**
 * Comenzile citite acum, cu liniile lor (`lines` au `order_id` = id-ul comenzii
 * din magazin). `drop`: comenzile care nu mai sunt comenzi (ciorne, teste).
 */
export async function writeOrders(
  supabase: Supabase, storeId: string, orders: { row: OrderRow; lines: PendingLine[] }[], drop: string[] = [],
  opts: { track?: boolean } = {},
): Promise<OrderWrite> {
  const total: OrderWrite = { written: 0, lines: 0, deleted: 0 }
  const size = Math.max(1, Math.floor(WRITE_CHUNK / 2))
  const count = Math.max(Math.ceil(orders.length / size), drop.length ? 1 : 0)
  for (let i = 0; i < count; i++) {
    const part = orders.slice(i * size, (i + 1) * size)
    const { data, error } = await supabase.rpc('commerce_write_orders', {
      p_store_id: storeId,
      p_orders: part.map(o => o.row),
      p_lines: part.flatMap(o => o.lines.map(l => ({ ...l, external_order_id: o.row.external_id }))),
      p_drop: i === 0 && drop.length ? drop : null,
      p_track: !!opts.track,
    })
    check(error, 'commerce_write_orders')
    const r = (data ?? {}) as { written?: number; lines?: number; deleted?: number }
    total.written += Number(r.written) || 0
    total.lines += Number(r.lines) || 0
    total.deleted += Number(r.deleted) || 0
  }
  return total
}

/** Toate ofertele unor produse care nu mai sunt de vânzare (verificate după id). Întoarce câte s-au șters. */
export async function dropUnits(supabase: Supabase, storeId: string, unitColumn: UnitColumn, units: string[]): Promise<number> {
  if (!units.length) return 0
  return (await writeOffers(supabase, storeId, [], { unitColumn, units })).deleted
}

/** Comenzile se recitesc complet o dată pe săptămână; în rest vin doar cele modificate. */
export const ORDERS_FULL_EVERY_MS = 7 * 86_400_000

/** Trecerea completă recitește și comenzile: la conectare, la „Sincronizează acum" și o dată pe săptămână. */
export function ordersDue(store: { orders_full_sync_at?: string | null; orders_watermark?: string | null }, manual?: boolean, now = Date.now()): boolean {
  if (manual || !store.orders_watermark || !store.orders_full_sync_at) return true
  return now - Date.parse(store.orders_full_sync_at) >= ORDERS_FULL_EVERY_MS
}

/** Trecerea completă a văzut măcar o ofertă (fără asta, curățenia nu șterge nimic). */
export async function sawOffers(supabase: Supabase, storeId: string): Promise<boolean> {
  const { count, error } = await supabase.from('commerce_sync_seen')
    .select('item_id', { count: 'exact', head: true }).eq('store_id', storeId).eq('kind', 'offer')
  check(error, 'commerce_sync_seen')
  return (count ?? 0) > 0
}

/** O trecere completă nouă: ce s-a văzut în cea de dinainte nu mai contează. */
export async function resetSeen(supabase: Supabase, storeId: string): Promise<void> {
  const { error } = await supabase.from('commerce_sync_seen').delete().eq('store_id', storeId)
  check(error, 'commerce_sync_seen')
}

/** Ce n-a văzut trecerea completă: produsele (după `unitColumn`) sau comenzile plasate de la `placedSince`. */
export async function unseen(
  supabase: Supabase, storeId: string, kind: 'offer' | 'order', opts: { unitColumn?: UnitColumn; placedSince?: string } = {},
): Promise<string[]> {
  const { data, error } = await supabase.rpc('commerce_sync_unseen', {
    p_store_id: storeId, p_kind: kind, p_unit_column: opts.unitColumn ?? 'offer_id', p_placed_since: opts.placedSince ?? null,
  })
  check(error, 'commerce_sync_unseen')
  return (data ?? []) as string[]
}

/** Șterge ce n-a văzut trecerea completă (nimic, dacă trecerea n-a văzut nimic). */
export async function dropUnseen(supabase: Supabase, storeId: string, kind: 'offer' | 'order', placedSince?: string): Promise<number> {
  const { data, error } = await supabase.rpc('commerce_sync_drop_unseen', { p_store_id: storeId, p_kind: kind, p_placed_since: placedSince ?? null })
  check(error, 'commerce_sync_drop_unseen')
  return Number(data) || 0
}

/** Ofertele și comenzile magazinului (se numără doar după o schimbare). */
export async function storeCounts(supabase: Supabase, storeId: string): Promise<{ offersTotal: number; ordersTotal: number }> {
  const { data, error } = await supabase.rpc('commerce_store_counts', { p_store_id: storeId })
  check(error, 'commerce_store_counts')
  const r = (data ?? {}) as { offers?: number; orders?: number }
  return { offersTotal: Number(r.offers) || 0, ordersTotal: Number(r.orders) || 0 }
}

/** Aceeași valoare JSON, oricare ar fi ordinea cheilor (jsonb din bază le reordonează). */
export function sameJson(a: unknown, b: unknown): boolean {
  const norm = (v: unknown): unknown => {
    if (v === undefined) return null
    if (Array.isArray(v)) return v.map(norm)
    if (v && typeof v === 'object') {
      // O cheie cu `undefined` nu ajunge în bază (JSON.stringify o sare)
      const o = v as Record<string, unknown>
      return Object.fromEntries(Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => [k, norm(o[k])]))
    }
    return v
  }
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b))
}

/** Liniile unei comenzi construite înainte să existe id-ul ei în Hontrio: fără `order_id`. */
export function pendingLines(lines: LineRow[]): PendingLine[] {
  return lines.map(l => {
    const rest: Partial<LineRow> = { ...l }
    delete rest.order_id
    return rest as PendingLine
  })
}
