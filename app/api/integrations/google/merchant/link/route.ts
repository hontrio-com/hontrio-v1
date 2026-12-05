import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { logApiError, logError } from '@/lib/logger'
import { getActiveStore } from '@/lib/stores/active'
import { getT } from '@/lib/i18n/server'
import { storedMessage, translateStored } from '@/lib/i18n/stored'
import { merchantIdForStore } from '@/lib/merchant/sync'
import { approveAccountService, getOwnUser, listAccountServices, probeAccount, proposeAdsLink } from '@/lib/merchant/api'
import { acceptLinkInvitation, createMerchantLink, formatCustomerId, search } from '@/lib/google/ads'
import { storeAdsAccount } from '@/lib/google/accounts'
import { getAccessTokenForUser, GoogleAuthError, googleAuthMessage } from '@/lib/google/oauth'
import { linkMerchant, maskIds, type LinkApi, type LinkOutcome, type LinkResult } from '@/lib/google/merchant-link'
import { logAction } from '@/lib/ads/journal'
import { runAudit, type AuditStore } from '@/lib/ads/audit-run'

// =============================================
// POST /api/integrations/google/merchant/link
//
// Leagă contul Merchant Center al magazinului activ de contul lui Google Ads,
// la apăsarea butonului de către titularul contului (lib/google/merchant-link).
// Doar la cererea omului: nu se cheamă din audit, din cron sau de la lansare.
// Administratorul intrat în contul unui client nu o poate porni (Termeni,
// art. 10.5; oprit și în proxy.ts).
//
// Fiecare încercare are un rând în jurnalul magazinului (ad_actions,
// `link_merchant`), scris înainte de prima cerere către Google: dacă funcția
// se oprește la mijloc, rândul rămâne și spune că rezultatul nu se știe. Tot
// el ține și pauza de un minut dintre două încercări. Pașii făcuți, cu codul
// și mesajul lui Google, stau în `params.steps`, cu ID-urile ascunse.
// =============================================

export const maxDuration = 120

const ROUTE = '/api/integrations/google/merchant/link'
const MIN_GAP_MS = 60_000

// i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
const LINKS_QUERY = `SELECT product_link.product_link_id, product_link.type, product_link.merchant_center.merchant_center_id FROM product_link WHERE product_link.type = 'MERCHANT_CENTER'`
// i18n-ignore: interogare tehnică (GAQL / Merchant Reports)
const INVITATIONS_QUERY = `SELECT product_link_invitation.resource_name, product_link_invitation.status, product_link_invitation.type, product_link_invitation.merchant_center.merchant_center_id FROM product_link_invitation WHERE product_link_invitation.type = 'MERCHANT_CENTER'`

type LinkRow = { productLink?: { merchantCenter?: { merchantCenterId?: string | number } } }
type InvitationRow = { productLinkInvitation?: { resourceName?: string; status?: string; merchantCenter?: { merchantCenterId?: string | number } } }

/** Cu ce cod răspunde ruta la fiecare rezultat: făcut ori în așteptare (200), al omului de rezolvat (409), al lui Google (502). */
const HTTP_STATUS: Record<LinkOutcome, number> = {
  already_linked: 200, linked: 200, pending_ads: 200, pending_merchant: 200,
  merchant_no_access: 409, merchant_not_admin: 409, refused: 502, unknown: 502,
}

const last4 = (id: string) => `…${id.slice(-4)}`

