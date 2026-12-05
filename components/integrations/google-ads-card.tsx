'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { ExternalLink, Loader2, RefreshCw, Unplug } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/app/badge'
import { Button, linkStyles } from '@/components/app/button'
import { ChoiceCard, Select } from '@/components/app/input'
import { Callout, Skeleton } from '@/components/app/feedback'

// =============================================
// Google Ads, în fereastra din Setări → Integrări: legarea contului Google
// (o dată pe om) și contul Google Ads în care rulează campaniile fiecărui magazin.
// =============================================

type Connection = { id: string; google_email: string | null; status: 'active' | 'revoked' | 'error'; last_error: string | null }
type AdsAccount = {
  customer_id: string; login_customer_id: string | null; descriptive_name: string | null
  currency_code: string | null; time_zone: string | null
  is_manager: boolean; is_test_account: boolean; status: string | null
}
/** Magazinele omului, fiecare cu contul Google Ads pe care îi rulează campaniile */
type StoreRef = { id: string; platform: string; store_name: string | null; store_url: string; currency: string | null; google_ads_customer_id: string | null }

const KNOWN_ERRORS = ['access_denied', 'missing_scope', 'missing_merchant_scope', 'no_refresh_token', 'state', 'rate_limited', 'not_configured']

export function formatCustomerId(id: string) {
  return id.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3')
}

