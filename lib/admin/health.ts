import type { createAdminClient } from '@/lib/supabase/admin'
import { COMMERCE_PLATFORMS } from '@/lib/commerce/sync'
import type { CronName } from './job-runs'

// =============================================
// Starea sistemului: baza de date (și cât de repede răspunde), cheile Google,
// trimiterea e-mailurilor și cele cinci cronuri, după ultima lor trecere
// (cron_heartbeats). Până la prima trecere scrisă, sincronizarea și pilotul se
// judecă după magazine (cea mai nouă sincronizare sau trecere), iar celelalte
// cronuri apar „fără trecere încă" (nu sunt o problemă).
// Folosită de /api/admin/health și de cronul de alerte (/api/cron/watchdog).
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type CheckId = 'database' | 'google_oauth' | 'email' | 'commerce_sync' | 'ads_sync' | 'retention' | 'billing' | 'watchdog'
export type Check = {
  id: CheckId
  ok: boolean
  latency?: number
  last_at?: string | null
  /** Nimic de făcut (de ex. niciun cont Google) sau nicio trecere încă: nu este o problemă. */
  idle?: boolean
  /** Ultima trecere a cronului s-a oprit cu o eroare. */
  failed?: boolean
  /** E-mailurile, local: apar în consola serverului. */
  local?: boolean
}

const TIMEOUT_MS = 5000
// Cât poate lipsi o trecere până devine problemă (programul din vercel.json, cu rezervă)
const STALE_MS: Record<CronName, number> = {
  'commerce-sync': 60 * 60 * 1000,
  'ads-sync': 150 * 60 * 1000,
  retention: 26 * 60 * 60 * 1000,
  billing: 26 * 60 * 60 * 1000,
  watchdog: 60 * 60 * 1000,
}
const CRON_CHECK: Record<CronName, CheckId> = {
  'commerce-sync': 'commerce_sync', 'ads-sync': 'ads_sync', retention: 'retention', billing: 'billing', watchdog: 'watchdog',
}
// Fără trecere scrisă: pilotul trece pe un magazin după 20 de ore (~21 cu un singur magazin)
const ADS_STALE_STORES_MS = 25 * 60 * 60 * 1000

function withTimeout<T>(work: PromiseLike<T>): Promise<T> {
  return Promise.race([
    Promise.resolve(work),
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS)),
  ])
}

const fresh = (iso: string | null, staleMs: number) => !!iso && Date.now() - Date.parse(iso) < staleMs

async function database(supabase: Supabase): Promise<Check> {
  const start = Date.now()
  try {
    const { error } = await withTimeout(supabase.from('users').select('id').limit(1))
    if (error) throw new Error(error.message)
    return { id: 'database', ok: true, latency: Date.now() - start }
  } catch {
    return { id: 'database', ok: false, latency: Date.now() - start }
  }
}

/** Fără trecere scrisă: cea mai nouă trecere a pilotului pe magazinele cu Google conectat. */
async function adsFromStores(supabase: Supabase): Promise<Check> {
  const { data: connections, error: eConn } = await withTimeout(supabase.from('google_connections').select('user_id').eq('status', 'active'))
  if (eConn) throw new Error(eConn.message)
  const users = (connections ?? []).map(c => c.user_id as string)
  if (!users.length) return { id: 'ads_sync', ok: true, idle: true, last_at: null }
  const { data: newest, error } = await withTimeout(supabase.from('stores').select('ads_synced_at')
    .in('user_id', users).in('platform', [...COMMERCE_PLATFORMS])
    .order('ads_synced_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle())
  if (error) throw new Error(error.message)
  const last = (newest?.ads_synced_at as string | null) ?? null
  if (!newest) return { id: 'ads_sync', ok: true, idle: true, last_at: null }
  return { id: 'ads_sync', ok: fresh(last, ADS_STALE_STORES_MS), last_at: last }
}

/** Fără trecere scrisă: cea mai nouă sincronizare reușită a unui magazin. */
async function commerceFromStores(supabase: Supabase): Promise<Check> {
  const { data: newest, error } = await withTimeout(supabase.from('stores').select('last_sync_at')
    .in('platform', [...COMMERCE_PLATFORMS]).or('connection_status.is.null,connection_status.neq.revoked')
    .order('last_sync_at', { ascending: false, nullsFirst: false }).limit(1).maybeSingle())
  if (error) throw new Error(error.message)
  if (!newest) return { id: 'commerce_sync', ok: true, idle: true, last_at: null }
  const last = (newest.last_sync_at as string | null) ?? null
  return { id: 'commerce_sync', ok: fresh(last, STALE_MS['commerce-sync']), last_at: last }
}

export async function healthChecks(supabase: Supabase): Promise<Check[]> {
  const checks: Check[] = [
    await database(supabase),
    { id: 'google_oauth', ok: !!(process.env.GOOGLE_ADS_CLIENT_ID && process.env.GOOGLE_ADS_CLIENT_SECRET) },
    process.env.RESEND_API_KEY ? { id: 'email', ok: true }
      : process.env.NODE_ENV !== 'production' ? { id: 'email', ok: true, local: true } : { id: 'email', ok: false },
  ]

  let beats = new Map<string, { finished_at: string | null; ok: boolean | null }>()
  try {
    const { data, error } = await withTimeout(supabase.from('cron_heartbeats').select('name, finished_at, ok'))
    if (error) throw new Error(error.message)
    beats = new Map((data ?? []).map(b => [String(b.name), { finished_at: (b.finished_at as string | null) ?? null, ok: (b.ok as boolean | null) ?? null }]))
  } catch {
    // Trecerile nu se pot citi: cronurile se judecă după magazine (mai jos), iar celelalte rămân necunoscute
  }

  for (const name of Object.keys(STALE_MS) as CronName[]) {
    const id = CRON_CHECK[name]
    const beat = beats.get(name)
    if (beat?.finished_at) {
      const failed = beat.ok === false
      checks.push({ id, ok: fresh(beat.finished_at, STALE_MS[name]) && !failed, last_at: beat.finished_at, failed })
      continue
    }
    try {
      if (name === 'commerce-sync') checks.push(await commerceFromStores(supabase))
      else if (name === 'ads-sync') checks.push(await adsFromStores(supabase))
      else checks.push({ id, ok: true, idle: true, last_at: null })
    } catch {
      // Starea nu se poate afla: este o problemă
      checks.push({ id, ok: false, last_at: null })
    }
  }
  return checks
}
