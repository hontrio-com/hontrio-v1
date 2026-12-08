import type { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'
import { todayIn } from '@/lib/campaigns/groups'
import type { LossLimit } from '@/lib/ads/optimizer'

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

/**
 * Limitele opririi de siguranță ale magazinului și ale grupelor lui, din planul trecerii zilnice. Oprirea din oră în
 * oră (lib/ads/autopilot.ts) le citește de aici: un rând, fără catalog.
 */
export type SavedLossLimits = { store: LossLimit | null; groups: Record<string, LossLimit | null> }

const LOSS_LIMITS_KIND = 'loss_limits'

const isLimit = (v: unknown): v is LossLimit => !!v && typeof v === 'object'
  && Number((v as LossLimit).no_conversions) > 0 && Number((v as LossLimit).low_roas) > 0
const limitOrNull = (v: unknown): LossLimit | null => (isLimit(v) ? { no_conversions: Number(v.no_conversions), low_roas: Number(v.low_roas) } : null)

/** Le scrie trecerea zilnică, după ce citește planul; o eroare nu oprește trecerea (oprirea zilnică merge oricum). */
export async function writeLossLimits(supabase: Supabase, storeId: string, limits: SavedLossLimits): Promise<void> {
  const { error } = await supabase.from('store_plan_cache').upsert(
    { store_id: storeId, kind: LOSS_LIMITS_KIND, inputs_key: 'pilot', payload: limits, computed_at: new Date().toISOString() },
    { onConflict: 'store_id,kind' },
  )
  if (error) logError('plan-cache', 'Limitele opririi de siguranță nu s-au putut păstra', { storeId, error: error.message })
}

/**
 * Limitele păstrate de trecerea zilnică; până la prima ei trecere, cele din planul păstrat al paginii Campanii.
 * null = niciunele (oprirea rămâne pe trecerea zilnică).
 */
export async function readLossLimits(supabase: Supabase, storeId: string): Promise<SavedLossLimits | null> {
  const { data, error } = await supabase.from('store_plan_cache').select('kind, payload').eq('store_id', storeId).in('kind', [LOSS_LIMITS_KIND, 'plan'])
  if (error || !data?.length) return null
  return lossLimitsFrom(data)
}

/** Limitele din rândurile păstrate ale unui magazin (separat, ca să se poată verifica fără bază de date). */
export function lossLimitsFrom(rows: { kind: string; payload: unknown }[]): SavedLossLimits | null {
  const saved = rows.find(r => r.kind === LOSS_LIMITS_KIND)?.payload as { store?: unknown; groups?: Record<string, unknown> } | undefined
  if (saved) {
    return { store: limitOrNull(saved.store), groups: Object.fromEntries(Object.entries(saved.groups ?? {}).map(([id, l]) => [id, limitOrNull(l)])) }
  }
  const view = rows.find(r => r.kind === 'plan')?.payload as { plan?: { structure?: { loss_limit?: unknown } }; groups?: { group?: { id?: unknown }; loss_limit?: unknown }[] } | undefined
  if (!view?.plan) return null
  const groups: Record<string, LossLimit | null> = {}
  for (const g of Array.isArray(view.groups) ? view.groups : []) if (typeof g?.group?.id === 'string') groups[g.group.id] = limitOrNull(g.loss_limit)
  return { store: limitOrNull(view.plan.structure?.loss_limit), groups }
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
