// =============================================
// Rezultatul unei sincronizări, același pentru toate platformele.
// =============================================

export type SyncMode = 'incremental' | 'full'

/**
 * `offers` / `orders`: câte s-au citit din magazin. `changes`: câte rânduri s-au
 * scris sau șters în Hontrio (0 = nimic nou: magazinul e întrebat apoi mai rar).
 */
export type CommerceSyncResult =
  | { ok: true; mode: SyncMode; complete: boolean; offers: number; orders: number; offersTotal: number; ordersTotal: number; changes: number }
  | { ok: false; reason: 'not_found' | 'locked' | 'revoked' | 'failed'; message?: string }
