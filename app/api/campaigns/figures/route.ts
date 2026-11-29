import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError } from '@/lib/logger'
import { getActiveStore } from '@/lib/stores/active'
import { todayIn } from '@/lib/campaigns/groups'
import { campaignFigures, type FiguresStore } from '@/lib/campaigns/figures'
import { periodFromParams } from '@/lib/period'
import { getT } from '@/lib/i18n/server'

// =============================================
// GET /api/campaigns/figures?period=today|yesterday|7|30|month|last_month|90|365
//     sau ?period=custom&from=AAAA-LL-ZZ&to=AAAA-LL-ZZ
// Cifrele campaniilor Hontrio ale magazinului activ pe perioada aleasă, pentru
// pagina Campanii: pe zi, toate la un loc (cardurile și graficul), și pe
// fiecare campanie Google (lista campaniilor). Planul vine separat, o dată
// (GET /api/campaigns/plan): o perioadă nouă nu-l mai socotește din nou.
// =============================================

const ROUTE = '/api/campaigns/figures'

export async function GET(request: Request) {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const { data: store, error } = await getActiveStore<FiguresStore>(supabase, userId, 'id, platform, timezone, ads_synced_at, ads_today_at')
  if (error) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: error.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  if (!store) return NextResponse.json({ error: t('api.invalid_request') }, { status: 404 })

  // Campaniile Hontrio cu Google în spate, și cele încheiate: cifrele lor rămân în perioadele de atunci
  const { data: rows, error: campaignsError } = await supabase.from('ad_campaigns').select('google_campaign_id')
    .eq('store_id', store.id).in('status', ['active', 'paused', 'ended']).not('google_campaign_id', 'is', null)
  if (campaignsError) {
    logApiError(ROUTE, 500, 'Eroare la citirea campaniilor', { userId, error: campaignsError.message })
    return NextResponse.json({ error: t('campaigns.load_error') }, { status: 500 })
  }
  const ids = [...new Set((rows ?? []).map(r => String(r.google_campaign_id)))]
  const period = periodFromParams(new URL(request.url).searchParams, todayIn(store.timezone))
  const { figures, errors } = await campaignFigures(supabase, store, ids, period)
  for (const e of errors) logApiError(ROUTE, 500, 'Eroare la citirea cifrelor campaniilor', { userId, error: e })
  return NextResponse.json(figures)
}
