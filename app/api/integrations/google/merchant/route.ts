import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { getActiveStore } from '@/lib/stores/active'
import { merchantIdForStore } from '@/lib/merchant/sync'
import { MerchantApiError, probeAccount } from '@/lib/merchant/api'
import { getAccessTokenForUser, GoogleAuthError } from '@/lib/google/oauth'
import { runAudit, type AuditStore } from '@/lib/ads/audit-run'
import { getT } from '@/lib/i18n/server'

// =============================================
// GET   /api/integrations/google/merchant — contul Merchant Center al
//       magazinului activ și de unde îl știm
// PATCH /api/integrations/google/merchant — { merchant_center_id?: string|null }
//       Un cont nou se salvează doar dacă omul îl poate citi cu contul Google
//       conectat (o cerere mică la Merchant Center). Același cont nu schimbă
//       nimic. La o schimbare adevărată se șterg întâi potrivirile ofertelor cu
//       contul vechi, apoi auditul se reface (verificările lui erau pentru cel vechi).
// =============================================

export const maxDuration = 120

const ROUTE = '/api/integrations/google/merchant'

type StoreRow = {
  id: string; platform: string; platform_data: unknown; merchant_center_id: string | null
  merchant_synced_at: string | null; merchant_error: string | null
}
const COLUMNS = 'id, platform, platform_data, merchant_center_id, merchant_synced_at, merchant_error'

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const { data: store, error } = await getActiveStore<StoreRow>(supabase, userId, COLUMNS)
  if (error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: error.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  if (!store) return NextResponse.json({ store: null })

  const [{ data: audit }, { count: matched }] = await Promise.all([
    supabase.from('google_audits').select('result').eq('store_id', store.id).maybeSingle(),
    supabase.from('commerce_offers').select('offer_id', { count: 'exact', head: true }).eq('store_id', store.id).not('merchant_offer_id', 'is', null),
  ])
  const linked = ((audit?.result as { merchant_ids?: string[] } | null)?.merchant_ids) ?? []
  const auditMerchant = (audit?.result as { merchant_id?: string | null } | null)?.merchant_id ?? null
  const edinio = store.platform === 'edinio' ? merchantIdForStore({ ...store, merchant_center_id: null }, null) : null

  return NextResponse.json({
    store: {
      merchant_center_id: merchantIdForStore(store, auditMerchant),
      chosen: store.merchant_center_id,
      // De unde îl știm: din Edinio, legat de contul Google Ads, sau ales de om
      edinio,
      linked,
      synced_at: store.merchant_synced_at,
      error: store.merchant_error,
      matched: matched ?? 0,
    },
  })
}

