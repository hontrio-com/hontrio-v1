import type { createAdminClient } from '@/lib/supabase/admin'

// =============================================
// Funcțiile pornite doar pentru unele conturi (feature_flags): o funcție nouă
// se pornește întâi pentru câteva conturi alese, apoi pentru toți. Pe server,
// `isFlagOn`; în pagini, hook-ul `useFlag` (components/app/flags.ts), care
// citește /api/flags o singură dată. Se administrează din /admin/flags.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export const FLAG_MODES = ['off', 'all', 'some'] as const
export type FlagMode = typeof FLAG_MODES[number]
export const FLAG_KEY = /^[a-z0-9_]{2,40}$/

/** Funcțiile pornite pentru acest cont. */
export async function flagsForUser(supabase: Supabase, userId: string): Promise<string[]> {
  const { data } = await supabase.from('feature_flags').select('key, mode, user_ids').neq('mode', 'off')
  return (data ?? []).filter(f => f.mode === 'all' || ((f.user_ids as string[] | null) ?? []).includes(userId)).map(f => String(f.key))
}

export async function isFlagOn(supabase: Supabase, key: string, userId: string): Promise<boolean> {
  return (await flagsForUser(supabase, userId)).includes(key)
}
