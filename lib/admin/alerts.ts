import { createAdminClient } from '@/lib/supabase/admin'
import { emailWrapper, escHtml, sendEmail } from '@/lib/email'
import { tFor } from '@/lib/i18n/server'
import { accountLocale } from '@/lib/auth/account'
import { translateStored } from '@/lib/i18n/stored'
import { logError } from '@/lib/logger'
import { attentionItems, type AttentionItem } from './attention'
import { healthChecks } from './health'

// =============================================
// Alertele pe e-mail pentru administratori.
// - Cronul de alerte (la 15 minute): problemele de sistem (un cron oprit,
//   baza de date, cheile) și ce necesită atenție, critic sau de atenționat.
//   Fiecare problemă pleacă o dată când apare, apoi cel mult o dată pe zi cât
//   rămâne, iar când se rezolvă vine vestea (admin_alerts ține minte).
// - Imediat: un tichet nou sau un răspuns nou al clientului (promisiunea este
//   un răspuns în 24 de ore).
// =============================================

type Supabase = ReturnType<typeof createAdminClient>
type Problem = { key: string; severity: 'critical' | 'warning'; title: string; detail: string | null }

const APP_URL = process.env.NEXTAUTH_URL || 'https://app.hontrio.com'
const REMIND_MS = 24 * 60 * 60 * 1000

/** Administratorii, cu limba lor (alertele le scrie fiecăruia în limba lui). */
async function admins(supabase: Supabase): Promise<{ id: string; email: string; locale: ReturnType<typeof accountLocale> }[]> {
  const { data } = await supabase.from('users').select('id, email, ui_locale').eq('role', 'admin')
  return (data ?? []).map(a => ({ id: String(a.id), email: String(a.email), locale: accountLocale(a.ui_locale) }))
}

/** Problemele de acum: din starea sistemului și din „Necesită atenție” (fără cele doar de știut). */
async function currentProblems(supabase: Supabase): Promise<{ health: string[]; items: AttentionItem[] }> {
  const [checks, items] = await Promise.all([healthChecks(supabase), attentionItems(supabase)])
  // Cronul de alerte nu se raportează pe sine (dacă rulează, merge)
  return { health: checks.filter(c => !c.ok && c.id !== 'watchdog').map(c => c.id), items: items.filter(i => i.severity !== 'info') }
}

function itemsHtml(list: Problem[]): string {
  return list.map(p => `<li style="margin:0 0 10px;font-size:14px;color:#171717;line-height:1.5">
      <span style="display:inline-block;width:8px;height:8px;border-radius:4px;margin-right:6px;background:${p.severity === 'critical' ? '#dc2626' : '#d97706'}"></span>${escHtml(p.title)}
      ${p.detail ? `<br><span style="font-size:12.5px;color:#737373">${escHtml(p.detail)}</span>` : ''}
    </li>`).join('')
}

/**
 * Trecerea cronului de alerte: compară problemele de acum cu cele ținute minte și trimite un singur e-mail
 * fiecărui administrator (noile, cele care durează de o zi, cele rezolvate). `dryRun`: doar socotește.
 */
