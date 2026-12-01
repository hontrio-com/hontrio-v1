import type { createAdminClient } from '@/lib/supabase/admin'
import { emailWrapper, escHtml, sendEmail } from '@/lib/email'
import { accountLocale } from '@/lib/auth/account'
import { logError } from '@/lib/logger'
import { parseAudience, textFor, type Audience, type BroadcastRow, type Recipient } from './broadcast-rules'
export * from './broadcast-rules'

// =============================================
// Anunțurile echipei: către toți sau către o parte (după ce au legat, după
// platformă, după limbă), în română și engleză (fiecare om îl primește în
// limba lui; fără engleză, primește româna), în aplicație și, la cerere, pe
// e-mail (doar celor care primesc e-mailuri). Acum sau la o oră aleasă (cronul
// de alerte le trimite pe cele programate). Un anunț trimis se poate retrage
// din aplicație (e-mailurile au plecat deja).
// Conturile suspendate nu primesc nimic.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

// Resend primește cel mult 2 cereri pe secundă: e-mailurile pleacă unul câte unul, cu o pauză
const EMAIL_GAP_MS = 550

/** Cine primește anunțul: conturile confirmate și nesuspendate care se potrivesc cu publicul ales. */
export async function resolveAudience(supabase: Supabase, audience: Audience): Promise<Recipient[]> {
  const [usersRes, storesRes, googleRes, liveRes] = await Promise.all([
    supabase.from('users').select('id, email, role, ui_locale, preferences, email_verified_at, suspended_at'),
    supabase.from('stores').select('user_id, platform'),
    audience.segment === 'google' ? supabase.from('google_connections').select('user_id').eq('status', 'active') : Promise.resolve({ data: [], error: null }),
    audience.segment === 'campaigns' ? supabase.from('ad_campaigns').select('user_id').eq('status', 'active').not('google_campaign_id', 'is', null) : Promise.resolve({ data: [], error: null }),
  ])
  for (const r of [usersRes, storesRes, googleRes, liveRes]) if (r.error) throw new Error(r.error.message)

  const storesOf = new Map<string, Set<string>>()
  for (const s of storesRes.data ?? []) {
    const set = storesOf.get(String(s.user_id)) ?? new Set<string>()
    set.add(String(s.platform))
    storesOf.set(String(s.user_id), set)
  }
  const google = new Set((googleRes.data ?? []).map(r => String((r as { user_id: unknown }).user_id)))
  const live = new Set((liveRes.data ?? []).map(r => String((r as { user_id: unknown }).user_id)))

  return (usersRes.data ?? []).filter(u => {
    const id = String(u.id)
    if (!u.email_verified_at || u.suspended_at) return false
    const own = storesOf.get(id)
    if (audience.segment === 'admins' && u.role !== 'admin') return false
    if (audience.segment === 'store' && !own?.size) return false
    if (audience.segment === 'no_store' && own?.size) return false
    if (audience.segment === 'google' && !google.has(id)) return false
    if (audience.segment === 'campaigns' && !live.has(id)) return false
    if (audience.platforms.length && !audience.platforms.some(p => own?.has(p))) return false
    const locale = accountLocale(u.ui_locale)
    return audience.locale === 'all' || audience.locale === locale
  }).map(u => ({
    id: String(u.id), email: String(u.email), locale: accountLocale(u.ui_locale),
    // Cine a oprit e-mailurile din Setări › Preferințe nu le primește nici pe acestea
    emails: (u.preferences as { emailNotifications?: boolean } | null)?.emailNotifications !== false,
  }))
}

/** Notificările în aplicație și, la cerere, e-mailurile. Întoarce câți l-au primit și câte e-mailuri au plecat. */
export async function deliver(supabase: Supabase, b: BroadcastRow, recipients: Recipient[], createdBy: string | null): Promise<{ recipients: number; emails: number }> {
  const rows = recipients.map(r => {
    const text = textFor(b, r.locale)
    return { user_id: r.id, title: text.title, message: text.message, type: b.kind, is_global: false, is_read: false, created_by: createdBy, broadcast_id: b.id }
  })
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await supabase.from('notifications').insert(rows.slice(i, i + 500))
    if (error) throw new Error(error.message)
  }
  let emails = 0
  if (b.send_email) {
    for (const r of recipients.filter(x => x.emails)) {
      const text = textFor(b, r.locale)
      const html = `<h1 style="font-size:20px;font-weight:600;color:#171717;margin:0 0 12px">${escHtml(text.title)}</h1>
        <p style="font-size:14px;color:#525252;margin:0;line-height:1.7;white-space:pre-wrap">${escHtml(text.message)}</p>`
      if (await sendEmail({ to: r.email, subject: text.title, html: emailWrapper(html, r.locale), kind: 'broadcast', userId: r.id })) emails++
      await new Promise(resolve => setTimeout(resolve, EMAIL_GAP_MS))
    }
  }
  return { recipients: rows.length, emails }
}

const COLUMNS = 'id, kind, title_ro, message_ro, title_en, message_en, audience, send_email, status, scheduled_at, sent_at, recipients, emails_sent, created_by, created_by_email, created_at'

/** Trimite un anunț salvat (acum, sau când îi vine ora). Starea „sending” îl ferește de o a doua trimitere. */
export async function sendBroadcast(supabase: Supabase, id: string): Promise<{ recipients: number; emails: number } | null> {
  const { data: claimed } = await supabase.from('admin_broadcasts').update({ status: 'sending' })
    .eq('id', id).in('status', ['scheduled']).select(COLUMNS).maybeSingle()
  if (!claimed) return null
  const b = { ...claimed, audience: parseAudience(claimed.audience) } as BroadcastRow & { created_by: string | null }
  try {
    const recipients = await resolveAudience(supabase, b.audience)
    const result = await deliver(supabase, b, recipients, b.created_by)
    await supabase.from('admin_broadcasts').update({ status: 'sent', sent_at: new Date().toISOString(), recipients: result.recipients, emails_sent: result.emails, error: null }).eq('id', id)
    return result
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('admin/broadcasts', 'Anunțul nu a plecat', { id, error: message })
    await supabase.from('admin_broadcasts').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', id)
    return null
  }
}

/** Anunțurile programate a căror oră a venit (din cronul de alerte). Întoarce câte au plecat. */
export async function dispatchBroadcasts(supabase: Supabase): Promise<number> {
  const { data: due } = await supabase.from('admin_broadcasts').select('id')
    .eq('status', 'scheduled').lte('scheduled_at', new Date().toISOString()).order('scheduled_at').limit(5)
  let sent = 0
  for (const b of due ?? []) if (await sendBroadcast(supabase, String(b.id))) sent++
  return sent
}