export async function POST() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: t('api.unauthorized') }, { status: 401 })
  if (session.impersonator) return NextResponse.json({ error: t('api.impersonation_blocked') }, { status: 403 })
  const userId = session.user.id

  const supabase = createAdminClient()
  const { data: store, error: storeError } = await getActiveStore<AuditStore>(supabase, userId,
    'id, user_id, platform, currency, platform_data, google_ads_customer_id, merchant_center_id')
  if (storeError) {
    logApiError(ROUTE, 500, 'Eroare la citirea magazinului', { userId, error: storeError.message })
    return NextResponse.json({ error: t('sync.store_read_failed') }, { status: 500 })
  }
  if (!store) return NextResponse.json({ error: t('sync.store_not_found') }, { status: 404 })

  const account = await storeAdsAccount(supabase, userId, store.google_ads_customer_id)
  if (!account) return NextResponse.json({ error: t('campaigns.link_no_ads_account') }, { status: 409 })
  // Contul ales de om sau cel din Edinio. Fără el nu e nimic de legat: cel din audit este deja legat
  const merchantId = merchantIdForStore(store, null)
  if (!merchantId) return NextResponse.json({ error: t('campaigns.link_no_merchant') }, { status: 409 })
  const customerId = account.customer_id
  const login = account.login_customer_id

  const { data: lastTry } = await supabase.from('ad_actions').select('created_at')
    .eq('store_id', store.id).eq('kind', 'link_merchant').order('created_at', { ascending: false }).limit(1).maybeSingle()
  const wait = lastTry ? Math.ceil((MIN_GAP_MS - (Date.now() - Date.parse(lastTry.created_at))) / 1000) : 0
  if (wait > 0) {
    return NextResponse.json({ error: t('campaigns.link_too_soon'), retry_after: wait }, { status: 429, headers: { 'Retry-After': String(wait) } })
  }

  const names = { merchant: merchantId, account: formatCustomerId(customerId) }
  const masked = { merchant: last4(merchantId), account: last4(customerId) }
  const rowId = await logAction(supabase, {
    user_id: userId, store_id: store.id, kind: 'link_merchant', source: 'user', status: 'failed',
    params: { ...masked, outcome: 'started' }, error: storedMessage('campaigns.link_unknown', names),
  })
  if (!rowId) return NextResponse.json({ error: t('api.save_failed') }, { status: 500 })
  const close = async (ok: boolean, message: string, params: Record<string, unknown>) => {
    const now = new Date().toISOString()
    const { error } = await supabase.from('ad_actions').update({
      status: ok ? 'applied' : 'failed', reason: ok ? message : null, error: ok ? null : message,
      params: { ...masked, ...params }, decided_at: now, applied_at: ok ? now : null,
    }).eq('id', rowId)
    if (error) logError(ROUTE, 'Rezultatul legării nu s-a scris în jurnal', { storeId: store.id, error: error.message })
  }

  let token: string
  try {
    token = await getAccessTokenForUser(userId)
  } catch (err) {
    if (!(err instanceof GoogleAuthError)) {
      logApiError(ROUTE, 500, 'Tokenul Google nu a putut fi citit', { userId, storeId: store.id, error: err instanceof Error ? err.message : String(err) })
      await close(false, storedMessage('campaigns.link_unknown', names), { outcome: 'token_error' })
      return NextResponse.json({ error: t('campaigns.link_unknown', names) }, { status: 500 })
    }
    const message = googleAuthMessage(err)
    await close(false, message, { outcome: 'google_auth', code: err.code })
    return NextResponse.json({ error: translateStored(t, message) }, { status: err.code === 'invalid_grant' ? 409 : 502 })
  }

  const api: LinkApi = {
    linkedMerchantIds: async () => {
      const rows = await search<LinkRow>(token, customerId, LINKS_QUERY, login)
      return rows.map(r => String(r.productLink?.merchantCenter?.merchantCenterId ?? '')).filter(Boolean)
    },
    invitations: async () => {
      const rows = await search<InvitationRow>(token, customerId, INVITATIONS_QUERY, login)
      return rows.map(r => ({
        resourceName: r.productLinkInvitation?.resourceName ?? '',
        merchantId: String(r.productLinkInvitation?.merchantCenter?.merchantCenterId ?? ''),
        status: r.productLinkInvitation?.status ?? '',
      })).filter(i => i.resourceName)
    },
    merchantRights: async () => (await getOwnUser(token, merchantId)).accessRights ?? [],
    canReadMerchant: () => probeAccount(token, merchantId),
    services: async () => (await listAccountServices(token, merchantId)).map(s => ({
      name: s.name ?? '', provider: s.provider ?? '', externalAccountId: s.externalAccountId ?? '',
      approvalState: s.handshake?.approvalState ?? '', actor: s.handshake?.actor ?? '',
    })),
    createLink: async () => { await createMerchantLink(token, customerId, merchantId, login) },
    acceptInvitation: resourceName => acceptLinkInvitation(token, customerId, resourceName, login),
    propose: async () => { await proposeAdsLink(token, merchantId, customerId) },
    approveService: name => approveAccountService(token, name),
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  }

  let result: LinkResult
  try {
    result = await linkMerchant(api, { merchantId, customerId })
  } catch (err) {
    // Fiecare pas își prinde eroarea; aici ajunge doar ceva neprevăzut
    result = { outcome: 'unknown', seen: false, detail: maskIds(err instanceof Error ? err.message : String(err)).slice(0, 240), steps: [] }
  }

  const done = result.outcome === 'linked' || result.outcome === 'already_linked'
  // Auditul se reface pe loc, ca pașii de pregătire să nu mai arate lipsa legăturii. Legătura poate apărea la
  // Google cu o mică întârziere: atunci omul află că mai are de așteptat un minut
  let confirmed = false
  if (done) {
    try {
      const audit = await runAudit(supabase, store)
      confirmed = !!audit && !audit.error && !!audit.result
        && !audit.result.checks.some(c => c.id === 'merchant_not_linked' || c.id === 'merchant_other')
    } catch (err) {
      logError(ROUTE, 'Auditul de după legare a aruncat o eroare', { storeId: store.id, error: err instanceof Error ? err.message : String(err) })
    }
  }

  const key = result.outcome === 'linked' && !confirmed ? 'campaigns.link_linked_soon'
    : result.outcome === 'refused' && !result.detail ? 'campaigns.link_refused_plain' : `campaigns.link_${result.outcome}`
  const message = storedMessage(key, { ...names, ...(result.outcome === 'refused' && result.detail ? { detail: result.detail } : {}) })
  const ok = HTTP_STATUS[result.outcome] === 200
  await close(ok, message, { outcome: result.outcome, seen: result.seen, confirmed, detail: result.detail, steps: result.steps })
  if (!done) {
    // Până se adună câteva legări adevărate, orice încercare neîncheiată ajunge și la erorile platformei
    logError(ROUTE, 'Legarea Merchant Center de Google Ads nu s-a încheiat', {
      userId, storeId: store.id, outcome: result.outcome, detail: result.detail,
      steps: result.steps.map(s => `${s.step}:${s.ok ? 'ok' : `${s.status ?? 'fără răspuns'} ${s.code ?? ''}`.trim()}${s.note ? ` (${s.note})` : ''}`).join(' → '),
    })
  }

  const text = translateStored(t, message)
  return ok
    ? NextResponse.json({ ok: true, outcome: result.outcome, linked: done, confirmed, message: text })
    : NextResponse.json({ error: text, outcome: result.outcome }, { status: HTTP_STATUS[result.outcome] })
}
