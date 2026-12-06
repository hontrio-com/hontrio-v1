import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { rateLimitSync } from '@/lib/security/rate-limit'
import { syncCommerceStore } from '@/lib/commerce/sync'
import { logRun } from '@/lib/admin/job-runs'
import { isCommercePlatform, PLATFORM_NAMES } from '@/lib/commerce/platforms'
import type { GoogleRead } from '@/lib/commerce/sync-note'
import { afterSyncSkip, syncMerchant } from '@/lib/merchant/sync'
import { labelsForStore } from '@/lib/ads/autopilot'
import { STORE_PLAN_COLUMNS, type PlanStore } from '@/lib/campaigns/context'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'

// =============================================
// POST /api/stores/[id]/sync — „Sincronizează acum"
// Toate platformele: ofertele și comenzile, în modelul comun de reclame.
// Pornită de om, încearcă și un magazin cu cheia refuzată (Gomag, MerchantPro,
// OpenCart): poate omul a reparat drepturile cheii între timp.
// Apoi citește și Merchant Center: starea produselor la Google vine de acolo,
// nu din magazin, iar omul care apasă butonul le așteaptă pe amândouă.
// =============================================

// Vercel: permite până la 5 minute pentru sincronizare
export const maxDuration = 300

const ROUTE = '/api/stores/[id]/sync'
/** Până când poate ține citirea Merchant Center, de la începutul sincronizării (rapoartele de piață vin după ea). */
const MERCHANT_BUDGET_MS = 250_000

type Supabase = ReturnType<typeof createAdminClient>

/**
 * Citirea Merchant Center de după sincronizarea magazinului (stările produselor, etichetele, rapoartele de piață,
 * ca din cardul Merchant Center). Nu strică răspunsul sincronizării: un eșec se spune omului și lasă urmă în erori.
 */
async function readMerchant(supabase: Supabase, storeId: string, userId: string, deadline: number): Promise<GoogleRead> {
  try {
    // Magazinul se recitește: sincronizarea tocmai i-a putut schimba datele (contul Merchant Center spus de Edinio)
    const [{ data: store }, { data: connection }] = await Promise.all([
      supabase.from('stores').select(STORE_PLAN_COLUMNS).eq('id', storeId).eq('user_id', userId).maybeSingle<PlanStore>(),
      supabase.from('google_connections').select('status').eq('user_id', userId).maybeSingle(),
    ])
    if (!store) return null
    if (afterSyncSkip({ googleActive: connection?.status === 'active', syncedAt: store.merchant_synced_at, nowMs: Date.now(), deadlineMs: deadline })) return null
    // Etichetele rămân pe ofertele scoase cât timp o campanie care rulează filtrează după ele
    const labels = await labelsForStore(supabase, store)
    const result = await syncMerchant(store.id, { labels, deadline })
    if (result.ok) return result.complete ? 'synced' : 'partial'
    // Fără cont Merchant Center nu este nimic de citit
    return result.reason === 'no_merchant' || result.reason === 'no_store' ? null : 'failed'
  } catch (err) {
    logApiError(ROUTE, 502, 'Citirea Merchant Center de după sincronizare a eșuat', { userId, storeId, error: err instanceof Error ? err.message : String(err) })
    return 'failed'
  }
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const t = await getT()
  try {
    const session = await getServerSession(authOptions)
    if (!session?.user) {
      return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
    }

    const { id } = await params
    const userId = session.user.id

    // Rate limit: max 2 syncs per 10 minutes
    const limit = await rateLimitSync(userId)
    if (!limit.success) {
      return NextResponse.json(
        { error: t('sync.too_frequent') },
        { status: 429 }
      )
    }

    const supabase = createAdminClient()
    const { data: store, error: storeError } = await supabase
      .from('stores')
      .select('id, platform')
      .eq('id', id)
      .eq('user_id', userId)
      .single()

    if (storeError || !store) {
      return NextResponse.json({ error: t('sync.store_not_found') }, { status: 404 })
    }
    if (!isCommercePlatform(store.platform)) {
      return NextResponse.json({ error: t('sync.platform_unsupported') }, { status: 400 })
    }

    // Un magazin mare continuă la sincronizările următoare (`complete: false`)
    const startedAt = Date.now()
    const result = await syncCommerceStore(store.id, store.platform, 'full', { deadline: Date.now() + 240_000, manual: true })
    // Istoricul rulărilor (panoul de administrare): pornită de client
    await logRun({ kind: 'commerce_sync', storeId: store.id, userId, trigger: 'user', startedAt, ok: result.ok,
      note: result.ok ? `${result.mode}: ${result.offers} / ${result.orders} / ${result.changes}` : null, error: result.ok ? null : (result.message ?? result.reason) })
    if (!result.ok) {
      // Revocat: ce face omul când platforma nu mai dă acces (sync.revoked_{platformă})
      const error = result.reason === 'locked' ? t('sync.already_running')
        : result.reason === 'revoked' ? t(`sync.revoked_${store.platform}`)
        : t('sync.platform_sync_failed', { platform: PLATFORM_NAMES[store.platform] })
      return NextResponse.json({ error }, { status: result.reason === 'locked' ? 409 : result.reason === 'revoked' ? 401 : 502 })
    }
    const google = await readMerchant(supabase, store.id, userId, startedAt + MERCHANT_BUDGET_MS)
    return NextResponse.json({ synced: result.offersTotal, total: result.offersTotal, orders: result.ordersTotal, complete: result.complete, google })
  } catch (err) {
    console.error('Sync error:', err)
    return NextResponse.json({ error: t('catalog.sync_error') }, { status: 500 })
  }
}
