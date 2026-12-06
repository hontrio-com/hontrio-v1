import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getActiveStore } from '@/lib/stores/active'
import { MERCHANT_MIN_GAP_MS, syncMerchant } from '@/lib/merchant/sync'
import { labelsForStore } from '@/lib/ads/autopilot'
import { STORE_PLAN_COLUMNS, type PlanStore } from '@/lib/campaigns/context'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'

// =============================================
// POST /api/merchant/sync — reîmprospătează acum datele din Merchant Center
// pentru magazinul activ: stările produselor, eticheta Hontrio (după aceeași
// regulă ca pilotul: cât timp un arbore de produse filtrează după ea),
// rapoartele de piață. Cronul o face zilnic, iar „Sincronizează acum” o face
// și el, după ce citește magazinul (POST /api/stores/[id]/sync).
// =============================================

export const maxDuration = 300

const ROUTE = '/api/merchant/sync'

export async function POST() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const { data: store } = await getActiveStore<PlanStore>(supabase, userId, STORE_PLAN_COLUMNS)
  if (!store) return NextResponse.json({ error: t('sync.platform_unsupported') }, { status: 400 })
  const wait = store.merchant_synced_at ? Math.ceil((MERCHANT_MIN_GAP_MS - (Date.now() - Date.parse(store.merchant_synced_at))) / 1000) : 0
  if (wait > 0) {
    return NextResponse.json({ error: t('campaigns.audit_too_soon'), retry_after: wait }, { status: 429, headers: { 'Retry-After': String(wait) } })
  }

  let result: Awaited<ReturnType<typeof syncMerchant>>
  try {
    // Etichetele rămân pe ofertele scoase cât timp o campanie care rulează filtrează după ele
    const labels = await labelsForStore(supabase, store)
    result = await syncMerchant(store.id, { labels, deadline: Date.now() + 250_000 })
  } catch (err) {
    // Timp depășit la Google sau o citire căzută din bază: cu urmă în erori și cu un răspuns pe care cardul îl poate arăta
    logApiError(ROUTE, 502, 'Sincronizarea Merchant Center a eșuat', { userId, storeId: store.id, error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('settings.merchant_sync_failed'), reason: 'failed' }, { status: 502 })
  }
  if (!result.ok) {
    const key = result.reason === 'no_merchant' ? 'settings.merchant_none' : result.reason === 'google_not_connected' ? 'settings.merchant_google_missing' : 'settings.merchant_sync_failed'
    return NextResponse.json({ error: t(key), reason: result.reason }, { status: result.reason === 'no_merchant' || result.reason === 'google_not_connected' ? 409 : 502 })
  }
  return NextResponse.json(result)
}
