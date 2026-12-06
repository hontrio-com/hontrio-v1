'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { signOut, useSession } from 'next-auth/react'
import { toast } from 'sonner'
import {
  Camera, Check, Download, ExternalLink, Eye, EyeOff, Globe, KeyRound,
  Loader2, Lock, Mail, Package, Plug, Plus, Receipt, RefreshCw, Shield, SlidersHorizontal, Store, Trash2,
  Unplug, User, Wifi, X,
} from 'lucide-react'
import { Label, Section } from '@/components/settings/layout'
import BillingTab from '@/components/billing/billing-tab'
import { useT, useLocale } from '@/lib/i18n/context'
import { LOCALES, LOCALE_NAMES, type Locale } from '@/lib/i18n/config'
import { translateStored } from '@/lib/i18n/stored'
import { cn } from '@/lib/utils'
import { checkPassword } from '@/lib/auth/validation'
import { AVATAR_UPDATED } from '@/hooks/use-avatar'
import { PageHeader } from '@/components/app/page-header'
import { UnderlineTabs } from '@/components/app/tabs'
import { Card, CardFooter, CardHeader } from '@/components/app/surface'
import { Badge } from '@/components/app/badge'
import { Button, linkStyles, textActionStyles } from '@/components/app/button'
import { Input, Select, Switch } from '@/components/app/input'
import { Callout, Skeleton } from '@/components/app/feedback'
import { ConfirmDialog, Modal } from '@/components/app/dialog'
import { FadeIn } from '@/components/app/motion'
import { useTimeAgo } from '@/components/app/time'
import GoogleAdsCard, { formatCustomerId } from '@/components/integrations/google-ads-card'
import MerchantCard from '@/components/integrations/merchant-card'
import { EdinioLogo, EdinioStoreCard, type EdinioStore } from '@/components/integrations/edinio-card'
import { KeyStoreForm, type KeyStorePlatform } from '@/components/integrations/key-store-form'
import { IntegrationCard } from '@/components/integrations/integration-card'
import { GoogleProductLogo, PlatformLogo, PlatformMark } from '@/components/integrations/platform-logo'
import { COMMERCE_PLATFORMS, PLATFORM_NAMES, isCommercePlatform, type CommercePlatform } from '@/lib/commerce/platforms'
import { withGoogleNote } from '@/lib/commerce/sync-note'
import { SupportAccess } from '@/components/settings/support-access'

const KEY_FORMS: KeyStorePlatform[] = ['gomag', 'merchantpro', 'opencart']

// =============================================
// Setări — contul, integrările (magazinele, Google Ads, Merchant Center),
// securitatea și preferințele. Fiecare filă e o listă de secțiuni: în stânga
// ce e și de ce contează, în dreapta setarea. Fila aleasă stă în adresă
// (?tab=), ca linkurile să ducă direct la ea.
// =============================================

type StoreData = EdinioStore & {
  id: string; store_url: string; store_name: string; platform: string
  products_count: number; last_sync_at: string | null; status: string
}
type UserProfile = {
  id: string; name: string | null; email: string; avatar_url: string | null
  role: string; preferences: Record<string, boolean> | null; created_at: string
  /** Deconectarea sau ștergerea șterge campaniile Hontrio din Google Ads (Termeni, art. 14.5). */
  leave_removes_campaigns?: boolean
}
type Tab = 'general' | 'integrations' | 'billing' | 'security' | 'preferences'
/** Starea Google Ads pentru card (din /api/integrations/google, doar din baza de date). */
type GoogleStatus = {
  connection: { google_email: string | null; status: 'active' | 'revoked' | 'error' } | null
  accounts: { customer_id: string; descriptive_name: string | null }[]
  stores: { id: string; google_ads_customer_id: string | null }[]
  active_store_id: string | null
}
type MerchantStatus = { merchant_center_id: string | null; synced_at: string | null; error: string | null }

// Rezultatul conectării Edinio (redirect înapoi din /api/integrations/edinio/callback)
const EDINIO_ERRORS = ['access_denied', 'state', 'expired', 'store_exists', 'store_read', 'save', 'rate_limited', 'not_configured']
const TABS: Tab[] = ['general', 'integrations', 'billing', 'security', 'preferences']

/** Cât de bună e o parolă nouă: 0–5, cu eticheta și culoarea barei. */
function passwordStrength(p: string, t: (k: string) => string) {
  if (!p) return { score: 0, label: '', color: '' }
  let s = 0
  if (p.length >= 8) s++
  if (p.length >= 12) s++
  if (/[A-Z]/.test(p)) s++
  if (/[0-9]/.test(p)) s++
  if (/[^A-Za-z0-9]/.test(p)) s++
  if (s <= 1) return { score: s, label: t('settings.pw_weak'), color: 'bg-red-500' }
  if (s <= 2) return { score: s, label: t('settings.pw_fair'), color: 'bg-amber-500' }
  if (s <= 3) return { score: s, label: t('settings.pw_good'), color: 'bg-neutral-500' }
  return { score: s, label: t('settings.pw_strong'), color: 'bg-emerald-500' }
}

// Pe scena cardului, simbolurile fără nume (Woo, Shopify, OpenCart) cresc mai mult decât logo-urile cu numele scris
const STAGE_SCALE: Record<CommercePlatform, number> = { edinio: 1.25, woocommerce: 1.5, shopify: 1.4, gomag: 1.25, merchantpro: 1.3, opencart: 1.4 }

/** Adresa magazinului, fără protocol și fără bara de la final. */
const host = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/+$/, '')

/** Magazinul se sincronizează acum (sau așteaptă prima sincronizare, pornită în fundal). */
function isSyncing(s: { sync_status?: string | null; last_sync_at: string | null; connection_status?: string | null }) {
  return s.sync_status === 'syncing' || (!s.last_sync_at && s.connection_status !== 'revoked' && s.sync_status !== 'error')
}

/** Un câmp de parolă, cu buton de arătat / ascuns. */
function PasswordInput({ value, onChange, placeholder, autoComplete }: { value: string; onChange: (v: string) => void; placeholder?: string; autoComplete: string }) {
  const { t } = useT()
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <Input type={shown ? 'text' : 'password'} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} autoComplete={autoComplete} className="h-10 pr-10" />
      <button type="button" onClick={() => setShown(s => !s)} aria-label={t(shown ? 'settings.hide_password' : 'settings.show_password')}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-400 hover:text-neutral-700">
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

