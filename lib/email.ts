import { tFor } from '@/lib/i18n/server'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Locale } from '@/lib/i18n/config'

// Șabloanele primesc limba destinatarului și își iau textele din secțiunea
// `email` a dicționarului (subiect, corp, butoane, subsol).
// ⚠ În e-mailurile de cont nu intră nimic scris de vizitator (nici numele):
// înscrierea e publică, iar un text ales de altcineva ar ajunge în inboxul
// oricui, trimis de pe adresa Hontrio.

export function escHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const RESEND_API_KEY = process.env.RESEND_API_KEY || ''
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'noreply@hontrio.com'
const APP_URL = process.env.NEXTAUTH_URL || 'https://hontrio.com'

type EmailPayload = {
  to: string
  subject: string
  html: string
  /** Ce fel de e-mail (pentru jurnalul e-mailurilor din panoul de administrare). */
  kind?: string
  /** Contul destinatarului, când se știe. */
  userId?: string | null
}

/**
 * Fiecare e-mail intră în email_log: cui, ce, cu ce rezultat și id-ul de la Resend (cu el, panoul
 * de administrare întreabă mai târziu dacă a ajuns). Un jurnal care nu se scrie nu oprește nimic.
 */
async function logEmail(row: { to: string; subject: string; kind: string; userId: string | null; status: string; providerId?: string | null; error?: string | null }) {
  try {
    const { error } = await createAdminClient().from('email_log').insert({
      to_email: row.to.slice(0, 320), subject: row.subject.slice(0, 300), kind: row.kind.slice(0, 40), user_id: row.userId,
      status: row.status, provider_id: row.providerId ?? null, error: row.error ? row.error.slice(0, 500) : null,
    })
    if (error) console.error('[Email] Jurnalul e-mailurilor nu s-a scris:', error.message)
  } catch (err) {
    console.error('[Email] Jurnalul e-mailurilor a aruncat:', (err as Error).message)
  }
}

/** Un e-mail gata de trimis: subiectul și corpul, în limba destinatarului. */
export type EmailContent = {
  subject: string
  html: string
}

export async function sendEmail({ to, subject, html, kind = 'other', userId = null }: EmailPayload): Promise<boolean> {
  if (!RESEND_API_KEY) {
    if (process.env.NODE_ENV !== 'production') {
      // Local, fără furnizor de e-mail: linkurile (confirmare, resetare) apar în consola
      // serverului, ca fluxurile de cont să poată fi încercate cap-coadă
      const links = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1].replace(/&amp;/g, '&')).filter(h => h.startsWith('http'))
      await logEmail({ to, subject, kind, userId, status: 'local' })
      console.info(`[Email · dev] către ${to} · „${subject}”${links.length ? `\n  ${[...new Set(links)].join('\n  ')}` : ''}`)
      return true
    }
    console.warn('[Email] RESEND_API_KEY not set — email not sent')
    await logEmail({ to, subject, kind, userId, status: 'failed', error: 'RESEND_API_KEY lipsește' }) // i18n-ignore (jurnal tehnic)
    return false
  }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: FROM_EMAIL, to, subject, html }),
      signal: AbortSignal.timeout(15000),
    })
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300)
      console.error('[Email] Resend error:', res.status, detail)
      await logEmail({ to, subject, kind, userId, status: 'failed', error: `${res.status} ${detail}` })
      return false
    }
    const sent = await res.json().catch(() => null) as { id?: string } | null
    await logEmail({ to, subject, kind, userId, status: 'sent', providerId: sent?.id ?? null })
    return true
  } catch (err) {
    console.error('[Email] sendEmail error:', (err as Error).message)
    await logEmail({ to, subject, kind, userId, status: 'failed', error: (err as Error).message })
    return false
  }
}

// ─── Email wrapper template ──────────────────────────────────────────────────

