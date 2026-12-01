import type { createAdminClient } from '@/lib/supabase/admin'

// =============================================
// Oprirea de urgență a pilotului: pentru toate conturile (platform_settings,
// cheia `autopilot_paused`) sau doar pentru unul (users.autopilot_paused_at).
// Un cont suspendat are pilotul oprit și el. Cât este oprit, pilotul citește în
// continuare cifrele (paginile rămân la zi), dar nu schimbă nimic în Google Ads
// sau în Merchant Center (nici oprirea de siguranță). Acțiunile făcute de om
// din pagini rămân ale lui.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export const AUTOPILOT_PAUSE_KEY = 'autopilot_paused'

export type GlobalPause = { reason: string | null; by: string | null; at: string }
export type PauseScope = 'global' | 'account' | 'suspended'

/** Oprirea pentru toate conturile, dacă există. O eroare de citire nu oprește nimic (se vede în jurnal). */
export async function globalPilotPause(supabase: Supabase): Promise<GlobalPause | null> {
  const { data } = await supabase.from('platform_settings').select('value, updated_at').eq('key', AUTOPILOT_PAUSE_KEY).maybeSingle()
  const value = (data?.value ?? null) as { paused?: boolean; reason?: string | null; by?: string | null } | null
  if (!value?.paused) return null
  return { reason: value.reason ?? null, by: value.by ?? null, at: String(data?.updated_at ?? new Date().toISOString()) }
}

export async function setGlobalPilotPause(supabase: Supabase, pause: { reason: string | null; by: string | null; adminId: string } | null): Promise<boolean> {
  const { error } = await supabase.from('platform_settings').upsert({
    key: AUTOPILOT_PAUSE_KEY,
    value: pause ? { paused: true, reason: pause.reason, by: pause.by } : { paused: false },
    updated_at: new Date().toISOString(),
    updated_by: pause?.adminId ?? null,
  }, { onConflict: 'key' })
  return !error
}

/** De ce stă pilotul pentru acest cont, dacă stă: oprit pentru toți, doar pentru el sau cont suspendat. */
export async function pilotPausedFor(supabase: Supabase, userId: string): Promise<PauseScope | null> {
  const [global, { data: user }] = await Promise.all([
    globalPilotPause(supabase),
    supabase.from('users').select('autopilot_paused_at, suspended_at').eq('id', userId).maybeSingle(),
  ])
  if (user?.suspended_at) return 'suspended'
  if (global) return 'global'
  if (user?.autopilot_paused_at) return 'account'
  return null
}