function SettingsView() {
  const { t, intlLocale } = useT()
  const { locale, setLocale } = useLocale()
  const { data: session } = useSession()
  const params = useSearchParams()
  const tabParam = params.get('tab') as Tab | null
  const tab: Tab = tabParam && TABS.includes(tabParam) ? tabParam : 'general'

  // Un cont poate avea mai multe magazine; paginile lucrează pe cel activ
  const [stores, setStores] = useState<StoreData[]>([])
  const [activeStoreId, setActiveStoreId] = useState<string | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const avatarRef = useRef<HTMLInputElement>(null)

  const [connecting, setConnecting] = useState(false)
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null)
  const [switchingId, setSwitchingId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [savingPw, setSavingPw] = useState(false)
  const [savingPrefs, setSavingPrefs] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const [testingConn, setTestingConn] = useState(false)
  const [connTest, setConnTest] = useState<{ ok: boolean; msg: string } | null>(null)
  const [showKeys, setShowKeys] = useState(false)

  const [storeForm, setStoreForm] = useState({ store_url: '', consumer_key: '', consumer_secret: '' })
  const [shopifyUrl, setShopifyUrl] = useState('')
  const [connectingShopify, setConnectingShopify] = useState(false)
  const [profileForm, setProfileForm] = useState({ name: '' })
  const [pwForm, setPwForm] = useState({ current: '', new: '', confirm: '' })
  const [prefs, setPrefs] = useState({ emailNotifications: true })
  // Ce n-a putut fi încărcat: arătăm eroarea, nu o pagină goală care ar părea „nimic legat"
  const [loadError, setLoadError] = useState({ profile: false, stores: false })
  const [exporting, setExporting] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deletePw, setDeletePw] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  // Integrări: fereastra deschisă și starea Google (citită când se deschide fila)
  const [connectFor, setConnectFor] = useState<CommercePlatform | null>(null)
  const [manageFor, setManageFor] = useState<CommercePlatform | null>(null)
  const [googleOpen, setGoogleOpen] = useState<'ads' | 'merchant' | null>(null)
  const [goingEdinio, setGoingEdinio] = useState(false)
  const [google, setGoogle] = useState<GoogleStatus | null | undefined>(undefined)
  const [merchant, setMerchant] = useState<MerchantStatus | null | undefined>(undefined)
  const [autoOpened, setAutoOpened] = useState(false)
  const ago = useTimeAgo()

  useEffect(() => {
    // Pagina apare după ce se știu și contul, și magazinele (cardurile nu clipesc „neconectat")
    Promise.all([fetchProfile(), fetchStore()]).finally(() => setLoading(false))
    // Rezultatul conectării Edinio: un mesaj, apoi adresa curată
    const q = new URLSearchParams(window.location.search)
    const edinioError = q.get('edinio_error')
    if (edinioError) toast.error(t(`edinio.error_${EDINIO_ERRORS.includes(edinioError) ? edinioError : 'generic'}`))
    else if (q.get('edinio') === 'connected') toast.success(t('edinio.connected_success'))
    if (edinioError || q.get('edinio')) {
      q.delete('edinio'); q.delete('edinio_error')
      const qs = q.toString()
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Starea Google se citește când se deschide fila Integrări
  useEffect(() => {
    if (tab === 'integrations') fetchGoogle()
  }, [tab])

  // Prima sincronizare rulează în fundal: cardul o urmărește până se termină
  // (fereastra Edinio deschisă o urmărește singură)
  const syncingAny = stores.some(isSyncing)
  useEffect(() => {
    if (tab !== 'integrations' || !syncingAny || manageFor === 'edinio') return
    const id = setInterval(() => { fetchStore() }, 5000)
    return () => clearInterval(id)
  }, [tab, syncingAny, manageFor])

  const goTab = (next: Tab) => {
    const q = new URLSearchParams(window.location.search)
    if (next === 'general') q.delete('tab'); else q.set('tab', next)
    window.history.pushState(null, '', `${window.location.pathname}${q.size ? `?${q}` : ''}`)
  }

  async function fetchProfile() {
    try {
      const r = await fetch('/api/user/profile'); const d = await r.json().catch(() => ({}))
      if (!r.ok || !d.user) { setLoadError(e => ({ ...e, profile: true })); return }
      setLoadError(e => ({ ...e, profile: false }))
      setProfile(d.user)
      setProfileForm({ name: d.user.name || '' })
      if (d.user.preferences) setPrefs({ emailNotifications: d.user.preferences.emailNotifications ?? true })
    } catch { setLoadError(e => ({ ...e, profile: true })) }
  }
  async function fetchStore() {
    try {
      const r = await fetch('/api/stores'); const d = await r.json().catch(() => ({}))
      if (!r.ok) { setLoadError(e => ({ ...e, stores: true })); return }
      setLoadError(e => ({ ...e, stores: false }))
      setStores(d.stores ?? (d.store ? [d.store] : []))
      setActiveStoreId(d.active_store_id ?? d.store?.id ?? null)
    } catch { setLoadError(e => ({ ...e, stores: true })) }
  }

  /** Starea Google Ads și Merchant Center, pentru cardurile lor. */
  function fetchGoogle() {
    fetch('/api/integrations/google').then(r => (r.ok ? r.json() : null)).then(d => setGoogle(d)).catch(() => setGoogle(null))
    fetch('/api/integrations/google/merchant').then(r => (r.ok ? r.json() : null)).then(d => setMerchant(d?.store ?? null)).catch(() => setMerchant(null))
  }

  /** Închide fereastra deschisă; după cele Google, cardurile își recitesc starea. */
  function closeModals() {
    if (googleOpen) fetchGoogle()
    setConnectFor(null); setManageFor(null); setGoogleOpen(null)
    // Linkul care a deschis fereastra (?open=) nu o mai redeschide la o reîncărcare
    const q = new URLSearchParams(window.location.search)
    if (q.has('open')) {
      q.delete('open')
      window.history.replaceState(null, '', `${window.location.pathname}${q.size ? `?${q}` : ''}`)
    }
  }

  /** Datele contului, într-un fișier JSON (descărcarea pornește din pagină, ca o eroare să apară aici). */
  async function handleExport() {
    setExporting(true)
    try {
      const r = await fetch('/api/user/export')
      if (!r.ok) { const d = await r.json().catch(() => ({})); toast.error(d.error || t('settings.export_failed')); return }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `hontrio-export-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch { toast.error(t('settings.export_failed')) } finally { setExporting(false) }
  }

  async function handleDeleteAccount() {
    setDeleting(true); setDeleteError('')
    try {
      const r = await fetch('/api/user/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: deletePw }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { setDeleteError(d.error || t('settings.delete_failed')); return }
      toast.success(t('settings.delete_done'))
      await signOut({ callbackUrl: '/' })
    } catch { setDeleteError(t('settings.error_network')) } finally { setDeleting(false) }
  }
  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]; if (!file) return
    setUploadingAvatar(true)
    try {
      const fd = new FormData(); fd.append('avatar', file)
      const r = await fetch('/api/user/avatar', { method: 'POST', body: fd }); const d = await r.json()
      if (!r.ok) { toast.error(d.error || t('settings.error_upload_avatar')); return }
      setProfile(p => p ? { ...p, avatar_url: d.avatar_url } : p); toast.success(t('settings.avatar_updated'))
      window.dispatchEvent(new Event(AVATAR_UPDATED))
    } catch { toast.error(t('settings.error_avatar')) }
    finally { setUploadingAvatar(false); if (avatarRef.current) avatarRef.current.value = '' }
  }

  async function handleSaveProfile() {
    if (!profileForm.name.trim()) { toast.error(t('settings.name_required')); return }
    setSaving(true)
    try {
      const r = await fetch('/api/user/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: profileForm.name.trim() }) })
      const d = await r.json()
      if (!r.ok) { toast.error(d.error || t('settings.error_save')); return }
      setProfile(p => p ? { ...p, name: d.user.name } : p); toast.success(t('settings.profile_saved'))
    } catch { toast.error(t('settings.error_save')) } finally { setSaving(false) }
  }

  async function handleChangePw() {
    if (!pwForm.current || !pwForm.new || !pwForm.confirm) { toast.error(t('settings.pw_fill_all')); return }
    const pwCheck = checkPassword(pwForm.new)
    if (!pwCheck.ok) { toast.error(t(pwCheck.error)); return }
    if (pwForm.new !== pwForm.confirm) { toast.error(t('settings.pw_mismatch')); return }
    setSavingPw(true)
    try {
      const r = await fetch('/api/user/change-password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword: pwForm.current, newPassword: pwForm.new }) })
      const d = await r.json()
      if (!r.ok) { toast.error(d.error || t('common.error')); return }
      toast.success(t('settings.pw_changed')); setPwForm({ current: '', new: '', confirm: '' })
    } catch { toast.error(t('settings.error_network')) } finally { setSavingPw(false) }
  }

  async function handleSavePrefs() {
    setSavingPrefs(true)
    try {
      const r = await fetch('/api/user/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ preferences: prefs }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) { toast.error(d.error || t('settings.error_save')); return }
      toast.success(t('settings.prefs_saved'))
    } catch { toast.error(t('settings.error_save')) } finally { setSavingPrefs(false) }
  }

  async function handleTestConn() {
    if (!storeForm.store_url || !storeForm.consumer_key || !storeForm.consumer_secret) { setConnTest({ ok: false, msg: t('settings.pw_fill_all') }); return }
    setTestingConn(true); setConnTest(null)
    try {
      // Verificarea se face pe server: cheia nu ajunge în adresă, iar CORS-ul magazinului nu contează
      const r = await fetch('/api/stores/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(storeForm) })
      const d = await r.json().catch(() => ({}))
      setConnTest(d.ok ? { ok: true, msg: t('settings.conn_ok_full') } : { ok: false, msg: d.error || t('settings.conn_cant_connect') })
    } catch { setConnTest({ ok: false, msg: t('settings.conn_cant_connect') }) }
    finally { setTestingConn(false) }
  }

  async function handleConnect() {
    if (!storeForm.store_url || !storeForm.consumer_key || !storeForm.consumer_secret) { toast.error(t('settings.pw_fill_all')); return }
    setConnecting(true)
    try {
      const r = await fetch('/api/stores/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(storeForm) })
      const d = await r.json()
      if (!r.ok) { toast.error(d.error); return }
      // Magazinul nou devine cel activ (serverul l-a ales); îl vedem în listă. Același magazin din nou = cheile noi
      toast.success(t(d.reconnected ? 'settings.store_reconnected_msg' : 'settings.store_connected_msg')); setStoreForm({ store_url: '', consumer_key: '', consumer_secret: '' }); setConnTest(null)
      setConnectFor(null)
      await fetchStore()
    } catch { toast.error(t('settings.error_connect')) } finally { setConnecting(false) }
  }

  async function handleSync(s: StoreData) {
    setSyncingId(s.id)
    try {
      const r = await fetch(`/api/stores/${s.id}/sync`, { method: 'POST' }); const d = await r.json()
      if (!r.ok) { toast.error(d.error); return }
      // Un magazin mare nu încape într-o rulare: restul vine la sincronizările următoare
      toast.success(withGoogleNote(t, d.complete === false
        ? t('catalog.sync_partial', { offers: t('common.offers_count', { count: Number(d.synced ?? 0) }), orders: t('common.orders_count', { count: Number(d.orders ?? 0) }) })
        : t('settings.sync_complete', { count: Number(d.synced ?? 0) }), d.google)); fetchStore()
      // Cardul Merchant Center arată ora ultimei citiri, făcută acum odată cu sincronizarea
      if (d.google) fetchGoogle()
    } catch { toast.error(t('settings.error_sync')) } finally { setSyncingId(null) }
  }

  /** Paginile (Prezentare, Produse, Campanii...) lucrează pe magazinul activ: se reîncarcă tot. */
  async function handleUseStore(s: StoreData) {
    setSwitchingId(s.id)
    try {
      const r = await fetch('/api/stores/active', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ store_id: s.id }) })
      if (!r.ok) { toast.error(t('settings.error_switch_store')); setSwitchingId(null); return }
      window.location.reload()
    } catch { toast.error(t('settings.error_switch_store')); setSwitchingId(null) }
  }

  function handleConnectShopify() {
    const raw = shopifyUrl.trim().toLowerCase()
    if (!raw) { toast.error(t('settings.shopify_url_required')); return }
    const shop = raw.replace(/^https?:\/\//, '').replace(/\/$/, '')
    if (!shop.includes('.myshopify.com')) { toast.error(t('onboarding.shopify_url_invalid')); return }
    setConnectingShopify(true)
    // Navigare completă: ruta API trimite mai departe la aprobarea din Shopify (OAuth), nu e o pagină
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = `/api/shopify/install?shop=${encodeURIComponent(shop)}`
  }

  async function handleDisconnect(s: StoreData) {
    if (!confirm(t(profile?.leave_removes_campaigns ? 'settings.disconnect_confirm_remove' : 'settings.disconnect_confirm'))) return
    setDisconnectingId(s.id)
    try {
      const r = await fetch(`/api/stores/${s.id}`, { method: 'DELETE' })
      const d = await r.json().catch(() => ({}))
      await fetchStore()
      toast.success(t('settings.store_disconnected'))
      // Campaniile Hontrio ale magazinului, șterse din Google Ads sau rămase acolo
      if (d.campaigns_failed > 0) toast.warning(t('google_ads.campaigns_remove_failed', { count: d.campaigns_failed }))
      else if (d.campaigns_removed > 0) toast.success(t('google_ads.campaigns_removed', { count: d.campaigns_removed }))
    }
    catch { toast.error(t('settings.error_disconnect')) } finally { setDisconnectingId(null) }
  }

  const userName = profile?.name || session?.user?.name || t('settings.default_user')
  const userEmail = profile?.email || session?.user?.email || ''
  const memberSince = profile?.created_at ? new Date(profile.created_at).toLocaleDateString(intlLocale, { year: 'numeric', month: 'long' }) : ''
  const pw = passwordStrength(pwForm.new, t)
  const fmtInt = new Intl.NumberFormat(intlLocale)

  // ═══ Integrări ═══
  const storesOf = (p: CommercePlatform) => stores.filter(s => s.platform === p)
  // Platformele cu magazine legate stau primele; altfel, ordinea obișnuită
  const platformOrder = [...COMMERCE_PLATFORMS].sort((a, b) => Number(storesOf(b).length > 0) - Number(storesOf(a).length > 0))
  const keyPlatform = connectFor && (KEY_FORMS as string[]).includes(connectFor) ? connectFor as KeyStorePlatform : null
  const gConnected = !!google?.connection && google.connection.status !== 'revoked'
  const gRevoked = google?.connection?.status === 'revoked'
  const gStore = google ? (google.stores.find(s => s.id === google.active_store_id) ?? google.stores[google.stores.length - 1] ?? null) : null
  const gCustomerId = gStore?.google_ads_customer_id ?? null
  const gAccountName = gCustomerId ? (google?.accounts.find(a => a.customer_id === gCustomerId)?.descriptive_name || formatCustomerId(gCustomerId)) : null
  // De terminat: contul Google are o eroare sau magazinul activ nu are ales contul de reclame
  const gAttention = gConnected && (google?.connection?.status === 'error' || (!!gStore && !gCustomerId))

  // Un link poate deschide direct o fereastră (?open=google_ads); întoarcerea din Google
  // (?google=…) deschide Google Ads, ca rezultatul să se vadă acolo
  if (!autoOpened && !loading && tab === 'integrations') {
    setAutoOpened(true)
    const open = params.get('open')
    if (open === 'google_ads' || ['google', 'google_error', 'google_warning'].some(k => params.has(k))) setGoogleOpen('ads')
    else if (open === 'merchant') setGoogleOpen('merchant')
  }
  // Ultimul magazin al platformei a fost deconectat: fereastra lui se închide
  if (manageFor && !loading && !storesOf(manageFor).length) setManageFor(null)

  /** Rândurile de pe cardul platformei: magazinul și cât de proaspete sunt datele lui. */
  function storeSummary(s: StoreData) {
    const count = s.products_count ?? 0
    return (
      <>
        <p className="flex min-w-0 items-center gap-1.5 font-medium text-neutral-900">
          <span className="truncate">{s.store_name || host(s.store_url)}</span>
          {stores.length > 1 && s.id === activeStoreId && <Badge tone="brand" className="h-[18px] px-1.5 text-[10.5px]">{t('settings.store_active')}</Badge>}
        </p>
        <p className="truncate">
          {isSyncing(s)
            ? t('edinio.syncing')
            : `${t('settings.int_offers', { count, n: fmtInt.format(count) })} · ${s.last_sync_at ? t('settings.int_synced', { when: ago(s.last_sync_at) }) : t('settings.int_not_synced')}`}
        </p>
      </>
    )
  }

  /** Un magazin legat, în fereastra platformei: detaliile, sincronizarea, deconectarea. */
  function storeCard(s: StoreData) {
    const active = s.id === activeStoreId
    const switcher = stores.length > 1 && (active
      ? <Badge tone="brand"><Check className="size-3" />{t('settings.store_active')}</Badge>
      : <Button size="xs" loading={switchingId === s.id} disabled={!!switchingId} onClick={() => handleUseStore(s)}>{t('settings.store_use')}</Button>)
    if (s.platform === 'edinio') {
      return (
        <EdinioStoreCard key={s.id} store={s} header={switcher} className="shadow-none" leaveRemovesCampaigns={!!profile?.leave_removes_campaigns} onChanged={fetchStore}
          onDisconnected={() => { fetchStore(); toast.success(t('settings.store_disconnected')) }} />
      )
    }
    const platform = isCommercePlatform(s.platform) ? s.platform : null
    const broken = s.connection_status === 'revoked' || s.connection_status === 'error'
    return (
      <Card key={s.id} className="shadow-none">
        <CardHeader icon={platform ? <PlatformMark platform={platform} /> : <Store />} title={s.store_name || host(s.store_url)}
          action={<>
            {switcher}
            {broken
              ? <Badge tone={s.connection_status === 'revoked' ? 'red' : 'amber'} dot>{s.connection_status === 'revoked' ? t('edinio.revoked') : t('catalog.store_unreachable')}</Badge>
              : <Badge tone="green" dot>{t('settings.connected')}</Badge>}
          </>} />
        <div className="space-y-4 px-5 pb-5 pt-4">
          {/* Ce a răspuns magazinul la ultima sincronizare, ca omul să știe ce să repare */}
          {broken && s.last_error && <Callout tone="warning">{translateStored(t, s.last_error)}</Callout>}
          <dl className="divide-y divide-neutral-100 rounded-xl ring-1 ring-inset ring-neutral-200/70">
            {[
              { icon: Globe, label: t('settings.store_url_label'), value: <a href={s.platform === 'shopify' ? `https://${s.store_url}` : s.store_url} target="_blank" rel="noopener" className="flex items-center gap-1 truncate text-neutral-700 hover:text-neutral-950">{host(s.store_url)}<ExternalLink className="size-3 shrink-0" /></a> },
              { icon: Package, label: t('settings.products_synced'), value: <span className="font-semibold tabular-nums text-neutral-900">{fmtInt.format(s.products_count)}</span> },
              { icon: RefreshCw, label: t('settings.last_sync'), value: <span className="text-neutral-700">{s.last_sync_at ? new Date(s.last_sync_at).toLocaleString(intlLocale) : t('settings.never_synced')}</span> },
              // Shopify: accesul este prin OAuth, nu prin chei API
              ...(s.platform === 'shopify' ? [{ icon: KeyRound, label: t('settings.access_token'), value: <Badge tone="green">OAuth 2.0</Badge> }] : []),
            ].map(row => (
              <div key={row.label} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
                <dt className="flex shrink-0 items-center gap-2 text-neutral-500"><row.icon className="size-3.5 text-neutral-400" />{row.label}</dt>
                <dd className="min-w-0 text-right">{row.value}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            {/* Cheile noi (sau aprobarea din nou) se dau din fereastra de conectare */}
            {broken && platform && <Button variant="primary" onClick={() => { setManageFor(null); setConnectFor(platform) }}><Plug />{t('catalog.reconnect')}</Button>}
            <Button loading={syncingId === s.id} onClick={() => handleSync(s)}>{syncingId !== s.id && <RefreshCw />}{syncingId === s.id ? t('common.syncing') : t('products.sync')}</Button>
            <Button variant="danger" loading={disconnectingId === s.id} onClick={() => handleDisconnect(s)}>{disconnectingId !== s.id && <Unplug />}{t('settings.disconnect_store')}</Button>
          </div>
        </div>
      </Card>
    )
  }

  const header = (
    <PageHeader title={t('settings.title')} description={t('settings.admin_settings_desc')}>
      <UnderlineTabs id="settings" value={tab} onChange={goTab} items={[
        { value: 'general', label: t('settings.tab_general'), icon: <User /> },
        { value: 'integrations', label: t('settings.tab_integrations'), icon: <Plug />, count: stores.length },
        { value: 'billing', label: t('billing.tab'), icon: <Receipt /> },
        { value: 'security', label: t('settings.security'), icon: <Shield /> },
        { value: 'preferences', label: t('settings.tab_preferences'), icon: <SlidersHorizontal /> },
      ]} />
    </PageHeader>
  )

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="space-y-2"><Skeleton className="h-8 w-40" /><Skeleton className="h-4 w-80 max-w-full" /></div>
        <div className="flex gap-6 border-b border-neutral-200 pb-3">{['w-[72px]', 'w-[96px]', 'w-[84px]', 'w-[64px]'].map(w => <Skeleton key={w} className={`h-5 ${w}`} />)}</div>
        <Skeleton className="h-[280px] rounded-xl" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {header}

      <FadeIn key={tab}>
        {/* ═══════ GENERAL ═══════ */}
        {tab === 'general' && (
          <div>
            {loadError.profile && (
              <Callout tone="danger" className="mb-2" action={<Button size="xs" onClick={fetchProfile}><RefreshCw />{t('settings.retry')}</Button>}>
                {t('settings.load_error_profile')}
              </Callout>
            )}
            <Section title={t('settings.profile_info')} description={t('settings.profile_info_desc')}>
              <Card>
                <div className="space-y-5 p-5">
                  <div className="flex items-center gap-4">
                    <div className="group relative">
                      <div className="size-16 overflow-hidden rounded-full bg-neutral-100 ring-1 ring-neutral-200">
                        {profile?.avatar_url
                          // eslint-disable-next-line @next/next/no-img-element
                          ? <img src={profile.avatar_url} alt="" className="size-full object-cover" />
                          : <div className="flex size-full items-center justify-center text-[20px] font-semibold text-neutral-500">{userName[0]?.toUpperCase()}</div>}
                      </div>
                      <button onClick={() => avatarRef.current?.click()} disabled={uploadingAvatar} aria-label={t('settings.change_avatar')}
                        className="absolute inset-0 flex items-center justify-center rounded-full bg-black/45 opacity-0 transition-opacity group-hover:opacity-100">
                        {uploadingAvatar ? <Loader2 className="size-4 animate-spin text-white" /> : <Camera className="size-4 text-white" />}
                      </button>
                      <input ref={avatarRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={handleAvatarUpload} className="hidden" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[15px] font-semibold text-neutral-900">{userName}</p>
                      <p className="truncate text-[13px] text-neutral-500">{userEmail}</p>
                      <button onClick={() => avatarRef.current?.click()} className={cn(linkStyles, 'mt-1 text-[12px]')}>{t('settings.change_avatar')}</button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Label text={t('settings.full_name')}>
                      <Input value={profileForm.name} onChange={e => setProfileForm({ name: e.target.value })} autoComplete="name" className="h-10" />
                    </Label>
                    <Label text={t('settings.email')}>
                      <Input value={userEmail} disabled className="h-10" />
                    </Label>
                    {/* Limba se salvează imediat (în cont și în browser) */}
                    <Label text={t('common.language')} hint={t('settings.language_hint')}>
                      <Select value={locale} onChange={e => setLocale(e.target.value as Locale)} className="h-10">
                        {LOCALES.map(l => <option key={l} value={l}>{LOCALE_NAMES[l]}</option>)}
                      </Select>
                    </Label>
                  </div>
                </div>
                <CardFooter>
                  <p className="text-[12px] text-neutral-500">{t('settings.profile_footer')}</p>
                  <Button variant="primary" loading={saving} onClick={handleSaveProfile}>{!saving && <Check />}{saving ? t('common.saving') : t('common.save')}</Button>
                </CardFooter>
              </Card>
            </Section>

            {memberSince && (
              <Section title={t('settings.account_details')} description={t('settings.account_details_desc')}>
                <Card>
                  <dl className="flex items-center justify-between gap-3 px-5 py-3.5 text-[13px]">
                    <dt className="text-neutral-500">{t('settings.member_since')}</dt>
                    <dd className="text-neutral-800">{memberSince}</dd>
                  </dl>
                </Card>
              </Section>
            )}

            <Section title={t('settings.export_title')} description={t('settings.export_desc')}>
              <Card>
                <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-[13px] leading-relaxed text-neutral-600">{t('settings.export_contents')}</p>
                  <Button loading={exporting} onClick={handleExport} className="shrink-0">{!exporting && <Download />}{t('settings.export_btn')}</Button>
                </div>
              </Card>
            </Section>

            <Section title={<span className="text-red-600">{t('settings.danger_zone')}</span>} description={t('settings.danger_zone_desc')}>
              <Card className="border-red-200/80">
                <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-[14px] font-semibold text-neutral-900">{t('settings.delete_account')}</p>
                    <p className="mt-0.5 text-[13px] text-neutral-500">{t('settings.delete_account_desc')}</p>
                  </div>
                  <Button variant="danger" className="shrink-0" onClick={() => { setDeletePw(''); setDeleteError(''); setDeleteOpen(true) }}>
                    <Trash2 />{t('settings.delete_account')}
                  </Button>
                </div>
              </Card>
            </Section>

            <ConfirmDialog open={deleteOpen} onOpenChange={open => { if (!deleting) setDeleteOpen(open) }}
              title={t('settings.delete_title')} description={t('settings.delete_account_desc')}
              confirmLabel={<><Trash2 />{t('settings.delete_confirm_btn')}</>} onConfirm={handleDeleteAccount} loading={deleting}>
              <div className="space-y-4">
                {/* Campaniile Hontrio se șterg din Google Ads odată cu contul (Termeni, art. 14.5) sau, până la regula nouă, rămân și rulează */}
                {profile?.leave_removes_campaigns ? (
                  <Callout tone="warning">{t('settings.delete_campaigns_warning_remove')}</Callout>
                ) : (
                  <Callout tone="warning">
                    {t('settings.delete_campaigns_warning')}{' '}
                    <Link href="/campaigns" className={linkStyles}>{t('settings.delete_go_campaigns')}</Link>
                  </Callout>
                )}
                <Label text={t('settings.delete_password_label')} hint={t('settings.delete_google_hint')}>
                  <PasswordInput value={deletePw} onChange={setDeletePw} autoComplete="current-password" />
                </Label>
                {deleteError && <Callout tone="danger">{deleteError}</Callout>}
              </div>
            </ConfirmDialog>
          </div>
        )}

        {/* ═══════ INTEGRĂRI ═══════ */}
        {tab === 'integrations' && (
          <div className="space-y-10 pt-2">
            {loadError.stores && (
              <Callout tone="danger" action={<Button size="xs" onClick={fetchStore}><RefreshCw />{t('settings.retry')}</Button>}>
                {t('settings.load_error_stores')}
              </Callout>
            )}

            <section>
              <h2 className="mb-4 text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('settings.int_section_store')}</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {platformOrder.map(p => {
                  const own = storesOf(p)
                  const revoked = own.some(s => s.connection_status === 'revoked')
                  const failing = !revoked && own.some(s => s.connection_status === 'error')
                  const single = own.length === 1 ? own[0] : null
                  return (
                    <IntegrationCard key={p} brand={p} name={PLATFORM_NAMES[p]} tagline={t(`settings.int_tag_${p}`)}
                      logo={<PlatformLogo platform={p} scale={STAGE_SCALE[p]} />}
                      state={!own.length ? 'idle' : revoked ? 'error' : failing ? 'warning' : 'connected'}
                      stateLabel={revoked ? t('edinio.revoked') : failing ? t('catalog.store_unreachable') : t('settings.connected')}
                      badge={p === 'edinio' && !stores.length ? <Badge tone="brand">{t('edinio.recommended')}</Badge> : undefined}
                      details={single ? storeSummary(single) : own.length ? <p className="font-medium text-neutral-900">{t('settings.int_stores', { count: own.length })}</p> : undefined}
                      actions={own.length ? (
                        <>
                          <Button variant={revoked || failing ? 'primary' : 'secondary'} className="flex-1" onClick={() => setManageFor(p)}>{t('settings.int_manage')}</Button>
                          {single && !revoked && (
                            <Button size="icon" aria-label={t('products.sync')} title={t('products.sync')} loading={syncingId === single.id} disabled={isSyncing(single)} onClick={() => handleSync(single)}>
                              {syncingId !== single.id && <RefreshCw className={cn(isSyncing(single) && 'animate-spin')} />}
                            </Button>
                          )}
                        </>
                      ) : (
                        // Cu un magazin deja legat, celelalte platforme nu mai sunt pasul următor: butonul lor stă în spate
                        <Button variant={stores.length ? 'secondary' : 'primary'} className="w-full" onClick={() => setConnectFor(p)}>{t('settings.int_connect')}</Button>
                      )} />
                  )
                })}
              </div>
            </section>

            <section>
              <h2 className="mb-4 text-[15px] font-semibold tracking-[-0.01em] text-neutral-900">{t('settings.section_google')}</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <IntegrationCard brand="google_ads" name="Google Ads" tagline={t('settings.int_tag_google_ads')} loading={google === undefined}
                  logo={<GoogleProductLogo product="ads" className="h-[36px]" />}
                  state={gRevoked ? 'error' : !gConnected ? 'idle' : gAttention ? 'warning' : 'connected'}
                  stateLabel={gRevoked ? t('google_ads.revoked') : gAttention ? t('settings.int_attention') : t('settings.connected')}
                  details={gConnected ? (
                    <>
                      <p className="truncate font-medium text-neutral-900">{gAccountName ?? t('settings.int_no_account')}</p>
                      {google?.connection?.google_email && <p className="truncate">{google.connection.google_email}</p>}
                    </>
                  ) : undefined}
                  actions={(
                    <Button variant={gConnected && !gAttention ? 'secondary' : 'primary'} className="w-full" onClick={() => setGoogleOpen('ads')}>
                      {gConnected ? t('settings.int_manage') : gRevoked ? t('google_ads.reconnect') : t('settings.int_connect')}
                    </Button>
                  )} />

                <IntegrationCard brand="merchant" name="Merchant Center" tagline={t('settings.int_tag_merchant')} loading={merchant === undefined}
                  logo={<GoogleProductLogo product="merchant" className="h-[40px]" />}
                  state={!merchant?.merchant_center_id ? 'idle' : merchant.error ? 'warning' : 'connected'}
                  stateLabel={merchant?.error ? t('settings.int_attention') : t('settings.connected')}
                  details={merchant?.merchant_center_id ? (
                    <>
                      <p className="truncate font-medium text-neutral-900">{t('settings.int_merchant_account', { id: merchant.merchant_center_id })}</p>
                      <p className="truncate">{merchant.synced_at ? t('settings.int_synced', { when: ago(merchant.synced_at) }) : t('settings.int_not_synced')}</p>
                    </>
                  ) : !stores.length ? <p>{t('settings.int_store_first')}</p> : undefined}
                  actions={(
                    <Button variant={merchant?.merchant_center_id && !merchant.error ? 'secondary' : 'primary'} className="w-full" disabled={!stores.length} onClick={() => setGoogleOpen('merchant')}>
                      {merchant?.merchant_center_id ? t('settings.int_manage') : t('settings.int_setup')}
                    </Button>
                  )} />
              </div>
            </section>

            {/* Conectarea unei platforme de magazin */}
            <Modal open={!!connectFor} onOpenChange={open => { if (!open) closeModals() }} width={480}
              icon={connectFor ? <PlatformMark platform={connectFor} /> : undefined}
              title={connectFor ? t('settings.int_connect_title', { name: PLATFORM_NAMES[connectFor] }) : ''}
              description={connectFor ? t(`settings.int_tag_${connectFor}`) : undefined}>
              {connectFor === 'edinio' && (
                <div className="space-y-3">
                  <Button asChild variant="primary" className="w-full">
                    <a href="/api/integrations/edinio/connect" onClick={() => setGoingEdinio(true)}>
                      {goingEdinio ? <Loader2 className="animate-spin" /> : <EdinioLogo className="size-4" />}
                      {goingEdinio ? t('edinio.connecting') : t('edinio.connect')}
                    </a>
                  </Button>
                  <p className="text-center text-[12px] leading-relaxed text-neutral-500">{t('edinio.connect_note')}</p>
                </div>
              )}
              {connectFor === 'shopify' && (
                <form className="space-y-3" onSubmit={e => { e.preventDefault(); handleConnectShopify() }}>
                  <Label text={t('onboarding.shopify_url_label')}>
                    <Input value={shopifyUrl} onChange={e => setShopifyUrl(e.target.value)} placeholder={t('onboarding.shopify_url_placeholder')} />
                  </Label>
                  <Button type="submit" variant="primary" loading={connectingShopify} className="w-full">
                    {connectingShopify ? t('common.redirecting') : t('onboarding.shopify_connect')}
                  </Button>
                </form>
              )}
              {connectFor === 'woocommerce' && (
                <div className="flex flex-col gap-3">
                  {/* Nu este un formular de autentificare: managerul de parole nu are ce completa aici */}
                  <Label text={t('settings.store_url_label')}>
                    <Input value={storeForm.store_url} onChange={e => { setStoreForm(p => ({ ...p, store_url: e.target.value })); setConnTest(null) }}
                      placeholder={t('onboarding.store_url_placeholder')} name="woo_store_url" autoComplete="url" />
                  </Label>
                  <Label text={t('settings.consumer_key')}>
                    <div className="relative">
                      <Input type={showKeys ? 'text' : 'password'} value={storeForm.consumer_key} placeholder="ck_..." className="pr-10" name="woo_consumer_key" autoComplete="new-password"
                        onChange={e => { setStoreForm(p => ({ ...p, consumer_key: e.target.value })); setConnTest(null) }} />
                      <button type="button" onClick={() => setShowKeys(s => !s)} aria-label={t(showKeys ? 'settings.hide_password' : 'settings.show_password')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-400 hover:text-neutral-700">
                        {showKeys ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                      </button>
                    </div>
                  </Label>
                  <Label text={t('settings.consumer_secret')}>
                    <Input type={showKeys ? 'text' : 'password'} value={storeForm.consumer_secret} placeholder="cs_..." name="woo_consumer_secret" autoComplete="new-password"
                      onChange={e => { setStoreForm(p => ({ ...p, consumer_secret: e.target.value })); setConnTest(null) }} />
                  </Label>
                  {connTest && <Callout tone={connTest.ok ? 'success' : 'danger'}>{connTest.msg}</Callout>}
                  <details className="group rounded-lg bg-neutral-50 px-3 py-2 text-[12px] text-neutral-600 ring-1 ring-inset ring-neutral-200/60">
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-neutral-700"><KeyRound className="size-3.5 text-neutral-400" />{t('settings.how_get_api_keys')}</summary>
                    <ol className="mt-2 space-y-1 leading-relaxed">
                      {t('settings.tutorial_wp_steps').split(',').map(step => <li key={step}>{step}</li>)}
                    </ol>
                  </details>
                  <div className="flex gap-2 pt-1">
                    <Button loading={testingConn} onClick={handleTestConn}>{!testingConn && <Wifi />}{t('settings.test_btn')}</Button>
                    <Button variant="primary" loading={connecting} onClick={handleConnect} className="flex-1">{!connecting && <Plug />}{connecting ? t('common.connecting') : t('onboarding.connect_store')}</Button>
                  </div>
                </div>
              )}
              {keyPlatform && (
                <KeyStoreForm key={keyPlatform} platform={keyPlatform} variant="settings" onConnected={(_, reconnected) => {
                  toast.success(t(reconnected ? 'settings.store_reconnected_msg' : 'settings.store_connected_msg'))
                  closeModals()
                  fetchStore()
                }} />
              )}
            </Modal>

            {/* Magazinele unei platforme: detaliile, sincronizarea, deconectarea */}
            <Modal open={!!manageFor} onOpenChange={open => { if (!open) closeModals() }} width={600}
              icon={manageFor ? <PlatformMark platform={manageFor} /> : undefined}
              title={manageFor ? PLATFORM_NAMES[manageFor] : ''}
              description={manageFor ? t(`settings.int_tag_${manageFor}`) : undefined}>
              {manageFor && (
                <div className="space-y-4">
                  {storesOf(manageFor).map(storeCard)}
                  <button type="button" onClick={() => { const p = manageFor; setManageFor(null); setConnectFor(p) }} className={cn(textActionStyles, 'text-[13px]')}>
                    <Plus />{t('settings.int_add_another', { name: PLATFORM_NAMES[manageFor] })}
                  </button>
                </div>
              )}
            </Modal>

            {/* Google: contul de reclame și Merchant Center (se recitesc la închidere) */}
            <Modal open={googleOpen === 'ads'} onOpenChange={open => { if (!open) closeModals() }} width={560}
              icon={<GoogleProductLogo product="ads" className="size-5" />} title="Google Ads" description={t('settings.int_tag_google_ads')}>
              <GoogleAdsCard />
            </Modal>
            <Modal open={googleOpen === 'merchant'} onOpenChange={open => { if (!open) closeModals() }} width={560}
              icon={<GoogleProductLogo product="merchant" className="size-5" />} title={t('settings.merchant_title')} description={t('settings.int_tag_merchant')}>
              <MerchantCard />
            </Modal>
          </div>
        )}

        {/* ═══════ FACTURARE ═══════ */}
        {tab === 'billing' && <BillingTab />}

        {/* ═══════ SECURITATE ═══════ */}
        {tab === 'security' && (
          <div>
            <Section title={t('settings.change_password')} description={t('settings.update_pw_desc')}>
              <Card>
                <div className="space-y-4 p-5">
                  <Label text={t('settings.current_pw_label')}>
                    <PasswordInput value={pwForm.current} onChange={v => setPwForm(p => ({ ...p, current: v }))} placeholder="••••••••" autoComplete="current-password" />
                  </Label>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <Label text={t('settings.new_pw_label')}>
                        <PasswordInput value={pwForm.new} onChange={v => setPwForm(p => ({ ...p, new: v }))} placeholder={t('settings.pw_min_placeholder')} autoComplete="new-password" />
                      </Label>
                      {pwForm.new && (
                        <div className="mt-2 space-y-1">
                          <div className="flex gap-1">{[1, 2, 3, 4].map(i => <div key={i} className={cn('h-1 flex-1 rounded-full transition-colors', i <= pw.score ? pw.color : 'bg-neutral-100')} />)}</div>
                          <p className="text-[12px] font-medium text-neutral-500">{pw.label}</p>
                        </div>
                      )}
                    </div>
                    <div>
                      <Label text={t('settings.confirm_pw_label')}>
                        <PasswordInput value={pwForm.confirm} onChange={v => setPwForm(p => ({ ...p, confirm: v }))} placeholder={t('settings.pw_repeat_placeholder')} autoComplete="new-password" />
                      </Label>
                      {pwForm.confirm && pwForm.new && (
                        <p className={cn('mt-2 flex items-center gap-1 text-[12px] font-medium', pwForm.new === pwForm.confirm ? 'text-emerald-600' : 'text-red-600')}>
                          {pwForm.new === pwForm.confirm ? <><Check className="size-3.5" />{t('settings.pw_match')}</> : <><X className="size-3.5" />{t('settings.pw_no_match')}</>}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
                <CardFooter>
                  <p className="text-[12px] text-neutral-500">{t('settings.pw_footer')}</p>
                  <Button variant="primary" loading={savingPw} onClick={handleChangePw}>{!savingPw && <Lock />}{savingPw ? t('settings.updating_pw') : t('settings.update_pw_btn')}</Button>
                </CardFooter>
              </Card>
            </Section>

            <Section title={t('settings.active_sessions')} description={t('settings.security_desc')}>
              <Card>
                <div className="flex items-center justify-between gap-3 p-5">
                  <div className="flex items-center gap-3">
                    <span className="relative flex size-2.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex size-2.5 rounded-full bg-emerald-500" /></span>
                    <div>
                      <p className="text-[13px] font-medium text-neutral-900">{t('settings.current_session')}</p>
                      <p className="text-[12px] text-neutral-500">{t('settings.active_now_browser')}</p>
                    </div>
                  </div>
                  <Badge tone="green">{t('settings.active_badge')}</Badge>
                </div>
              </Card>
            </Section>

            <SupportAccess />
          </div>
        )}

        {/* ═══════ PREFERINȚE ═══════ */}
        {tab === 'preferences' && (
          <div>
            <Section title={t('settings.notifications_title')} description={t('settings.notifications_desc')}>
              <Card>
                <ul className="divide-y divide-neutral-100">
                  {[
                    { key: 'emailNotifications' as const, icon: Mail, title: t('settings.pref_email_notifs'), desc: t('settings.pref_email_desc') },
                  ].map(pref => (
                    <li key={pref.key} className="flex items-center justify-between gap-4 px-5 py-4">
                      <div className="flex min-w-0 items-start gap-3">
                        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-neutral-50 text-neutral-500 ring-1 ring-inset ring-neutral-200/70"><pref.icon className="size-4" /></span>
                        <div className="min-w-0">
                          <p className="text-[13px] font-medium text-neutral-900">{pref.title}</p>
                          <p className="text-[12px] leading-relaxed text-neutral-500">{pref.desc}</p>
                        </div>
                      </div>
                      <Switch checked={prefs[pref.key]} label={pref.title} onChange={v => setPrefs(p => ({ ...p, [pref.key]: v }))} />
                    </li>
                  ))}
                </ul>
                <CardFooter>
                  <span />
                  <Button variant="primary" loading={savingPrefs} onClick={handleSavePrefs}>{!savingPrefs && <Check />}{savingPrefs ? t('settings.saving_prefs') : t('settings.save_prefs_btn')}</Button>
                </CardFooter>
              </Card>
            </Section>
          </div>
        )}
      </FadeIn>
    </div>
  )
}

// useSearchParams cere o graniță Suspense la randarea statică
export default function SettingsPage() {
  return <Suspense fallback={null}><SettingsView /></Suspense>
}
