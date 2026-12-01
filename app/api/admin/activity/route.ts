import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { storeDisplayName } from '@/lib/commerce/platforms'

// =============================================
// GET /api/admin/activity?days=7|30|90 — ce s-a întâmplat pe platformă, ca
// jurnal: conturi noi, magazine și Google legate, campanii lansate, tichete,
// facturi emise și plătite, rulări eșuate (sincronizare, pilot) și acțiunile
// echipei. Sincronizările reușite nu apar (sunt la 15 minute, ar acoperi tot).
// Cel mult 300 de evenimente, cele mai noi primele.
// =============================================

const ROUTE = '/api/admin/activity'
const PER_SOURCE = 100

type ActivityEvent = {
  id: string
  type: 'signup' | 'store_connected' | 'google_connected' | 'campaign_launched' | 'ticket_opened' | 'invoice_issued' | 'invoice_paid' | 'run_failed' | 'admin_action'
  at: string
  user_id: string | null
  /** Ce anume: magazinul, campania, subiectul tichetului, acțiunea echipei... */
  subject: string | null
  /** Un amănunt (platforma, tipul campaniei, eroarea, administratorul). */
  detail: string | null
}

export async function GET(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  const days = [7, 30, 90].includes(Number(new URL(request.url).searchParams.get('days'))) ? Number(new URL(request.url).searchParams.get('days')) : 7
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const supabase = createAdminClient()

  try {
    const [users, stores, google, campaigns, tickets, issued, paid, runs, audit] = await Promise.all([
      supabase.from('users').select('id, email, name, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(PER_SOURCE),
      supabase.from('stores').select('id, user_id, store_name, store_url, platform, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(PER_SOURCE),
      supabase.from('google_connections').select('user_id, created_at').gte('created_at', since).limit(PER_SOURCE),
      supabase.from('ad_campaigns').select('id, user_id, name, type, launched_at').gte('launched_at', since).order('launched_at', { ascending: false }).limit(PER_SOURCE),
      supabase.from('tickets').select('id, user_id, subject, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(PER_SOURCE),
      supabase.from('billing_statements').select('id, user_id, store_name, period, issued_at').gte('issued_at', since).limit(PER_SOURCE),
      supabase.from('billing_statements').select('id, user_id, store_name, period, paid_at').gte('paid_at', since).limit(PER_SOURCE),
      supabase.from('job_runs').select('id, kind, user_id, store_id, started_at, error, note').eq('ok', false).gte('started_at', since).order('started_at', { ascending: false }).limit(PER_SOURCE),
      supabase.from('admin_audit_log').select('id, admin_email, action, target_user_id, target_label, created_at').gte('created_at', since).order('created_at', { ascending: false }).limit(PER_SOURCE),
    ])

    const events: ActivityEvent[] = [
      ...(users.data ?? []).map(u => ({ id: `u:${u.id}`, type: 'signup' as const, at: String(u.created_at), user_id: String(u.id), subject: (u.name as string | null) || String(u.email), detail: String(u.email) })),
      ...(stores.data ?? []).map(s => ({ id: `s:${s.id}`, type: 'store_connected' as const, at: String(s.created_at), user_id: String(s.user_id), subject: storeDisplayName(s as { store_name?: string | null; store_url?: string | null }), detail: String(s.platform) })),
      ...(google.data ?? []).map(g => ({ id: `g:${g.user_id}:${g.created_at}`, type: 'google_connected' as const, at: String(g.created_at), user_id: String(g.user_id), subject: null, detail: null })),
      ...(campaigns.data ?? []).map(c => ({ id: `c:${c.id}`, type: 'campaign_launched' as const, at: String(c.launched_at), user_id: String(c.user_id), subject: (c.name as string | null) ?? null, detail: String(c.type) })),
      ...(tickets.data ?? []).map(tk => ({ id: `t:${tk.id}`, type: 'ticket_opened' as const, at: String(tk.created_at), user_id: String(tk.user_id), subject: String(tk.subject), detail: null })),
      ...(issued.data ?? []).map(b => ({ id: `bi:${b.id}`, type: 'invoice_issued' as const, at: String(b.issued_at), user_id: (b.user_id as string | null) ?? null, subject: (b.store_name as string | null) ?? null, detail: String(b.period) })),
      ...(paid.data ?? []).map(b => ({ id: `bp:${b.id}`, type: 'invoice_paid' as const, at: String(b.paid_at), user_id: (b.user_id as string | null) ?? null, subject: (b.store_name as string | null) ?? null, detail: String(b.period) })),
      ...(runs.data ?? []).map(r => ({ id: `r:${r.id}`, type: 'run_failed' as const, at: String(r.started_at), user_id: (r.user_id as string | null) ?? null, subject: String(r.kind), detail: (r.error as string | null) ?? (r.note as string | null) ?? null })),
      ...(audit.data ?? []).map(a => ({ id: `a:${a.id}`, type: 'admin_action' as const, at: String(a.created_at), user_id: (a.target_user_id as string | null) ?? null, subject: String(a.action), detail: [a.admin_email, a.target_label].filter(Boolean).join(' · ') || null })),
    ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 300)

    // Numele conturilor din evenimente, într-o singură cerere
    const ids = [...new Set(events.map(e => e.user_id).filter((x): x is string => !!x))]
    const { data: people } = ids.length ? await supabase.from('users').select('id, email, name').in('id', ids) : { data: [] }
    const names = Object.fromEntries((people ?? []).map(p => [String(p.id), (p.name as string | null) || String(p.email)]))
    return NextResponse.json({ events, names, days })
  } catch (err) {
    logApiError(ROUTE, 500, 'Activitatea nu s-a putut citi', { error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
