import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getAccessTokenForUser, GoogleAuthError } from '@/lib/google/oauth'
import { syncGoogleAdsAccounts } from '@/lib/google/accounts'
import { formatCustomerId, normalizeCustomerId } from '@/lib/google/ads'
import { rateLimitAsync } from '@/lib/security/rate-limit'
import { logApiError } from '@/lib/logger'
import { getActiveStore } from '@/lib/stores/active'
import { getT } from '@/lib/i18n/server'
import { storedMessage } from '@/lib/i18n/stored'
import { closeGroupIfDone } from '@/lib/ads/apply'
import { logAction } from '@/lib/ads/journal'

// =============================================
// POST  /api/integrations/google/accounts — reîmprospătează lista de conturi
// PATCH /api/integrations/google/accounts — contul pe care rulează campaniile unui
//       magazin: { customer_id (null = niciunul), store_id? (implicit, magazinul activ) }
//
// Un magazin lucrează cu un singur cont Google Ads. Cât are campanii Hontrio
// pornite în alt cont decât cel cerut, contul nu se schimbă (409): ar merge mai
// departe în Google Ads fără oprirea de siguranță. Campaniile oprite din contul
// vechi se încheie în Hontrio când magazinul trece la alt cont.
// =============================================

const ROUTE = '/api/integrations/google/accounts'

export async function POST() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const rl = await rateLimitAsync(`google-accounts-refresh:${userId}`, 5, 60 * 1000)
  if (!rl.success) return NextResponse.json({ error: t('api.rate_limited') }, { status: 429 })

  const supabase = createAdminClient()
  const { data: connection } = await supabase
    .from('google_connections')
    .select('id')
    .eq('user_id', userId)
    .maybeSingle()
  if (!connection) return NextResponse.json({ error: t('sync.google_not_connected') }, { status: 404 })

  try {
    const accessToken = await getAccessTokenForUser(userId)
    const result = await syncGoogleAdsAccounts(userId, connection.id, accessToken)
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof GoogleAuthError && err.code === 'invalid_grant') {
      return NextResponse.json({ error: t('google_ads.revoked_desc'), code: 'revoked' }, { status: 401 })
    }
    logApiError(ROUTE, 502, 'Eroare reîmprospătare conturi Google Ads', {
      error: (err as Error).message,
    })
    return NextResponse.json({ error: t('sync.google_accounts_failed') }, { status: 502 })
  }
}

export async function PATCH(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const body = await request.json().catch(() => ({}))
  const customerId = body.customer_id === null ? null
    : typeof body.customer_id === 'string' ? normalizeCustomerId(body.customer_id) : ''
  if (customerId !== null && !/^\d{10}$/.test(customerId)) return NextResponse.json({ error: t('sync.customer_id_invalid') }, { status: 400 })

  const supabase = createAdminClient()
  // Doar magazinele omului
  const { data: store } = typeof body.store_id === 'string'
    ? await supabase.from('stores').select('id, google_ads_customer_id').eq('id', body.store_id).eq('user_id', userId).maybeSingle<{ id: string; google_ads_customer_id: string | null }>()
    : await getActiveStore<{ id: string; google_ads_customer_id: string | null }>(supabase, userId, 'id, google_ads_customer_id')
  if (!store) return NextResponse.json({ error: t('sync.store_not_found') }, { status: 404 })
  // Același cont: nimic de schimbat (nici trecerea pilotului nu se reia de la zero)
  if ((store.google_ads_customer_id ?? null) === customerId) return NextResponse.json({ success: true, store_id: store.id, customer_id: customerId })

  if (customerId) {
    const { data: account } = await supabase
      .from('google_ads_accounts')
      .select('id, is_manager')
      .eq('user_id', userId)
      .eq('customer_id', customerId)
      .maybeSingle()
    if (!account) return NextResponse.json({ error: t('sync.ads_account_not_found') }, { status: 404 })
    if (account.is_manager) {
      return NextResponse.json({ error: t('sync.ads_account_manager') }, { status: 400 })
    }
  }

  // Campaniile Hontrio ale magazinului lansate în alt cont decât cel cerut
  const { data: launched, error: launchedError } = await supabase.from('ad_campaigns').select('id, status, customer_id, product_group_id')
    .eq('store_id', store.id).in('status', ['active', 'paused']).not('google_campaign_id', 'is', null)
  if (launchedError) {
    logApiError(ROUTE, 500, 'Eroare la citirea campaniilor magazinului', { error: launchedError.message })
    return NextResponse.json({ error: t('sync.ads_account_save_failed') }, { status: 500 })
  }
  const elsewhere = (launched ?? []).filter(c => c.customer_id && c.customer_id !== customerId)
  const running = elsewhere.find(c => c.status === 'active')
  if (running) {
    return NextResponse.json({ error: t('sync.ads_account_campaigns_running', { account: formatCustomerId(String(running.customer_id)) }), code: 'campaigns_running' }, { status: 409 })
  }

  // Alt cont: pilotul îl citește la următoarea oră a cronului (un magazin netrecut e primul la rând), cu tot istoricul
  const { error } = await supabase.from('stores').update({ google_ads_customer_id: customerId, ads_synced_at: null, ads_today_at: null }).eq('id', store.id)
  if (error) {
    // Detaliul tehnic merge în jurnal, nu la om
    logApiError(ROUTE, 500, 'Eroare la alegerea contului Google Ads', { error: error.message })
    return NextResponse.json({ error: t('sync.ads_account_save_failed') }, { status: 500 })
  }

  // Magazinul a trecut la alt cont: campaniile oprite din cel vechi se încheie în Hontrio (în Google Ads rămân cum
  // sunt). Altfel ar ține loc campaniei principale și nu s-ar putea lansa nimic în contul nou. Când contul doar
  // se scoate, rămân oprite: omul îl poate alege din nou
  if (customerId && elsewhere.length) {
    const now = new Date().toISOString()
    const { error: endError } = await supabase.from('ad_campaigns')
      .update({ status: 'ended', paused_reason: 'account_changed', updated_at: now }).in('id', elsewhere.map(c => c.id))
    if (endError) {
      logApiError(ROUTE, 500, 'Campaniile din contul vechi nu s-au putut încheia', { userId, storeId: store.id, error: endError.message })
    } else {
      for (const c of elsewhere) {
        await logAction(supabase, {
          user_id: userId, store_id: store.id, ad_campaign_id: String(c.id), kind: 'end', status: 'applied', source: 'user',
          params: { account_changed: true }, reason: storedMessage('campaigns.reason_end_account_changed'),
        })
      }
      const groups = new Set(elsewhere.map(c => c.product_group_id as string | null).filter((g): g is string => !!g))
      for (const groupId of groups) await closeGroupIfDone(supabase, groupId, now)
    }
  }

  return NextResponse.json({ success: true, store_id: store.id, customer_id: customerId })
}