export async function PATCH(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const body = await request.json().catch(() => ({})) as { merchant_center_id?: unknown }
  if (body.merchant_center_id === undefined) return NextResponse.json({ error: t('sync.nothing_to_save') }, { status: 400 })
  const id = body.merchant_center_id === null ? null : String(body.merchant_center_id).trim()
  if (id !== null && !/^\d{5,20}$/.test(id)) return NextResponse.json({ error: t('settings.merchant_id_invalid') }, { status: 400 })

  const supabase = createAdminClient()
  const { data: store } = await getActiveStore<AuditStore>(supabase, userId, 'id, user_id, platform, currency, platform_data, google_ads_customer_id, merchant_center_id')
  if (!store) return NextResponse.json({ error: t('sync.store_not_found') }, { status: 404 })

  // Contul cu care lucrează magazinul înainte și după (ales, din Edinio sau cel legat de Google Ads). Dacă rămâne
  // același, nu se șterge nimic: potrivirile ofertelor și trecerea pilotului sunt tot ale lui
  const { data: audit } = await supabase.from('google_audits').select('result').eq('store_id', store.id).maybeSingle()
  const auditMerchant = (audit?.result as { merchant_id?: string | null } | null)?.merchant_id ?? null
  const before = merchantIdForStore(store, auditMerchant)
  const after = merchantIdForStore({ ...store, merchant_center_id: id }, auditMerchant)
  if (before === after) {
    if ((store.merchant_center_id ?? null) !== id) {
      const { error } = await supabase.from('stores').update({ merchant_center_id: id }).eq('id', store.id).eq('user_id', userId)
      if (error) {
        logApiError(ROUTE, 500, 'Eroare la salvarea contului Merchant', { userId, error: error.message })
        return NextResponse.json({ error: t('api.save_failed') }, { status: 500 })
      }
    }
    return NextResponse.json({ ok: true, unchanged: true })
  }

  // Un cont scris de om se salvează doar dacă îl poate citi cu contul Google conectat: unul greșit ar ieși la
  // iveală abia la sincronizare sau la lansare
  if (id !== null) {
    let token: string
    try {
      token = await getAccessTokenForUser(userId)
    } catch (err) {
      if (!(err instanceof GoogleAuthError)) throw err
      const missing = err.code === 'invalid_grant'
      return NextResponse.json({ error: t(missing ? 'settings.merchant_google_missing' : 'settings.merchant_save_failed') }, { status: missing ? 409 : 502 })
    }
    try {
      await probeAccount(token, id)
    } catch (err) {
      if (err instanceof MerchantApiError && [400, 401, 403, 404].includes(err.httpStatus)) {
        return NextResponse.json({ error: t('sync.merchant_denied', { merchant: id, detail: err.message.slice(0, 200) }), reason: 'denied' }, { status: 400 })
      }
      logApiError(ROUTE, 502, 'Merchant Center nu a răspuns la verificarea contului', { userId, storeId: store.id, error: err instanceof Error ? err.message : String(err) })
      return NextResponse.json({ error: t('settings.merchant_save_failed') }, { status: 502 })
    }
  }

  // Întâi potrivirile ofertelor cu contul vechi. Dacă ștergerea nu reușește, nu se schimbă nimic și omul
  // încearcă din nou; invers, magazinul ar trece pe contul nou cu ID-urile și etichetele celui vechi.
  // Starea citită din contul vechi nu mai ține locul celei spuse de platformă (google_status_own)
  const { error: resetError } = await supabase.from('commerce_offers')
    .update({ merchant_offer_id: null, merchant_issues: null, merchant_cogs_pushed: null, merchant_label_pushed: null, google_status_own: false }).eq('store_id', store.id)
  if (resetError) {
    logApiError(ROUTE, 500, 'Potrivirile ofertelor cu contul Merchant vechi nu s-au putut șterge', { userId, storeId: store.id, error: resetError.message })
    return NextResponse.json({ error: t('api.save_failed') }, { status: 500 })
  }
  const { error } = await supabase.from('stores').update({
    merchant_center_id: id,
    // Alt cont: ce știam despre ofertele de acolo nu mai e valabil
    merchant_synced_at: null, merchant_data_source: null, merchant_label_index: null, merchant_error: null,
    // Merchant Center se citește în trecerea pilotului: la următoarea oră a cronului, nu peste o zi
    ads_synced_at: null,
  }).eq('id', store.id).eq('user_id', userId)
  if (error) {
    logApiError(ROUTE, 500, 'Eroare la salvarea contului Merchant', { userId, error: error.message })
    return NextResponse.json({ error: t('api.save_failed') }, { status: 500 })
  }

  // Verificările auditului (Merchant Center legat de Google Ads, al altcuiva) erau pentru contul vechi: se refac
  // acum, ca pașii de pregătire să arate ce lipsește contului nou, nu abia Google, la lansare
  try {
    await runAudit(supabase, { ...store, merchant_center_id: id })
  } catch (err) {
    logApiError(ROUTE, 502, 'Auditul de după schimbarea contului Merchant a eșuat', { userId, storeId: store.id, error: err instanceof Error ? err.message : String(err) })
  }
  return NextResponse.json({ ok: true })
}
