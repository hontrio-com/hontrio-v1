import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { getActiveStore } from '@/lib/stores/active'
import { runAudit, type AuditStore } from '@/lib/ads/audit-run'
import { getT } from '@/lib/i18n/server'

// =============================================
// POST /api/campaigns/audit — citește acum contul Google Ads al magazinului
// activ (campanii, conversii, Merchant Center, declarația UE) și salvează
// rezultatul. Cronul îl reface zilnic; aici îl cere omul.
// =============================================

const ROUTE = '/api/campaigns/audit'
/** Auditul costă 6 operații Google: nu mai des de atât, la cerere. */
const MIN_GAP_MS = 60_000

export async function POST() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const { data: store, error } = await getActiveStore<AuditStore>(supabase, userId,
    'id, user_id, platform, currency, platform_data, google_ads_customer_id, merchant_center_id')
  if (error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: error.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  if (!store) return NextResponse.json({ error: t('sync.platform_unsupported') }, { status: 400 })
  if (!store.google_ads_customer_id) return NextResponse.json({ error: t('campaigns.audit_no_account') }, { status: 400 })

  // Ultima citire, reușită sau nu. Răspunsul spune câte secunde mai sunt, ca butonul să le numere (altfel omul
  // apasă întruna și primește doar refuzuri)
  const { data: last } = await supabase.from('google_audits').select('checked_at, failed_at').eq('store_id', store.id).maybeSingle()
  const lastAt = Math.max(Date.parse(last?.checked_at ?? '') || 0, Date.parse(last?.failed_at ?? '') || 0)
  const wait = Math.ceil((MIN_GAP_MS - (Date.now() - lastAt)) / 1000)
  if (wait > 0) {
    return NextResponse.json({ error: t('campaigns.audit_too_soon'), retry_after: wait }, { status: 429, headers: { 'Retry-After': String(wait) } })
  }

  let audit: Awaited<ReturnType<typeof runAudit>>
  try {
    audit = await runAudit(supabase, store)
  } catch (err) {
    logApiError(ROUTE, 502, 'Auditul a aruncat o eroare', { userId, storeId: store.id, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('campaigns.audit_failed') }, { status: 502 })
  }
  if (!audit) return NextResponse.json({ error: t('campaigns.audit_no_account') }, { status: 400 })
  return NextResponse.json({ audit })
}
