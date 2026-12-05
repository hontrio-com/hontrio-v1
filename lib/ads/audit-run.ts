import { createAdminClient } from '@/lib/supabase/admin'
import { storedMessage } from '@/lib/i18n/stored'
import { logError } from '@/lib/logger'
import { GoogleAdsApiError } from '@/lib/google/ads'
import { storeAdsAccount } from '@/lib/google/accounts'
import { evaluateAudit, fetchAuditRaw, type AuditResult } from '@/lib/google/audit'
import { getAccessTokenForUser, GoogleAuthError } from '@/lib/google/oauth'
import { merchantIdForStore } from '@/lib/merchant/sync'
import type { StoredAudit } from '@/lib/campaigns/context'

// =============================================
// Rulează auditul contului Google Ads al unui magazin și îl salvează în
// google_audits (unul pe magazin). O citire nereușită nu șterge ultimul audit
// bun al aceluiași cont: rezultatul și ora lui rămân (blocajele lui sunt
// adevărate până la o citire reușită), iar eroarea se ține alături (failed_at,
// failure), ca pagina să spună de ce nu s-a putut citi contul.
// =============================================

type Supabase = ReturnType<typeof createAdminClient>

export type AuditStore = {
  id: string; user_id: string; platform: string; currency: string | null; platform_data: unknown
  google_ads_customer_id: string | null; merchant_center_id: string | null
}

export async function runAudit(supabase: Supabase, store: AuditStore): Promise<StoredAudit | null> {
  const account = await storeAdsAccount(supabase, store.user_id, store.google_ads_customer_id)
  if (!account) return null

  const { data: ours } = await supabase.from('ad_campaigns')
    .select('google_campaign_id').eq('store_id', store.id).not('google_campaign_id', 'is', null)
  const hontrioCampaignIds = new Set((ours ?? []).map(r => String(r.google_campaign_id)))

  const checkedAt = new Date().toISOString()
  let audit: AuditResult
  try {
    const token = await getAccessTokenForUser(store.user_id)
    const raw = await fetchAuditRaw(token, account.customer_id, account.login_customer_id)
    audit = evaluateAudit(raw, {
      storeCurrency: store.currency || 'RON',
      // Merchant Center-ul magazinului, dacă îl știm (ales sau din Edinio); altfel îl află auditul
      storeMerchantId: merchantIdForStore({ ...store, merchant_center_id: store.merchant_center_id }, null),
      hontrioCampaignIds,
    })
  } catch (err) {
    return auditFailed(supabase, store, account.customer_id, checkedAt, err)
  }

  const { error } = await supabase.from('google_audits').upsert({
    store_id: store.id, user_id: store.user_id, customer_id: account.customer_id, result: audit, checked_at: checkedAt, failed_at: null, failure: null,
  }, { onConflict: 'store_id' })
  if (error) logError('google-audit', 'Auditul nu s-a salvat', { storeId: store.id, error: error.message })
  await reportOrphans(supabase, store, account.customer_id, audit)
  return { checked_at: checkedAt, customer_id: account.customer_id, result: audit, error: null }
}

/**
 * Citirea nu a reușit. Dacă magazinul are un audit bun al aceluiași cont, acela rămâne întreg și se notează
 * doar eroarea; altfel (primul audit sau alt cont) se scrie eroarea în locul rezultatului.
 */
async function auditFailed(supabase: Supabase, store: AuditStore, customerId: string, at: string, err: unknown): Promise<StoredAudit> {
  let error: string
  if (err instanceof GoogleAuthError) error = err.code === 'invalid_grant' ? storedMessage('sync.google_access_revoked') : storedMessage('sync.google_audit_failed', { code: err.code, detail: '' })
  else if (err instanceof GoogleAdsApiError) error = storedMessage('sync.google_audit_failed', { code: err.errorCode || String(err.httpStatus), detail: err.message.slice(0, 300) })
  // Timp depășit, conexiune căzută sau altă eroare neașteptată: tot o citire nereușită, cu urmă
  else error = storedMessage('sync.google_audit_failed', { code: err instanceof Error ? err.name : 'error', detail: (err instanceof Error ? err.message : String(err)).slice(0, 300) })
  logError('google-audit', 'Auditul contului Google Ads a eșuat', { storeId: store.id, userId: store.user_id, error })

  const { data: prev } = await supabase.from('google_audits').select('checked_at, customer_id, result').eq('store_id', store.id).maybeSingle()
  const good = !!prev && prev.customer_id === customerId && (prev.result as { version?: number } | null)?.version === 1
  const { error: saveError } = good
    ? await supabase.from('google_audits').update({ failed_at: at, failure: error }).eq('store_id', store.id)
    : await supabase.from('google_audits').upsert({
      store_id: store.id, user_id: store.user_id, customer_id: customerId, result: { error }, checked_at: at, failed_at: at, failure: error,
    }, { onConflict: 'store_id' })
  if (saveError) logError('google-audit', 'Auditul nu s-a salvat', { storeId: store.id, error: saveError.message })
  return good
    ? { checked_at: String(prev.checked_at), customer_id: customerId, result: prev.result as AuditResult, error }
    : { checked_at: at, customer_id: customerId, result: null, error }
}

/**
 * O campanie cu numele dat de Hontrio, pornită în cont, fără rând în platformă (o lansare al cărei răspuns s-a
 * pierdut sau o salvare căzută): nu are oprire de siguranță. Ajunge în erori, ca echipa să afle.
 */
async function reportOrphans(supabase: Supabase, store: AuditStore, customerId: string, audit: AuditResult) {
  const suspects = audit.campaigns.filter(c => c.status === 'ENABLED' && !c.hontrio && c.name.startsWith('Hontrio · ')).map(c => c.id)
  if (!suspects.length) return
  // Pot fi ale altui magazin Hontrio care folosește același cont Google Ads
  const { data: known, error } = await supabase.from('ad_campaigns').select('google_campaign_id').eq('customer_id', customerId).in('google_campaign_id', suspects)
  if (error) return
  const elsewhere = new Set((known ?? []).map(r => String(r.google_campaign_id)))
  const orphans = suspects.filter(id => !elsewhere.has(id))
  if (orphans.length) {
    logError('google-audit', 'Campanie Hontrio pornită în Google Ads fără rând în platformă', { storeId: store.id, userId: store.user_id, campaigns: orphans.slice(0, 10) })
  }
}
