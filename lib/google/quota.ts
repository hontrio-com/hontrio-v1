import type { createAdminClient } from '@/lib/supabase/admin'

// =============================================
// Limita zilnică de operații a Google Ads API, comună pentru toți clienții Hontrio (o are proiectul
// Google Cloud): 15.000 la accesul Basic. Google o reface la miezul nopții în Pacific: refuzul lansării
// ARDON (9 dec. 2026, 21:01:19 UTC) cerea să aștept 39.521 de secunde, adică exact până la 08:00:00 UTC.
// Contorul este api_usage, scris de lib/google/ads.ts la fiecare cerere, pe ziua din Pacific.
// Cererile mari (lansări, arbori de produse) întreabă întâi dacă mai încap și lasă mereu o rezervă pentru
// ce nu are voie să rămână fără loc: oprirea de siguranță, pauzele, citirile din oră în oră.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

/** Limita zilnică (accesul Basic). Cu accesul Standard, GOOGLE_ADS_DAILY_OPERATIONS o ridică fără cod nou. */
export const DAILY_OPERATIONS = Number(process.env.GOOGLE_ADS_DAILY_OPERATIONS) || 15_000
/** Rămâne mereu liberă pentru oprirea de siguranță, pauze și citirile din oră în oră. */
export const RESERVE_OPERATIONS = 2_000
/** De la atâtea operații, o cerere întreabă întâi dacă mai încape în ziua de azi. */
export const BIG_REQUEST = 1_000
/** Felurile din api_usage care intră în limită. O cerere refuzată pentru limită („refused") nu s-a aplicat. */
export const COUNTED_KINDS: readonly string[] = ['search', 'mutate', 'other']

const PACIFIC = 'America/Los_Angeles'
const HOUR_MS = 60 * 60 * 1000

/** Ziua din Pacific (yyyy-MM-dd), cea după care Google socotește limita. */
export function pacificDay(at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: PACIFIC }).format(at)
}

/** Miezul nopții următor în Pacific, când Google reface limita (UTC−8 iarna, UTC−7 vara). */
export function nextPacificMidnight(at: Date = new Date()): Date {
  const [y, m, d] = pacificDay(at).split('-').map(Number)
  // La 07:00 UTC este deja ziua următoare doar vara; iarna miezul nopții vine la 08:00 UTC
  const summer = new Date(Date.UTC(y, m - 1, d + 1, 7))
  return pacificDay(summer) !== pacificDay(at) ? summer : new Date(Date.UTC(y, m - 1, d + 1, 8))
}

/** Încape o cerere de `needed` operații, lăsând rezerva neatinsă? */
export function fits(used: number, needed: number, limit: number = DAILY_OPERATIONS, reserve: number = RESERVE_OPERATIONS): boolean {
  return used + needed + reserve <= limit
}

/** Operațiile trimise azi (ziua din Pacific) și cele refuzate de Google pentru limită, din api_usage. */
export async function usedToday(supabase: Supabase, at: Date = new Date()): Promise<{ used: number; refused: number }> {
  const { data, error } = await supabase.from('api_usage').select('kind, operations').eq('day', pacificDay(at))
  if (error) throw new Error(`api_usage: ${error.message}`)
  let used = 0
  let refused = 0
  for (const r of data ?? []) {
    if (COUNTED_KINDS.includes(String(r.kind))) used += Number(r.operations) || 0
    else if (r.kind === 'refused') refused += Number(r.operations) || 0
  }
  return { used, refused }
}

export type Room = {
  ok: boolean
  /** Operațiile de azi și cât se mai poate trimite fără să se atingă rezerva. */
  used: number
  left: number
  limit: number
  /** Când reface Google limita (ISO). */
  resetAt: string
}

/**
 * Mai încap azi `needed` operații? Nu, dacă ar atinge rezerva sau dacă Google a refuzat azi deja o cerere
 * pentru limită (contorul nostru poate rămâne în urmă: o cerere numărată la Google, dar pierdută la noi).
 * Dacă baza nu răspunde, cererea merge mai departe: Google refuză el ce nu încape, iar refuzul nu creează nimic.
 */
export async function checkRoom(supabase: Supabase, needed: number, at: Date = new Date()): Promise<Room> {
  const resetAt = nextPacificMidnight(at).toISOString()
  try {
    const { used, refused } = await usedToday(supabase, at)
    const left = Math.max(0, DAILY_OPERATIONS - RESERVE_OPERATIONS - used)
    return { ok: refused === 0 && fits(used, needed), used, left, limit: DAILY_OPERATIONS, resetAt }
  } catch {
    return { ok: true, used: 0, left: DAILY_OPERATIONS - RESERVE_OPERATIONS, limit: DAILY_OPERATIONS, resetAt }
  }
}

/** O cerere mare care nu mai încape azi. `room.resetAt` spune când se poate încerca din nou. */
export class QuotaWait extends Error {
  constructor(public needed: number, public room: Room) {
    // i18n-ignore: mesaj tehnic pentru jurnalul serverului
    super(`google_ads_quota: ${needed} operations, ${room.left} left today`)
  }
}

/**
 * Pentru cererile mari (de la BIG_REQUEST operații): QuotaWait dacă nu încap azi cu rezerva neatinsă.
 * Cele mici trec mereu: citirile, pauzele, oprirea de siguranță.
 */
export async function ensureRoom(supabase: Supabase, needed: number, at: Date = new Date()): Promise<void> {
  if (needed < BIG_REQUEST) return
  const room = await checkRoom(supabase, needed, at)
  if (!room.ok) throw new QuotaWait(needed, room)
}

/** Orele întregi (cel puțin una) până când Google reface limita, pentru mesajul către om. */
export function hoursUntil(resetAt: string, at: Date = new Date()): number {
  return Math.max(1, Math.ceil((Date.parse(resetAt) - at.getTime()) / HOUR_MS))
}

/** Orele de așteptat după un refuz pentru limită: cât spune Google („Retry in 39521 seconds"), altfel până la miezul nopții în Pacific. */
export function retryHours(message: string, at: Date = new Date()): number {
  const seconds = /Retry in (\d+) seconds?/i.exec(message)?.[1]
  return seconds ? Math.max(1, Math.ceil((Number(seconds) * 1000) / HOUR_MS)) : hoursUntil(nextPacificMidnight(at).toISOString(), at)
}
