import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { getClientIp } from '@/lib/security/rate-limit'
import { accountLocale } from '@/lib/auth/account'
import { logAdminAction } from '@/lib/admin/audit'
import { deliver, parseAudience, resolveAudience, sendBroadcast, type BroadcastRow } from '@/lib/admin/broadcasts'

// =============================================
// /api/admin/broadcast — anunțurile echipei (lib/admin/broadcasts.ts).
// GET: istoricul (ultimele 30), cu câți l-au primit și câți l-au citit.
// POST { action }:
//   preview { audience }                   câți îl primesc (și în ce limbă)
//   test { conținutul }                    doar administratorului care trimite
//   send { conținutul, audience, scheduled_at? }  acum sau la ora aleasă
//   cancel { id }                          un anunț programat, înainte să plece
//   withdraw { id }                        un anunț trimis dispare din aplicație
// Conținutul: kind, title_ro, message_ro, title_en?, message_en?, send_email.
// =============================================

export const maxDuration = 300

const ROUTE = '/api/admin/broadcast'
const KINDS = ['info', 'warning', 'success', 'error']

type Content = Pick<BroadcastRow, 'kind' | 'title_ro' | 'message_ro' | 'title_en' | 'message_en' | 'send_email'>

function parseContent(body: Record<string, unknown>): Content | null {
  const str = (k: string, max: number) => (typeof body[k] === 'string' ? (body[k] as string).trim().slice(0, max) : '')
  const content: Content = {
    kind: KINDS.includes(String(body.kind)) ? String(body.kind) : 'info',
    title_ro: str('title_ro', 120), message_ro: str('message_ro', 1000),
    title_en: str('title_en', 120) || null, message_en: str('message_en', 1000) || null,
    send_email: body.send_email === true,
  }
  if (!content.title_ro || !content.message_ro) return null
  // Engleza, dacă există, are și titlu, și mesaj
  if (!!content.title_en !== !!content.message_en) return null
  return content
}

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const supabase = createAdminClient()
  const { data, error } = await supabase.from('admin_broadcasts')
    .select('id, kind, title_ro, message_ro, title_en, message_en, audience, send_email, status, scheduled_at, sent_at, recipients, emails_sent, created_by_email, created_at, error')
    .order('created_at', { ascending: false }).limit(30)
  if (error) {
    logApiError(ROUTE, 500, 'Istoricul anunțurilor nu s-a putut citi', { error: error.message })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
  const ids = (data ?? []).map(b => b.id as string)
  const { data: reads } = ids.length ? await supabase.rpc('admin_broadcast_reads', { p_ids: ids }) : { data: [] }
  const readOf = new Map(((reads ?? []) as { broadcast_id: string; total: number; read: number }[]).map(r => [r.broadcast_id, r]))
  return NextResponse.json({
    broadcasts: (data ?? []).map(b => ({ ...b, audience: parseAudience(b.audience), delivered: Number(readOf.get(b.id as string)?.total ?? 0), read: Number(readOf.get(b.id as string)?.read ?? 0) })),
  })
}

export async function POST(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const admin = { id: session.user.id, email: session.user.email }
  const body = await request.json().catch(() => null) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
  const action = String(body.action ?? '')
  const supabase = createAdminClient()
  const ip = getClientIp(request)

  try {
    if (action === 'preview') {
      const recipients = await resolveAudience(supabase, parseAudience(body.audience))
      return NextResponse.json({
        count: recipients.length, ro: recipients.filter(r => r.locale === 'ro').length, en: recipients.filter(r => r.locale === 'en').length,
        emails: recipients.filter(r => r.emails).length,
      })
    }

    if (action === 'cancel' || action === 'withdraw') {
      const id = typeof body.id === 'string' ? body.id : ''
      const { data: b } = await supabase.from('admin_broadcasts').select('id, status, title_ro').eq('id', id).maybeSingle()
      if (!b) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
      if (action === 'cancel') {
        if (b.status !== 'scheduled') return NextResponse.json({ error: t('admin.bc_cannot_cancel') }, { status: 400 })
        await supabase.from('admin_broadcasts').update({ status: 'cancelled' }).eq('id', id).eq('status', 'scheduled')
        await logAdminAction(admin, 'broadcast_cancel', { details: { title: b.title_ro }, ip })
        return NextResponse.json({ ok: true, message: t('admin.bc_cancelled') })
      }
      if (b.status !== 'sent') return NextResponse.json({ error: t('admin.bc_cannot_withdraw') }, { status: 400 })
      const { error } = await supabase.from('notifications').delete().eq('broadcast_id', id)
      if (error) throw new Error(error.message)
      await supabase.from('admin_broadcasts').update({ status: 'withdrawn' }).eq('id', id)
      await logAdminAction(admin, 'broadcast_withdraw', { details: { title: b.title_ro }, ip })
      return NextResponse.json({ ok: true, message: t('admin.bc_withdrawn') })
    }

    const content = parseContent(body)
    if (!content) return NextResponse.json({ error: t('admin.bc_content_required') }, { status: 400 })

    if (action === 'test') {
      // Doar administratorul care trimite, în limba lui, fără istoric
      const { data: me } = await supabase.from('users').select('email, ui_locale').eq('id', admin.id).maybeSingle()
      const fake = { ...content, id: null as unknown as string, audience: parseAudience(null), status: 'sent', scheduled_at: null, sent_at: null, recipients: 0, emails_sent: 0, created_by_email: null, created_at: '' }
      const r = await deliver(supabase, fake as BroadcastRow, [{ id: admin.id, email: String(me?.email ?? admin.email), locale: accountLocale(me?.ui_locale), emails: true }], admin.id)
      return NextResponse.json({ ok: true, message: t(r.emails ? 'admin.bc_test_sent_email' : 'admin.bc_test_sent') })
    }

    if (action !== 'send') return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
    const audience = parseAudience(body.audience)
    const when = typeof body.scheduled_at === 'string' && body.scheduled_at ? new Date(body.scheduled_at) : null
    if (when && (Number.isNaN(when.getTime()) || when.getTime() > Date.now() + 90 * 86_400_000)) return NextResponse.json({ error: t('admin.bc_bad_date') }, { status: 400 })
    const later = !!when && when.getTime() > Date.now() + 60_000

    const { data: row, error } = await supabase.from('admin_broadcasts').insert({
      ...content, audience, status: 'scheduled', scheduled_at: (later ? when! : new Date()).toISOString(),
      created_by: admin.id, created_by_email: admin.email ?? null,
    }).select('id').single()
    if (error || !row) throw new Error(error?.message ?? 'insert')

    if (later) {
      await logAdminAction(admin, 'broadcast_schedule', { details: { title: content.title_ro, audience: audience.segment, scope: when!.toISOString() }, ip })
      return NextResponse.json({ ok: true, message: t('admin.bc_scheduled') })
    }
    const result = await sendBroadcast(supabase, row.id as string)
    if (!result) return NextResponse.json({ error: t('admin.bc_failed') }, { status: 500 })
    await logAdminAction(admin, 'broadcast_send', { details: { title: content.title_ro, audience: audience.segment, recipients: result.recipients }, ip })
    return NextResponse.json({ ok: true, message: t('admin.bc_sent', { count: result.recipients }) })
  } catch (err) {
    logApiError(ROUTE, 500, 'Anunțul a eșuat', { action, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
