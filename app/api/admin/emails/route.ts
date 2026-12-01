import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { logAdminAction } from '@/lib/admin/audit'

// =============================================
// /api/admin/emails — jurnalul e-mailurilor trimise de platformă (email_log).
// GET ?page=&q=&kind=&status=: cele mai noi primele, câte 50 pe pagină; căutarea
//   după destinatar sau subiect.
// POST { action: 'check', ids }: starea de la Resend (livrat, respins, marcat ca
//   spam, deschis...) pentru cel mult 20 de e-mailuri, unul câte unul (Resend
//   primește 2 cereri pe secundă).
// =============================================

const ROUTE = '/api/admin/emails'
const PER_PAGE = 50
const KNOWN = ['sent', 'failed', 'local', 'queued', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'opened', 'clicked']

async function admin() {
  const session = await getServerSession(authOptions)
  return session?.user?.id && session.user.role === 'admin' ? session.user : null
}

export async function GET(request: Request) {
  const t = await getT()
  if (!(await admin())) return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const url = new URL(request.url)
  const page = Math.max(1, Math.min(1000, Number(url.searchParams.get('page')) || 1))
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80).replace(/[^\p{L}\p{N}@._ -]/gu, '')
  const kind = (url.searchParams.get('kind') ?? '').replace(/[^a-z_]/g, '').slice(0, 40)
  const status = url.searchParams.get('status') ?? ''
  let query = createAdminClient().from('email_log').select('id, user_id, to_email, kind, subject, provider_id, status, error, created_at, checked_at', { count: 'exact' })
  if (q) query = query.or(`to_email.ilike.%${q}%,subject.ilike.%${q}%`)
  if (kind) query = query.eq('kind', kind)
  if (KNOWN.includes(status)) query = query.eq('status', status)
  const from = (page - 1) * PER_PAGE
  const { data, count, error } = await query.order('created_at', { ascending: false }).range(from, from + PER_PAGE - 1)
  if (error) {
    logApiError(ROUTE, 500, 'Jurnalul e-mailurilor nu s-a putut citi', { error: error.message })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
  return NextResponse.json({ emails: data ?? [], total: count ?? 0, page, perPage: PER_PAGE, resend: !!process.env.RESEND_API_KEY })
}

export async function POST(request: Request) {
  const t = await getT()
  const user = await admin()
  if (!user) return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const key = process.env.RESEND_API_KEY
  if (!key) return NextResponse.json({ error: t('admin.emails_no_resend') }, { status: 400 })
  const body = await request.json().catch(() => null) as { action?: unknown; ids?: unknown } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === 'string').slice(0, 20) : []
  if (body?.action !== 'check' || !ids.length) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })

  const supabase = createAdminClient()
  const { data: rows } = await supabase.from('email_log').select('id, provider_id').in('id', ids).not('provider_id', 'is', null)
  let checked = 0
  for (const row of rows ?? []) {
    try {
      const res = await fetch(`https://api.resend.com/emails/${encodeURIComponent(String(row.provider_id))}`, {
        headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000),
      })
      if (res.ok) {
        const info = await res.json().catch(() => null) as { last_event?: string } | null
        const status = info?.last_event && KNOWN.includes(info.last_event) ? info.last_event : 'sent'
        await supabase.from('email_log').update({ status, checked_at: new Date().toISOString() }).eq('id', row.id)
        checked++
      }
    } catch (err) {
      logApiError(ROUTE, 502, 'Starea unui e-mail nu s-a putut afla', { id: row.id, error: err instanceof Error ? err.message : String(err) })
    }
    await new Promise(resolve => setTimeout(resolve, 550))
  }
  await logAdminAction({ id: user.id, email: user.email }, 'email_status_check', { details: { recipients: checked } })
  return NextResponse.json({ ok: true, checked })
}
