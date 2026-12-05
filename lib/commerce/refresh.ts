import { after } from 'next/server'
import { logError } from '@/lib/logger'
import { syncCommerceStore } from './sync'

// =============================================
// Reîmprospătarea la deschidere. Un magazin în care nu se schimbă nimic e
// întrebat tot mai rar (cel mult o dată pe oră, lib/commerce/sync): când omul
// deschide Hontrio, magazinul se citește imediat, în fundal, dacă ultima
// citire are peste 10 minute. Răspunsul paginii nu așteaptă; ce s-a schimbat
// apare la următoarea încărcare. O sincronizare deja pornită (cronul) câștigă:
// cealaltă găsește magazinul ocupat și se oprește.
//
// După un eșec, magazinul are o pauză până la următoarea încercare
// (sync_failures, next_sync_at). Deschiderea paginilor o respectă: altfel
// fiecare afișare pornea încă o citire sortită eșecului, iar fiecare eșec dubla
// pauza, până la ore întregi după ce magazinul își revenise.
// =============================================

const STALE_MS = 10 * 60_000
// Cât poate lua citirea din fundal (funcția paginii rămâne pornită până atunci)
const BUDGET_MS = 45_000

type Store = {
  id: string; platform: string; last_sync_at: string | null; sync_status?: string | null; connection_status?: string | null
  sync_failures?: number | null; next_sync_at?: string | null
}

/** Citirea a ce s-a schimbat în magazin, după ce pagina a răspuns, dacă e cazul. */
export function refreshIfStale(store: Store | null | undefined, now = Date.now()): boolean {
  if (!store || store.sync_status === 'syncing' || store.connection_status === 'revoked') return false
  if (store.last_sync_at && now - Date.parse(store.last_sync_at) < STALE_MS) return false
  if ((Number(store.sync_failures) || 0) > 0 && store.next_sync_at && Date.parse(store.next_sync_at) > now) return false
  after(async () => {
    try {
      await syncCommerceStore(store.id, store.platform, 'incremental', { deadline: Date.now() + BUDGET_MS })
    } catch (err) {
      logError('commerce/refresh', 'Reîmprospătarea la deschidere a eșuat', { storeId: store.id, error: err instanceof Error ? err.message : String(err) })
    }
  })
  return true
}
