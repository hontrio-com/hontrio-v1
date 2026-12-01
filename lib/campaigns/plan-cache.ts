import type { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'
import { todayIn } from '@/lib/campaigns/groups'

// =============================================
// Planul păstrat gata calculat (migrations/043).
//
// Prezentarea generală, Campaniile și Recomandările socoteau planul din tot
// catalogul la fiecare deschidere. Acum fiecare pagină își ține ultimul
// rezultat lângă cheia intrărilor lui (plan_inputs_key + ziua de azi a
// magazinului): cât timp nu s-a schimbat nimic din ce folosește planul,
// pagina citește un singur rând. Cheia se citește ÎNAINTE de calcul, deci un
// rezultat socotit pe date schimbate între timp nu trece drept proaspăt.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type PlanCacheKind = 'plan' | 'recommendations'

/** Cheia intrărilor planului acum; null = n-a putut fi citită (pagina socotește planul ca înainte). */
export async function planInputsKey(supabase: Supabase, storeId: string, timezone: string | null): Promise<string | null> {
  const { data, error } = await supabase.rpc('plan_inputs_key', { p_store_id: storeId })
  if (error || typeof data !== 'string') {
    if (error) logError('plan-cache', 'Cheia planului nu s-a putut citi', { storeId, error: error.message })
    return null
  }
  // Ferestrele de vânzări (90, 30 de zile) și perioadele grupelor se mută cu ziua magazinului
  return `${data}:${todayIn(timezone)}`
}

/** Rezultatul păstrat, dacă e socotit pe aceleași intrări. */
export async function readPlanCache<T>(supabase: Supabase, storeId: string, kind: PlanCacheKind, key: string | null): Promise<T | null> {
  if (!key) return null
  const { data, error } = await supabase.from('store_plan_cache').select('inputs_key, payload').eq('store_id', storeId).eq('kind', kind).maybeSingle()
  if (error || !data || data.inputs_key !== key) return null
  return data.payload as T
}

/** Păstrează rezultatul; o eroare nu oprește pagina (data viitoare se socotește din nou). */
export async function writePlanCache(supabase: Supabase, storeId: string, kind: PlanCacheKind, key: string | null, payload: unknown): Promise<void> {
  if (!key) return
  const { error } = await supabase.from('store_plan_cache').upsert(
    { store_id: storeId, kind, inputs_key: key, payload, computed_at: new Date().toISOString() },
    { onConflict: 'store_id,kind' },
  )
  if (error) logError('plan-cache', 'Planul nu s-a putut păstra', { storeId, kind, error: error.message })
}
