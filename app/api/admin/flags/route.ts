import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { getClientIp } from '@/lib/security/rate-limit'
import { logAdminAction } from '@/lib/admin/audit'
import { FLAG_KEY, FLAG_MODES, type FlagMode } from '@/lib/flags'

// =============================================
// /api/admin/flags — funcțiile pornite doar pentru unele conturi (doar proprietarul).
// GET: toate funcțiile și conturile (pentru alegere).
// POST { action }:
//   create { key, description }                    o funcție nouă, oprită
//   update { key, mode, user_ids?, description? }  oprită, pentru toți sau pentru conturile alese
//   delete { key }                                 funcția ștearsă (codul ei o vede oprită)
// =============================================

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const supabase = createAdminClient()
  const [flags, accounts] = await Promise.all([
    supabase.from('feature_flags').select('key, description, mode, user_ids, updated_at').order('key'),
    supabase.from('users').select('id, email, name').order('email').limit(2000),
  ])
  return NextResponse.json({ flags: flags.data ?? [], accounts: accounts.data ?? [] })
}

export async function POST(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const body = await request.json().catch(() => null) as { action?: unknown; key?: unknown; description?: unknown; mode?: unknown; user_ids?: unknown } | null
  const key = typeof body?.key === 'string' ? body.key.trim() : ''
  if (!FLAG_KEY.test(key)) return NextResponse.json({ error: t('admin.flags_bad_key') }, { status: 400 })
  const description = typeof body?.description === 'string' ? body.description.trim().slice(0, 300) : undefined
  const supabase = createAdminClient()
  const actor = { id: session.user.id, email: session.user.email }
  const ip = getClientIp(request)

  if (body?.action === 'create') {
    const { error } = await supabase.from('feature_flags').insert({ key, description: description ?? null, mode: 'off', updated_by: session.user.id })
    if (error) return NextResponse.json({ error: error.code === '23505' ? t('admin.flags_exists') : t('api.internal_error') }, { status: error.code === '23505' ? 400 : 500 })
    await logAdminAction(actor, 'flag_create', { details: { title: key }, ip })
    return NextResponse.json({ ok: true })
  }
  if (body?.action === 'update') {
    const mode = (FLAG_MODES as readonly unknown[]).includes(body.mode) ? body.mode as FlagMode : null
    if (!mode) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
    const ids = Array.isArray(body.user_ids) ? [...new Set(body.user_ids.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)))].slice(0, 500) : []
    const update: Record<string, unknown> = { mode, user_ids: ids, updated_at: new Date().toISOString(), updated_by: session.user.id }
    if (description !== undefined) update.description = description
    const { data, error } = await supabase.from('feature_flags').update(update).eq('key', key).select('key')
    if (error || !data?.length) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
    await logAdminAction(actor, 'flag_update', { details: { title: key, status: mode, recipients: ids.length }, ip })
    return NextResponse.json({ ok: true })
  }
  if (body?.action === 'delete') {
    const { data, error } = await supabase.from('feature_flags').delete().eq('key', key).select('key')
    if (error || !data?.length) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
    await logAdminAction(actor, 'flag_delete', { details: { title: key }, ip })
    return NextResponse.json({ ok: true })
  }
  return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })
}
