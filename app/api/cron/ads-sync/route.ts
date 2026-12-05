import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { logError } from '@/lib/logger'
import { COMMERCE_PLATFORMS } from '@/lib/commerce/sync'
import { refreshToday, runAutopilot } from '@/lib/ads/autopilot'
import { safeEqual } from '@/lib/ads/schedule'
import { beat, logRun } from '@/lib/admin/job-runs'
import { cronHealth } from '@/lib/admin/cron-health'

// =============================================
// Cron (din oră în oră): pilotul, o dată pe zi pe fiecare magazin al
// oamenilor cu Google conectat — oprirea de siguranță întâi, apoi auditul
// contului, metricile, Merchant Center, produsele din campanii și bucla de
// optimizare. Fiecare oră ia magazinele netrecute de cel puțin 20 de ore,
// cele mai vechi primele. O trecere care n-a ajuns la capăt (timpul cronului,
// o eroare Google trecătoare) nu se socotește: magazinul revine la ora
// următoare, primul la rând.
// Câteva magazine trec deodată: o trecere mai mult așteaptă Google decât
// lucrează, deci timpul funcției se folosește de câteva ori mai bine.
// În timpul rămas, magazinele cu campanii pornite ale oamenilor care folosesc
// Hontrio acum primesc cifrele de azi (pe campanie și pe produs, două cereri la
// Google pe magazin), ca paginile să nu aștepte trecerea zilnică. Cine nu se
// uită nu are nevoie de ele din oră în oră: oprirea de siguranță judecă oricum
// doar zilele încheiate, din trecerea zilnică.
// =============================================

export const maxDuration = 300

const DUE_MS = 20 * 60 * 60 * 1000
const START_MARGIN_MS = 60_000
// Câte magazine trec deodată prin pilot
const CONCURRENCY = 3
// Omul „folosește Hontrio acum”: users.last_seen_at se scrie cel mult o dată pe oră
const ACTIVE_OWNER_MS = 2 * 60 * 60 * 1000

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || !safeEqual(request.headers.get('authorization') ?? '', `Bearer ${cronSecret}`)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) // i18n-ignore (răspuns pentru Vercel)
  }

  const startedAt = Date.now()
  const deadline = startedAt + 270_000
  const supabase = createAdminClient()
  const { data: connections, error: connError } = await supabase.from('google_connections').select('user_id').eq('status', 'active')
  if (connError) {
    logError('/api/cron/ads-sync', 'Nu am putut citi conexiunile Google', { error: connError.message })
    await beat('ads-sync', startedAt, false, 'db')
    return NextResponse.json({ error: 'db' }, { status: 500 })
  }
  // Conturile suspendate de echipă nu trec deloc prin pilot (nici citirile)
  const connected = (connections ?? []).map(c => c.user_id as string)
  const { data: suspended } = connected.length
    ? await supabase.from('users').select('id').in('id', connected).not('suspended_at', 'is', null)
    : { data: [] }
  const blocked = new Set((suspended ?? []).map(u => u.id as string))
  const users = connected.filter(id => !blocked.has(id))
  if (!users.length) {
    await beat('ads-sync', startedAt, true, '0 magazine') // i18n-ignore (rezumat tehnic)
    return NextResponse.json({ stores: 0, results: {} })
  }

  const due = new Date(Date.now() - DUE_MS).toISOString()
  const { data: stores, error } = await supabase.from('stores')
    .select('id, user_id')
    .in('user_id', users)
    .in('platform', [...COMMERCE_PLATFORMS])
    .or(`ads_synced_at.is.null,ads_synced_at.lt.${due}`)
    .order('ads_synced_at', { ascending: true, nullsFirst: true })
    .limit(50)
  if (error) {
    logError('/api/cron/ads-sync', 'Nu am putut citi magazinele', { error: error.message })
    await beat('ads-sync', startedAt, false, 'db')
    return NextResponse.json({ error: 'db' }, { status: 500 })
  }

  const results: Record<string, string> = {}
  const queue = [...(stores ?? [])]
  // Primul magazin al fiecărui lucrător: dacă nici el nu încape, trecerea lui se socotește făcută (deadline_full)
  const worker = async () => {
    let first = true
    for (let s = queue.shift(); s; s = queue.shift()) {
      if (Date.now() > deadline - START_MARGIN_MS) { results[s.id] = 'skipped_time'; continue }
      const runStart = Date.now()
      try {
        const r = await runAutopilot(s.id, { deadline: deadline - 30_000, first })
        results[s.id] = r.note
        await logRun({ kind: 'autopilot', storeId: s.id, userId: s.user_id as string, trigger: 'cron', startedAt: runStart, ok: r.ok, note: r.note })
      } catch (err) {
        // Un magazin cu probleme nu oprește restul; se reîncearcă la ora următoare
        logError('/api/cron/ads-sync', 'Pilotul a eșuat pe un magazin', { storeId: s.id, error: err instanceof Error ? err.message : String(err) })
        results[s.id] = 'error'
        await logRun({ kind: 'autopilot', storeId: s.id, userId: s.user_id as string, trigger: 'cron', startedAt: runStart, ok: false, error: err instanceof Error ? err.message : String(err) })
      }
      first = false
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker))
  // Bătaia cronului spune dacă trecerile au mers: un cron în care toate au picat nu e „în regulă”
  const health = () => cronHealth(Object.values(results),
    n => n === 'error' || n.startsWith('error ') || n === 'google_error' || n === 'plan_read',
    n => n === 'skipped_time' || n === 'locked')

  // Cifrele de azi: și pentru magazinele trecute acum (trecerea zilnică citește doar până ieri), cele necitite
  // de cel mai mult timp primele; doar pentru oamenii care folosesc Hontrio acum
  const today: Record<string, string> = {}
  const { data: active, error: activeError } = await supabase.from('users').select('id')
    .in('id', users).gte('last_seen_at', new Date(Date.now() - ACTIVE_OWNER_MS).toISOString())
  if (activeError) logError('/api/cron/ads-sync', 'Nu am putut citi cine folosește Hontrio acum', { error: activeError.message })
  const activeUsers = (active ?? []).map(u => u.id as string)
  if (!activeUsers.length) {
    await beat('ads-sync', startedAt, health().ok, health().summary)
    return NextResponse.json({ stores: (stores ?? []).length, results, today })
  }
  const { data: live, error: liveError } = await supabase.from('stores')
    .select('id, ad_campaigns!inner(id)')
    .in('user_id', activeUsers)
    .eq('ad_campaigns.status', 'active')
    .not('ad_campaigns.google_campaign_id', 'is', null)
    .order('ads_today_at', { ascending: true, nullsFirst: true })
    .limit(200)
  if (liveError) logError('/api/cron/ads-sync', 'Nu am putut citi magazinele cu campanii pornite', { error: liveError.message })
  for (const s of live ?? []) {
    if (Date.now() > deadline) { today[s.id] = 'skipped_time'; continue }
    try {
      today[s.id] = await refreshToday(s.id)
    } catch (err) {
      logError('/api/cron/ads-sync', 'Cifrele de azi nu s-au putut citi', { storeId: s.id, error: err instanceof Error ? err.message : String(err) })
      today[s.id] = 'error'
    }
  }
  await beat('ads-sync', startedAt, health().ok, health().summary)
  return NextResponse.json({ stores: (stores ?? []).length, results, today })
}
