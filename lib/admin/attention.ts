import type { createAdminClient } from '@/lib/supabase/admin'
import { todayRo } from '@/lib/billing/schedule'
import { storedMessage } from '@/lib/i18n/stored'
import { usedToday, DAILY_OPERATIONS } from '@/lib/google/quota'
import { globalPilotPause } from './pilot-pause'

// =============================================
// „Necesită atenție": tot ce trebuie rezolvat, într-un singur loc, din stări
// pe care Hontrio le are deja (fără cifre Google, ca în politica de
// confidențialitate): magazine care nu mai răspund sau nu se mai
// sincronizează, accesul retras (magazin sau Google), contul Google Ads sau
// Merchant Center nealese, pilotul cu eroare, facturi restante, tichete fără
// răspuns, conturi suspendate sau fără magazin.
// Folosită de /admin/attention, de numărul din meniu și de cronul de alerte
// (o problemă nouă, critică sau de atenționat, pleacă pe e-mail).
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type Severity = 'critical' | 'warning' | 'info'
export type AttentionKind =
  | 'pilot_paused_all' | 'store_revoked' | 'store_unreachable' | 'store_stale' | 'google_revoked' | 'google_error'
  | 'no_ads_account' | 'no_merchant' | 'pilot_error' | 'invoice_overdue' | 'billing_suspended'
  | 'ticket_waiting' | 'account_suspended' | 'account_pilot_paused' | 'no_store' | 'app_error'
  | 'api_quota_high' | 'api_quota_critical' | 'api_quota_refused'

export type AttentionItem = {
  /** Unic și stabil (alertele țin minte ce au trimis după el). */
  key: string
  severity: Severity
  kind: AttentionKind
  user_id: string | null
  user_label: string | null
  store_label?: string | null
  /** De când este așa (cât se știe). */
  since: string | null
  /** Mesajul salvat (o cheie de traducere sau textul unei erori), când există. */
  detail?: string | null
  /** Câte (eșecuri la rând, ore de așteptare...), pentru text. */
  count?: number
  /** Unde se rezolvă, în panou. */
  href: string
}

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }

export async function attentionItems(supabase: Supabase, nowMs: number = Date.now()): Promise<AttentionItem[]> {
  const [pause, usersRes, storesRes, connRes, ticketsRes, overdueRes, errorsRes, quota] = await Promise.all([
    globalPilotPause(supabase),
    supabase.from('users').select('id, email, name, role, created_at, email_verified_at, suspended_at, suspended_reason, autopilot_paused_at, autopilot_paused_reason'),
    supabase.from('stores').select('id, user_id, platform, store_name, store_url, connection_status, last_sync_at, last_error, sync_failures, google_ads_customer_id, merchant_center_id, ads_sync_error, ads_synced_at, billing_suspended_at, created_at'),
    supabase.from('google_connections').select('user_id, status, last_error, updated_at'),
    supabase.from('tickets').select('id, user_id, subject, created_at').eq('status', 'open'),
    supabase.from('billing_statements').select('id, user_id, store_name, period, due_date').eq('status', 'invoiced').lt('due_date', todayRo()),
    // Erorile serverului încă nerezolvate, apărute în ultima zi (cele mai dese). Limita e largă cu rost: cu una
    // mică, o eroare ieșea din listă când alta o depășea la număr, iar alerta ei părea rezolvată, apoi nouă.
    supabase.from('error_events').select('fingerprint, route, message, count, last_seen_at').is('resolved_at', null)
      .gte('last_seen_at', new Date(nowMs - DAY).toISOString()).order('count', { ascending: false }).order('fingerprint').limit(50),
    usedToday(supabase, new Date(nowMs)).catch(() => null),
  ])
  for (const res of [usersRes, storesRes, connRes, ticketsRes, overdueRes]) if (res.error) throw new Error(res.error.message)

  const users = new Map((usersRes.data ?? []).map(u => [String(u.id), u]))
  const label = (userId: string | null) => {
    const u = userId ? users.get(userId) : null
    return u ? String(u.name || u.email) : null
  }
  const items: AttentionItem[] = []
  const account = (id: string) => `/admin/users/${id}`

  if (pause) {
    items.push({ key: 'pilot_paused_all', severity: 'critical', kind: 'pilot_paused_all', user_id: null, user_label: null, since: pause.at, detail: pause.reason, href: '/admin/health' })
  }

  const google = new Map((connRes.data ?? []).map(c => [String(c.user_id), c]))
  for (const c of connRes.data ?? []) {
    const uid = String(c.user_id)
    if (c.status === 'revoked') items.push({ key: `google_revoked:${uid}`, severity: 'critical', kind: 'google_revoked', user_id: uid, user_label: label(uid), since: c.updated_at as string | null, href: account(uid) })
    else if (c.status === 'error') items.push({ key: `google_error:${uid}`, severity: 'warning', kind: 'google_error', user_id: uid, user_label: label(uid), since: c.updated_at as string | null, detail: c.last_error as string | null, href: account(uid) })
  }

  const withStore = new Set<string>()
  for (const s of storesRes.data ?? []) {
    const uid = String(s.user_id)
    withStore.add(uid)
    if (users.get(uid)?.suspended_at) continue
    const sid = String(s.id)
    const storeLabel = String(s.store_name || s.store_url)
    const base = { user_id: uid, user_label: label(uid), store_label: storeLabel, href: account(uid) }
    const lastSync = s.last_sync_at ? Date.parse(String(s.last_sync_at)) : 0

    if (s.connection_status === 'revoked') {
      items.push({ ...base, key: `store_revoked:${sid}`, severity: 'critical', kind: 'store_revoked', since: s.last_sync_at as string | null, detail: s.last_error as string | null })
      continue
    }
    const failures = Number(s.sync_failures) || 0
    if (s.connection_status === 'error' || failures >= 3) {
      items.push({ ...base, key: `store_unreachable:${sid}`, severity: 'warning', kind: 'store_unreachable', since: s.last_sync_at as string | null, detail: s.last_error as string | null, count: failures })
    } else if (lastSync && nowMs - lastSync > DAY) {
      items.push({ ...base, key: `store_stale:${sid}`, severity: 'warning', kind: 'store_stale', since: s.last_sync_at as string | null, count: Math.floor((nowMs - lastSync) / HOUR) })
    }

    const conn = google.get(uid)
    if (conn?.status === 'active') {
      // Doar după o zi de la legare: omul poate fi chiar acum în pașii de început
      const settled = nowMs - Date.parse(String(s.created_at)) > DAY
      if (!s.google_ads_customer_id && settled) items.push({ ...base, key: `no_ads_account:${sid}`, severity: 'info', kind: 'no_ads_account', since: s.created_at as string | null })
      if (!s.merchant_center_id && settled) items.push({ ...base, key: `no_merchant:${sid}`, severity: 'info', kind: 'no_merchant', since: s.created_at as string | null })
      if (s.ads_sync_error) items.push({ ...base, key: `pilot_error:${sid}`, severity: 'warning', kind: 'pilot_error', since: s.ads_synced_at as string | null, detail: s.ads_sync_error as string | null })
    }
    if (s.billing_suspended_at) items.push({ ...base, key: `billing_suspended:${sid}`, severity: 'warning', kind: 'billing_suspended', since: s.billing_suspended_at as string | null })
  }

  for (const b of overdueRes.data ?? []) {
    const uid = b.user_id ? String(b.user_id) : null
    items.push({ key: `invoice_overdue:${b.id}`, severity: 'critical', kind: 'invoice_overdue', user_id: uid, user_label: label(uid), store_label: b.store_name as string | null, since: b.due_date as string | null, detail: b.period as string | null, href: '/admin/invoices' })
  }

  // Tichetele fără niciun răspuns: promisiunea este un răspuns în 24 de ore
  for (const tk of ticketsRes.data ?? []) {
    const uid = String(tk.user_id)
    const hours = Math.floor((nowMs - Date.parse(String(tk.created_at))) / HOUR)
    const severity: Severity = hours >= 24 ? 'critical' : hours >= 12 ? 'warning' : 'info'
    items.push({ key: `ticket_waiting:${tk.id}`, severity, kind: 'ticket_waiting', user_id: uid, user_label: label(uid), since: tk.created_at as string | null, detail: tk.subject as string | null, count: hours, href: `/admin/tickets?ticket=${tk.id}` })
  }

  for (const u of usersRes.data ?? []) {
    const uid = String(u.id)
    if (u.suspended_at) items.push({ key: `account_suspended:${uid}`, severity: 'info', kind: 'account_suspended', user_id: uid, user_label: label(uid), since: u.suspended_at as string | null, detail: u.suspended_reason as string | null, href: account(uid) })
    else if (u.autopilot_paused_at) items.push({ key: `account_pilot_paused:${uid}`, severity: 'info', kind: 'account_pilot_paused', user_id: uid, user_label: label(uid), since: u.autopilot_paused_at as string | null, detail: u.autopilot_paused_reason as string | null, href: account(uid) })
    else if (u.role !== 'admin' && u.email_verified_at && !withStore.has(uid) && nowMs - Date.parse(String(u.created_at)) > 3 * DAY) {
      items.push({ key: `no_store:${uid}`, severity: 'info', kind: 'no_store', user_id: uid, user_label: label(uid), since: u.created_at as string | null, href: account(uid) })
    }
  }

  for (const e of errorsRes.data ?? []) {
    items.push({ key: `app_error:${e.fingerprint}`, severity: 'warning', kind: 'app_error', user_id: null, user_label: null,
      store_label: String(e.route), since: e.last_seen_at as string | null, detail: String(e.message), count: Number(e.count), href: '/admin/errors' })
  }

  // Limita zilnică Google Ads API, comună pentru toți clienții (lib/google/quota.ts). Pragurile se adună: la 90%
  // rămâne și cea de 70%, ca trecerea la critic să nu trimită o „rezolvare" falsă. Toate se rezolvă când Google
  // reface limita, la miezul nopții în Pacific.
  if (quota) {
    const percent = Math.floor((quota.used / DAILY_OPERATIONS) * 100)
    const base = { user_id: null, user_label: null, since: null, detail: storedMessage('admin.att_api_quota_detail', { used: quota.used, limit: DAILY_OPERATIONS }), count: percent, href: '/admin/costs' }
    if (percent >= 70) items.push({ ...base, key: 'api_quota_high', severity: 'warning', kind: 'api_quota_high' })
    if (percent >= 90) items.push({ ...base, key: 'api_quota_critical', severity: 'critical', kind: 'api_quota_critical' })
    if (quota.refused > 0) items.push({ ...base, key: 'api_quota_refused', severity: 'critical', kind: 'api_quota_refused' })
  }

  return items.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (Date.parse(a.since ?? '') || 0) - (Date.parse(b.since ?? '') || 0))
}