const storeName = (s: StoreRef) => s.store_name || s.store_url.replace(/^https?:\/\//, '').replace(/\/+$/, '')

// Adresa paginii nu se schimbă de la sine: n-are la ce să se aboneze
const noSubscribe = () => () => {}
const OAUTH_PARAMS = ['google', 'google_error', 'google_warning']

export function GoogleLogo({ className = 'size-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z" />
      <path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8l4-3.1z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.8 3.6-4.9 6.7-4.9z" />
    </svg>
  )
}

export default function GoogleAdsCard() {
  const { t } = useT()
  const [loading, setLoading] = useState(true)
  const [connection, setConnection] = useState<Connection | null>(null)
  const [accounts, setAccounts] = useState<AdsAccount[]>([])
  const [stores, setStores] = useState<StoreRef[]>([])
  // Magazinul căruia i se alege contul (implicit, cel activ)
  const [storeId, setStoreId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  // Deconectarea șterge campaniile Hontrio din Google Ads (Termeni, art. 14.5)?
  const [leaveRemoves, setLeaveRemoves] = useState(false)
  const [selecting, setSelecting] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  function warningText(code: string) {
    // Accesul de test: codul vechi (tokenul de dezvoltator) și cel nou, al proiectului Google Cloud
    if (code.endsWith('DEVELOPER_TOKEN_NOT_APPROVED') || code.endsWith('CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION')) return t('google_ads.warning_test_token')
    if (code === 'discovery_failed') return t('google_ads.warning_discovery_failed')
    return t('google_ads.warning_generic', { code })
  }

  // Rezultatul redirect-ului din fluxul OAuth vine în adresă: se citește în browser (pe
  // server adresa nu se știe) și se arată o singură dată, la randare
  const query = useSyncExternalStore(noSubscribe, () => window.location.search, () => '')
  const [readQuery, setReadQuery] = useState('')
  if (query && query !== readQuery) {
    setReadQuery(query)
    const params = new URLSearchParams(query)
    const error = params.get('google_error')
    const warning = params.get('google_warning')
    if (error) setNotice({ ok: false, text: t(`google_ads.error_${KNOWN_ERRORS.includes(error) ? error : 'generic'}`) })
    else if (warning) setNotice({ ok: false, text: warningText(warning) })
    else if (params.get('google') === 'connected') setNotice({ ok: true, text: t('google_ads.connected_success') })
  }

  // După ce rezultatul a fost citit, adresa rămâne curată (fila din Setări, ?tab=, rămâne)
  useEffect(() => {
    if (!readQuery) return
    const params = new URLSearchParams(window.location.search)
    if (!OAUTH_PARAMS.some(k => params.has(k))) return
    OAUTH_PARAMS.forEach(k => params.delete(k))
    const qs = params.toString()
    window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''))
  }, [readQuery])

  // Starea se schimbă doar în callback-urile răspunsului, nu în efectul care pornește încărcarea
  function load() {
    return fetch('/api/integrations/google')
      .then(r => r.json())
      .then(d => {
        setConnection(d.connection || null)
        setAccounts(d.accounts || [])
        setStores(d.stores || [])
        setStoreId(id => id ?? d.active_store_id ?? null)
        setLeaveRemoves(!!d.leave_removes_campaigns)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }

  useEffect(() => { load() }, [])

  async function handleRefresh() {
    setRefreshing(true); setNotice(null)
    try {
      const r = await fetch('/api/integrations/google/accounts', { method: 'POST' })
      const d = await r.json()
      if (!r.ok) setNotice({ ok: false, text: d.error || t('google_ads.error_generic') })
      else if (d.count === 0 && d.errorCode) setNotice({ ok: false, text: warningText(d.errorCode) })
      await load()
    } catch { setNotice({ ok: false, text: t('google_ads.error_generic') }) }
    finally { setRefreshing(false) }
  }

  async function handleSelect(customerId: string | null) {
    if (!store) return
    // Contul se schimbă sau se scoate: omul confirmă (campaniile Hontrio oprite din contul de acum se încheie)
    const current = store.google_ads_customer_id
    if (current && customerId !== current && !confirm(t(customerId ? 'google_ads.switch_confirm' : 'google_ads.clear_confirm'))) return
    setSelecting(customerId ?? 'none')
    try {
      const r = await fetch('/api/integrations/google/accounts', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer_id: customerId, store_id: store.id }),
      })
      const d = await r.json()
      if (!r.ok) setNotice({ ok: false, text: d.error || t('google_ads.error_generic') })
      else setStores(list => list.map(s => (s.id === store.id ? { ...s, google_ads_customer_id: customerId } : s)))
    } catch { setNotice({ ok: false, text: t('google_ads.error_generic') }) }
    finally { setSelecting(null) }
  }

  async function handleDisconnect() {
    if (!confirm(t(leaveRemoves ? 'google_ads.disconnect_confirm_remove' : 'google_ads.disconnect_confirm'))) return
    setDisconnecting(true)
    try {
      const r = await fetch('/api/integrations/google', { method: 'DELETE' })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setNotice({ ok: false, text: d.error || t('google_ads.error_generic') }); return }
      setConnection(null); setAccounts([])
      setStores(list => list.map(s => ({ ...s, google_ads_customer_id: null })))
      // Campaniile Hontrio șterse din Google Ads și cele care au rămas acolo
      setNotice(d.campaigns_failed > 0 ? { ok: false, text: t('google_ads.campaigns_remove_failed', { count: d.campaigns_failed }) }
        : d.campaigns_removed > 0 ? { ok: true, text: t('google_ads.campaigns_removed', { count: d.campaigns_removed }) } : null)
    } catch { setNotice({ ok: false, text: t('google_ads.error_generic') }) }
    finally { setDisconnecting(false) }
  }

  const advertisers = accounts.filter(a => !a.is_manager)
  const revoked = connection?.status === 'revoked'
  const store = stores.find(s => s.id === storeId) ?? stores[stores.length - 1] ?? null
  const chosen = store?.google_ads_customer_id ?? null

  // Fereastra din Setări are titlul (Google Ads) și starea; aici, doar ce se face
  return (
    <div className="space-y-4">
      {connection && !revoked && connection.google_email && (
        <p className="flex items-center gap-2 text-[13px] text-neutral-600"><Badge tone="green" dot>{t('settings.connected')}</Badge>{connection.google_email}</p>
      )}
      {notice && <Callout tone={notice.ok ? 'success' : 'warning'} onClose={() => setNotice(null)}>{notice.text}</Callout>}

      {loading ? (
        <Skeleton className="h-16 rounded-xl" />
      ) : !connection || revoked ? (
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-neutral-500">
            {revoked ? t('google_ads.revoked_desc') : t('google_ads.connect_desc')}{' '}
            {/* Ce face Hontrio cu datele Google, înainte de ecranul Google (cerut la verificarea OAuth) */}
            <a href="/legal/privacy#google" target="_blank" rel="noopener" className="font-medium text-neutral-800 underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-800">{t('site.data_privacy')}</a>
          </p>
          <Button asChild variant="primary" className="w-full">
            <a href="/api/integrations/google/connect"><GoogleLogo />{revoked ? t('google_ads.reconnect') : t('google_ads.connect')}</a>
          </Button>
          <a href="https://ads.google.com/home/" target="_blank" rel="noopener"
            className="flex items-center justify-center gap-1 text-[12px] text-neutral-500 hover:text-neutral-800">
            {t('google_ads.no_account')}<ExternalLink className="size-3" />
          </a>
        </div>
      ) : (
        <div className="space-y-4">
          {advertisers.length === 0 ? (
            <Callout tone="info">{t('google_ads.no_accounts')}</Callout>
          ) : !store ? (
            <Callout tone="info">{t('google_ads.no_store')}</Callout>
          ) : (
            <div className="space-y-3">
              {stores.length > 1 && (
                <label className="block">
                  <span className="text-[12px] font-medium text-neutral-600">{t('google_ads.store_label')}</span>
                  <Select value={store.id} onChange={e => setStoreId(e.target.value)} wrapperClassName="mt-1.5">
                    {stores.map(s => <option key={s.id} value={s.id}>{storeName(s)}</option>)}
                  </Select>
                  <span className="mt-1.5 block text-[12px] text-neutral-500">{t('google_ads.per_store_hint')}</span>
                </label>
              )}
              <p className="text-[12px] font-medium text-neutral-600">{t('google_ads.account_for_store', { store: storeName(store) })}</p>
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {advertisers.map(a => {
                  const selected = a.customer_id === chosen
                  const others = stores.filter(s => s.id !== store.id && s.google_ads_customer_id === a.customer_id)
                  const currencyDiffers = !!a.currency_code && !!store.currency && a.currency_code !== store.currency
                  return (
                    <ChoiceCard key={a.customer_id} active={selected} disabled={!!selecting} onClick={() => !selected && handleSelect(a.customer_id)}
                      title={<span className="flex items-center gap-1.5">{a.descriptive_name || formatCustomerId(a.customer_id)}{a.is_test_account && <Badge tone="amber" className="h-[18px] px-1 text-[10px]">TEST</Badge>}</span>}
                      aside={selecting === a.customer_id ? <Loader2 className="size-3.5 animate-spin text-neutral-400" /> : undefined}
                      description={<>
                        <span className="block tabular-nums">{formatCustomerId(a.customer_id)}{a.currency_code ? ` · ${a.currency_code}` : ''}{a.time_zone ? ` · ${a.time_zone}` : ''}</span>
                        {currencyDiffers && <span className="block text-amber-700">{t('google_ads.currency_mismatch', { account: a.currency_code!, store: store.currency! })}</span>}
                        {others.length > 0 && <span className="block">{t('google_ads.used_by_other_store', { store: others.map(storeName).join(', ') })}</span>}
                      </>} />
                  )
                })}
              </div>
              {chosen && (
                <button onClick={() => handleSelect(null)} disabled={!!selecting} className={cn(linkStyles, 'text-[12px] font-normal text-neutral-500 disabled:opacity-50')}>
                  {selecting === 'none' ? <Loader2 className="inline size-3 animate-spin" /> : t('google_ads.clear_account')}
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-t border-neutral-100 pt-4">
            <Button loading={refreshing} onClick={handleRefresh}>{!refreshing && <RefreshCw />}{t('google_ads.refresh')}</Button>
            <Button variant="danger" loading={disconnecting} onClick={handleDisconnect}>{!disconnecting && <Unplug />}{t('google_ads.disconnect')}</Button>
          </div>
        </div>
      )}
    </div>
  )
}