export async function runAlerts(supabase: Supabase, opts: { dryRun?: boolean } = {}): Promise<{ fresh: number; reminders: number; resolved: number; sent: number }> {
  const now = new Date()
  const nowIso = now.toISOString()
  const { health, items } = await currentProblems(supabase)
  const { data: known } = await supabase.from('admin_alerts').select('key, first_seen_at, last_sent_at, resolved_at, severity, title')
  const memory = new Map((known ?? []).map(k => [String(k.key), k]))

  const current = new Map<string, { severity: 'critical' | 'warning'; item?: AttentionItem; check?: string }>()
  for (const id of health) current.set(`health:${id}`, { severity: 'critical', check: id })
  for (const i of items) current.set(i.key, { severity: i.severity as 'critical' | 'warning', item: i })

  const fresh: string[] = []
  const reminders: string[] = []
  for (const [key] of current) {
    const seen = memory.get(key)
    // Fără oră de trimitere = e-mailul ei nu a plecat încă: rămâne „nouă” până pleacă
    if (!seen || seen.resolved_at || !seen.last_sent_at) fresh.push(key)
    else if (now.getTime() - Date.parse(String(seen.last_sent_at)) > REMIND_MS) reminders.push(key)
  }
  const resolved = [...memory.values()].filter(k => !k.resolved_at && !current.has(String(k.key))).map(k => k)

  if (opts.dryRun) return { fresh: fresh.length, reminders: reminders.length, resolved: resolved.length, sent: 0 }

  // Ce se ține minte: problemele de acum. Ora trimiterii se scrie abia după ce e-mailul a plecat (mai jos):
  // una nouă rămâne fără oră, una veche își păstrează ora, așa că trecerea următoare le trimite din nou.
  // Toate rândurile au aceleași câmpuri: la scrierea în bloc, un câmp lipsă ar deveni NULL
  const rows = [...current].map(([key, p]) => {
    const seen = memory.get(key)
    return {
      key, severity: p.severity, title: p.item?.kind ?? `health_${p.check}`, detail: p.item?.detail ?? null,
      first_seen_at: seen && !seen.resolved_at ? String(seen.first_seen_at) : nowIso, last_seen_at: nowIso,
      last_sent_at: fresh.includes(key) ? null : (seen?.last_sent_at as string | null | undefined) ?? null, resolved_at: null,
    }
  })
  if (rows.length) {
    const { error } = await supabase.from('admin_alerts').upsert(rows, { onConflict: 'key' })
    if (error) logError('admin/alerts', 'Alertele nu s-au putut ține minte', { error: error.message })
  }
  if (!fresh.length && !reminders.length && !resolved.length) return { fresh: 0, reminders: 0, resolved: 0, sent: 0 }

  let sent = 0
  const recipients = await admins(supabase)
  for (const admin of recipients) {
    const t = tFor(admin.locale)
    const describe = (key: string): Problem => {
      const p = current.get(key)!
      if (p.check) return { key, severity: 'critical', title: t('admin.alert_health_down', { name: t(`admin.health_${p.check}`) }), detail: null }
      const i = p.item!
      const where = [i.user_label, i.store_label].filter(Boolean).join(' · ')
      const detail = [where, i.detail ? translateStored(t, i.detail) : null].filter(Boolean).join(' · ') || null
      return { key, severity: p.severity, title: t(`admin.att_kind_${i.kind}`, { count: i.count ?? 0 }), detail }
    }
    const resolvedTitle = (k: { title: unknown }) => {
      const kind = String(k.title)
      return kind.startsWith('health_') ? t(`admin.${kind}`) : t(`admin.att_kind_${kind}`, { count: 0 })
    }
    const sections = [
      fresh.length ? `<h2 style="font-size:15px;margin:0 0 12px;color:#171717">${escHtml(t('admin.alert_new', { count: fresh.length }))}</h2><ul style="padding:0;list-style:none;margin:0 0 20px">${itemsHtml(fresh.map(describe))}</ul>` : '',
      reminders.length ? `<h2 style="font-size:15px;margin:0 0 12px;color:#171717">${escHtml(t('admin.alert_still', { count: reminders.length }))}</h2><ul style="padding:0;list-style:none;margin:0 0 20px">${itemsHtml(reminders.map(describe))}</ul>` : '',
      resolved.length ? `<h2 style="font-size:15px;margin:0 0 12px;color:#171717">${escHtml(t('admin.alert_resolved', { count: resolved.length }))}</h2><ul style="padding:0;list-style:none;margin:0 0 20px">${resolved.map(r => `<li style="margin:0 0 8px;font-size:14px;color:#525252">✓ ${escHtml(resolvedTitle(r))}</li>`).join('')}</ul>` : '',
    ].join('')
    const button = `<div style="text-align:center;margin-top:8px"><a href="${escHtml(`${APP_URL}/admin/attention`)}" style="display:inline-block;background:#171717;color:#ffffff;font-size:14px;font-weight:500;padding:12px 28px;border-radius:8px;text-decoration:none">${escHtml(t('admin.alert_open'))}</a></div>`
    const subject = fresh.length ? t('admin.alert_subject_new', { count: fresh.length }) : reminders.length ? t('admin.alert_subject_still', { count: reminders.length }) : t('admin.alert_subject_resolved', { count: resolved.length })
    if (await sendEmail({ to: admin.email, subject, html: emailWrapper(sections + button, admin.locale), kind: 'admin_alert', userId: admin.id })) sent++
  }

  // Anunțat = a plecat cel puțin un e-mail (sau nu are cui să plece). Altfel nimic nu se bifează și trecerea
  // următoare, peste 15 minute, încearcă din nou cu aceleași probleme.
  if (recipients.length && !sent) {
    logError('admin/alerts', 'E-mailul de alertă nu a plecat către niciun administrator', { fresh: fresh.length, reminders: reminders.length, resolved: resolved.length })
    return { fresh: fresh.length, reminders: reminders.length, resolved: resolved.length, sent }
  }
  const announced = [...fresh, ...reminders]
  if (announced.length) {
    const { error } = await supabase.from('admin_alerts').update({ last_sent_at: nowIso }).in('key', announced)
    if (error) logError('admin/alerts', 'Ora trimiterii alertelor nu s-a putut scrie', { error: error.message })
  }
  if (resolved.length) {
    const { error } = await supabase.from('admin_alerts').update({ resolved_at: nowIso }).in('key', resolved.map(r => String(r.key)))
    if (error) logError('admin/alerts', 'Alertele rezolvate nu s-au putut bifa', { error: error.message })
  }
  return { fresh: fresh.length, reminders: reminders.length, resolved: resolved.length, sent }
}

/** Un tichet nou sau un răspuns nou de la client: e-mail imediat către administratori. */
export async function alertTicket(ticket: { id: string; subject: string; user_id: string }, kind: 'new' | 'reply'): Promise<void> {
  try {
    const supabase = createAdminClient()
    const { data: owner } = await supabase.from('users').select('email, name').eq('id', ticket.user_id).maybeSingle()
    const who = String(owner?.name || owner?.email || '')
    for (const admin of await admins(supabase)) {
      const t = tFor(admin.locale)
      const html = `<h1 style="font-size:20px;font-weight:600;color:#171717;margin:0 0 8px">${escHtml(t(kind === 'new' ? 'admin.alert_ticket_new' : 'admin.alert_ticket_reply', { name: who }))}</h1>
        <p style="font-size:14px;color:#525252;margin:0 0 20px;line-height:1.6">${escHtml(ticket.subject)}</p>
        <a href="${escHtml(`${APP_URL}/admin/tickets?ticket=${ticket.id}`)}" style="display:inline-block;background:#171717;color:#ffffff;font-size:14px;font-weight:500;padding:12px 28px;border-radius:8px;text-decoration:none">${escHtml(t('admin.alert_ticket_open'))}</a>`
      await sendEmail({ to: admin.email, subject: t(kind === 'new' ? 'admin.alert_ticket_new_subject' : 'admin.alert_ticket_reply_subject', { subject: ticket.subject.slice(0, 80) }), html: emailWrapper(html, admin.locale), kind: 'admin_ticket', userId: admin.id })
    }
  } catch (err) {
    logError('admin/alerts', 'Alerta pentru tichet nu a plecat', { ticketId: ticket.id, error: err instanceof Error ? err.message : String(err) })
  }
}