export function emailWrapper(content: string, locale: Locale): string {
  const t = tFor(locale)
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f5f5f5;margin:0;padding:24px">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e5e5">
    <!-- Header -->
    <div style="padding:32px 32px 0;text-align:center">
      <img src="${APP_URL}/logo-black.png" alt="Hontrio" height="28" style="display:inline-block" />
    </div>
    <!-- Content -->
    <div style="padding:32px">${content}</div>
    <!-- Footer -->
    <div style="padding:20px 32px;border-top:1px solid #f0f0f0;text-align:center">
      <p style="margin:0;font-size:11px;color:#a3a3a3">Hontrio &mdash; ${t('email.footer_tagline')}</p>
      <p style="margin:4px 0 0;font-size:11px;color:#a3a3a3"><a href="${APP_URL}" style="color:#a3a3a3">hontrio.com</a></p>
    </div>
  </div>
</body></html>`
}

// ─── Bucățile comune ─────────────────────────────────────────────────────────

const title = (text: string) => `<h1 style="font-size:22px;font-weight:600;color:#171717;margin:0 0 8px;text-align:center">${text}</h1>`
const intro = (text: string) => `<p style="font-size:14px;color:#737373;text-align:center;margin:0 0 24px;line-height:1.6">${text}</p>`
const small = (text: string, last = false) => `<p style="font-size:12px;color:#a3a3a3;text-align:center;margin:0 0 ${last ? 0 : 4}px">${text}</p>`
const button = (href: string, label: string) => `<div style="text-align:center;margin-bottom:24px">
      <a href="${escHtml(href)}" style="display:inline-block;background:#171717;color:#ffffff;font-size:14px;font-weight:500;padding:12px 32px;border-radius:8px;text-decoration:none">${label}</a>
    </div>`
const directLink = (label: string, href: string) => `<div style="margin-top:20px;padding:12px;background:#fafafa;border-radius:6px">
      <p style="font-size:11px;color:#a3a3a3;margin:0;word-break:break-all">${label} ${escHtml(href)}</p>
    </div>`

// ─── Confirmarea adresei (după înscriere) ────────────────────────────────────

export function buildVerifyEmail(verifyUrl: string, locale: Locale): EmailContent {
  const t = tFor(locale)
  const html = emailWrapper(`
    ${title(t('email.verify_title'))}
    ${intro(t('email.verify_intro'))}
    ${button(verifyUrl, t('email.verify_cta'))}
    ${small(t('email.verify_expires'))}
    ${small(t('email.verify_ignore'), true)}
    ${directLink(t('email.reset_direct_link'), verifyUrl)}
  `, locale)
  return { subject: t('email.verify_subject'), html }
}

// ─── Cineva a încercat să se înscrie cu o adresă care are deja cont ──────────

export function buildAccountExistsEmail(locale: Locale): EmailContent {
  const t = tFor(locale)
  const html = emailWrapper(`
    ${title(t('email.exists_title'))}
    ${intro(t('email.exists_intro'))}
    ${button(`${APP_URL}/login`, t('email.exists_cta'))}
    ${small(t('email.exists_forgot', { url: escHtml(`${APP_URL}/forgot-password`) }))}
    ${small(t('email.exists_ignore'), true)}
  `, locale)
  return { subject: t('email.exists_subject'), html }
}

// ─── Bun venit (după confirmarea adresei) ────────────────────────────────────

export function buildWelcomeEmail(locale: Locale): EmailContent {
  const t = tFor(locale)
  const html = emailWrapper(`
    ${title(t('email.welcome_title'))}
    ${intro(t('email.welcome_intro'))}
    <div style="background:#fafafa;border-radius:8px;padding:16px;margin-bottom:24px">
      <p style="font-size:13px;color:#525252;margin:0 0 12px;font-weight:600">${t('email.welcome_next_title')}</p>
      <p style="font-size:13px;color:#737373;margin:0 0 6px">1. ${t('email.welcome_step_store')}</p>
      <p style="font-size:13px;color:#737373;margin:0 0 6px">2. ${t('email.welcome_step_google')}</p>
      <p style="font-size:13px;color:#737373;margin:0 0 6px">3. ${t('email.welcome_step_tracking')}</p>
      <p style="font-size:13px;color:#737373;margin:0">4. ${t('email.welcome_step_launch')}</p>
    </div>
    ${button(`${APP_URL}/dashboard`, t('email.welcome_cta'))}
  `, locale)
  return { subject: t('email.welcome_subject'), html }
}

// ─── Resetarea parolei ───────────────────────────────────────────────────────

export function buildResetEmail(resetUrl: string, locale: Locale): EmailContent {
  const t = tFor(locale)
  const html = emailWrapper(`
    ${title(t('email.reset_title'))}
    ${intro(t('email.reset_intro'))}
    ${button(resetUrl, t('email.reset_cta'))}
    ${small(t('email.reset_expires'))}
    ${small(t('email.reset_ignore'), true)}
    ${directLink(t('email.reset_direct_link'), resetUrl)}
  `, locale)
  return { subject: t('email.reset_subject'), html }
}
