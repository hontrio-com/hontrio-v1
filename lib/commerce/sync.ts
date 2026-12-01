import { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'
import { syncEdinioStore } from '@/lib/edinio/sync'
import { syncGomagStore } from '@/lib/gomag/sync'
import { syncMerchantProStore } from '@/lib/merchantpro/sync'
import { syncOpenCartStore } from '@/lib/opencart/sync'
import { syncShopifyStore } from '@/lib/shopify/sync'
import { syncWooStore } from '@/lib/woocommerce/sync'
import type { CommerceSyncResult, SyncMode } from './sync-types'

export type { CommerceSyncResult, SyncMode } from './sync-types'
export { COMMERCE_PLATFORMS, isCommercePlatform } from './platforms'

// =============================================
// Sincronizarea în modelul comun, oricare ar fi platforma magazinului.
//
// După fiecare încercare se scrie când e magazinul din nou la rând
// (stores.next_sync_at). După o reușită: la rularea următoare a cronului dacă
// s-a schimbat ceva sau dacă omul folosește Hontrio acum; un magazin în care
// nu se schimbă nimic e întrebat tot mai rar (20 min, 40 min, cel mult o oră).
// După un eșec, cu pauză crescătoare (15 min, 30, 1 h... cel mult o zi). Cronul
// ia magazinele în ordinea lui next_sync_at, deci fiecare își primește rândul,
// iar unul care nu răspunde nu mai ține pe loc sincronizarea celorlalte.
// =============================================

// La reușită cu ceva nou, magazinul e din nou la rând peste atât (cronul rulează la 15 minute)
const NEXT_AFTER_SUCCESS_MS = 10 * 60_000
// Un magazin liniștit e întrebat cel puțin o dată pe oră
const IDLE_MAX_MS = 60 * 60_000
// Cât timp după ultima folosire a Hontrio (users.last_seen_at, scris cel mult o dată pe oră) omul e „activ"
const ACTIVE_OWNER_MS = 90 * 60_000
const BACKOFF_BASE_MS = 15 * 60_000
const BACKOFF_MAX_MS = 24 * 60 * 60_000

/** Pauza după al n-lea eșec la rând: 15 min, 30 min, 1 h, 2 h... cel mult o zi. */
export function backoffMs(failures: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1))
}

/**
 * Pauza până la verificarea următoare, după `idle` verificări la rând fără nimic nou:
 * 10 min, apoi 20, 40, cel mult o oră. Cât omul folosește Hontrio, mereu 10 minute.
 */
export function idleDelayMs(idle: number, ownerActive: boolean): number {
  if (ownerActive || idle <= 0) return NEXT_AFTER_SUCCESS_MS
  return Math.min(IDLE_MAX_MS, NEXT_AFTER_SUCCESS_MS * 2 ** idle)
}

type SyncOptions = {
  deadline?: number
  /** Pornită de om („Sincronizează acum"): se încearcă și un magazin cu cheia refuzată (poate a reparat-o). */
  manual?: boolean
}

async function runPlatform(storeId: string, platform: string, mode: SyncMode, opts: SyncOptions): Promise<CommerceSyncResult> {
  if (platform === 'woocommerce') return syncWooStore(storeId, mode, opts)
  if (platform === 'shopify') return syncShopifyStore(storeId, mode, opts)
  if (platform === 'gomag') return syncGomagStore(storeId, mode, opts)
  if (platform === 'merchantpro') return syncMerchantProStore(storeId, mode, opts)
  if (platform === 'opencart') return syncOpenCartStore(storeId, mode, opts)
  if (platform === 'edinio') return syncEdinioStore(storeId, mode, opts)
  return { ok: false, reason: 'not_found' }
}

/** Când e magazinul din nou la rând, după rezultat. O eroare a bazei aici nu strică sincronizarea. */
async function schedule(storeId: string, result: CommerceSyncResult) {
  if (!result.ok && result.reason !== 'failed') return
  const supabase = createAdminClient()
  try {
    if (result.ok) {
      // O trecere neterminată sau cu ceva nou: magazinul rămâne des verificat
      if (!result.complete || result.changes > 0) {
        await supabase.from('stores').update({ sync_failures: 0, sync_idle: 0, next_sync_at: new Date(Date.now() + NEXT_AFTER_SUCCESS_MS).toISOString() }).eq('id', storeId)
        return
      }
      const { data } = await supabase.from('stores').select('sync_idle, users!stores_user_id_fkey(last_seen_at)').eq('id', storeId).maybeSingle()
      const idle = Math.min(20, (Number(data?.sync_idle) || 0) + 1)
      const owner = (data?.users ?? null) as { last_seen_at?: string | null } | null
      const seen = owner?.last_seen_at ? Date.parse(owner.last_seen_at) : 0
      const ownerActive = Date.now() - seen < ACTIVE_OWNER_MS
      await supabase.from('stores').update({
        sync_failures: 0, sync_idle: idle, next_sync_at: new Date(Date.now() + idleDelayMs(idle, ownerActive)).toISOString(),
      }).eq('id', storeId)
      return
    }
    const { data } = await supabase.from('stores').select('sync_failures').eq('id', storeId).maybeSingle()
    const failures = (Number(data?.sync_failures) || 0) + 1
    await supabase.from('stores').update({ sync_failures: failures, next_sync_at: new Date(Date.now() + backoffMs(failures)).toISOString() }).eq('id', storeId)
  } catch (err) {
    logError('commerce/sync', 'Programarea sincronizării următoare a eșuat', { storeId, error: (err as Error).message })
  }
}

export async function syncCommerceStore(
  storeId: string, platform: string, mode: SyncMode, opts: SyncOptions = {},
): Promise<CommerceSyncResult> {
  const result = await runPlatform(storeId, platform, mode, opts)
  await schedule(storeId, result)
  return result
}
