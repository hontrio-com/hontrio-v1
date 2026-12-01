import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { rateLimitSync } from '@/lib/security/rate-limit'
import { syncCommerceStore } from '@/lib/commerce/sync'
import { logRun } from '@/lib/admin/job-runs'
import { isCommercePlatform, PLATFORM_NAMES } from '@/lib/commerce/platforms'
import { getT } from '@/lib/i18n/server'

// =============================================
// POST /api/stores/[id]/sync — „Sincronizează acum"
// Toate platformele: ofertele și comenzile, în modelul comun de reclame.
// Pornită de om, încearcă și un magazin cu cheia refuzată (Gomag, MerchantPro,
// OpenCart): poate omul a reparat drepturile cheii între timp.
// =============================================

// Vercel: permite până la 5 minute pentru sincronizare
export const maxDuration = 300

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
    return NextResponse.json({ synced: result.offersTotal, total: result.offersTotal, orders: result.ordersTotal, complete: result.complete })
  } catch (err) {
    console.error('Sync error:', err)
    return NextResponse.json({ error: t('catalog.sync_error') }, { status: 500 })
  }
}
