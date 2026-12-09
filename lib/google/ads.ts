import { forgetAccessToken } from './token-cache'
import { pacificDay } from './quota'

// =============================================
// Google Ads API (REST) — client minimal
// https://developers.google.com/google-ads/api/rest/overview
// =============================================

const API_VERSION = process.env.GOOGLE_ADS_API_VERSION || 'v26'
const BASE_URL = `https://googleads.googleapis.com/${API_VERSION}`

/** O eroare din lista `GoogleAdsFailure.errors`, cu operația și câmpul vinovat. */
export type GoogleAdsErrorDetail = {
  code: string | null
  message: string
  /** ex: 'mutate_operations[3].campaign_operation.create.shopping_setting.merchant_id' */
  path: string | null
}

export class GoogleAdsApiError extends Error {
  constructor(
    message: string,
    public httpStatus: number,
    // ex: 'authorizationError.USER_PERMISSION_DENIED'
    public errorCode: string | null,
    public details: GoogleAdsErrorDetail[] = [],
  ) {
    super(message)
  }
}

/** "123-456-7890" / "customers/1234567890" → "1234567890" */
export function normalizeCustomerId(id: string): string {
  return id.replace(/^customers\//, '').replace(/-/g, '')
}

/** "1234567890" → "123-456-7890", cum apare în interfața Google Ads */
export function formatCustomerId(id: string): string {
  return id.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3')
}

async function request<T>(
  path: string,
  accessToken: string,
  init: { method?: string; body?: unknown; loginCustomerId?: string | null; timeoutMs?: number } = {},
): Promise<T> {
  // Fără header `developer-token`: tokenurile au fost retrase pe 9 sept. 2026.
  // Nivelul de acces vine din proiectul Google Cloud al clientului OAuth.
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }
  if (init.loginCustomerId) headers['login-customer-id'] = init.loginCustomerId

  let res: Response
  try {
    res = await fetch(`${BASE_URL}/${path}`, {
      method: init.method || 'GET',
      headers,
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 30000),
    })
  } catch (err) {
    // Fără răspuns (timp depășit, conexiune căzută): cererea poate să fi ajuns la Google, deci se numără
    await countUsage(path, init.body, null, true)
    throw err
  }
  const data = await res.json().catch(() => ({}))
  const error = res.ok ? null : parseError(res.status, data)
  await countUsage(path, init.body, error?.errorCode ?? null, !!error)
  if (res.status === 401) forgetAccessToken(accessToken)
  if (error) throw error
  return data as T
}

/** Felul cererii în api_usage și câte operații numără Google pentru ea. */
export function usageOf(path: string, body: unknown, errorCode: string | null): { kind: 'search' | 'mutate' | 'other' | 'refused'; operations: number } {
  const mutation = path.endsWith(':mutate')
  const search = path.endsWith(':search')
  // Paginile următoare ale unei căutări (cu next_page_token) nu se numără la Google
  const nextPage = search && !!(body as { pageToken?: string } | undefined)?.pageToken
  const operations = nextPage ? 0 : mutation ? ((body as { mutateOperations?: unknown[] } | undefined)?.mutateOperations?.length ?? 1) : 1
  // O cerere refuzată pentru limită nu s-a aplicat: se ține separat, ca să nu umfle ziua
  if (errorCode === 'quotaError.RESOURCE_EXHAUSTED') return { kind: 'refused', operations }
  return { kind: mutation ? 'mutate' : search ? 'search' : 'other', operations }
}

/**
 * Cererile și operațiile către Google Ads API, pe zi (api_usage), față de limita zilnică a accesului Basic:
 * o căutare este o operație (paginile următoare nu se numără), iar o modificare are câte o operație pentru
 * fiecare schimbare din ea, și la verificarea fără efect (validateOnly). Ziua este cea din Pacific, ca a
 * limitei (lib/google/quota.ts). Un contor care nu se poate scrie nu oprește cererea.
 */
async function countUsage(path: string, body: unknown, errorCode: string | null, failed: boolean): Promise<void> {
  try {
    const { kind, operations } = usageOf(path, body, errorCode)
    // Importul aici: modulul se folosește și din pagini, iar clientul bazei de date rămâne doar pe server
    const { createAdminClient } = await import('@/lib/supabase/admin')
    await createAdminClient().rpc('api_usage_bump', { p_day: pacificDay(), p_kind: kind, p_operations: operations, p_error: failed })
  } catch {
    // contorul nu oprește cererea
  }
}

type ApiErrorBody = {
  error?: {
    message?: string
    details?: {
      errors?: {
        errorCode?: Record<string, string>
        message?: string
        location?: { fieldPathElements?: { fieldName?: string; index?: number }[] }
      }[]
    }[]
  }
}

function codeOf(errorCode: Record<string, string> | undefined): string | null {
  const [group, value] = Object.entries(errorCode || {})[0] || []
  return group ? `${group}.${value}` : null
}

function parseError(status: number, data: ApiErrorBody): GoogleAdsApiError {
  const failure = data?.error?.details?.find(d => Array.isArray(d?.errors))
  const details: GoogleAdsErrorDetail[] = (failure?.errors || []).map(e => ({
    code: codeOf(e.errorCode),
    message: e.message || '',
    path: e.location?.fieldPathElements?.length
      ? e.location.fieldPathElements.map(p => `${p.fieldName ?? '?'}${p.index !== undefined ? `[${p.index}]` : ''}`).join('.')
      : null,
  }))
  const first = details[0]
  const message = first?.message || data?.error?.message || `Google Ads API: HTTP ${status}` // i18n-ignore: detaliu tehnic (marcă + cod HTTP)
  return new GoogleAdsApiError(message, status, first?.code ?? null, details)
}

// ─── Modificări (GoogleAdsService.Mutate) ─────────────────────────────────────

/** O operație din `mutateOperations`, în forma REST: `{ campaignOperation: { create: {...} } }`. */
export type MutateOperation = Record<string, unknown>
/** Răspunsul unei operații: `{ campaignResult: { resourceName } }`. */
export type MutateOperationResponse = Record<string, { resourceName?: string } | undefined>

/**
 * Trimite operațiile într-o singură cerere. Implicit atomic (`partialFailure: false`):
 * ori se aplică toate, ori niciuna. `validateOnly` verifică tot fără să creeze
 * nimic și întoarce aceleași erori.
 */
export async function mutate(
  accessToken: string,
  customerId: string,
  operations: MutateOperation[],
  opts: { loginCustomerId?: string | null; validateOnly?: boolean; timeoutMs?: number } = {},
): Promise<MutateOperationResponse[]> {
  const data = await request<{ mutateOperationResponses?: MutateOperationResponse[] }>(
    `customers/${customerId}/googleAds:mutate`,
    accessToken,
    {
      method: 'POST',
      body: { mutateOperations: operations, partialFailure: false, validateOnly: !!opts.validateOnly },
      loginCustomerId: opts.loginCustomerId,
      timeoutMs: opts.timeoutMs,
    },
  )
  return data.mutateOperationResponses || []
}

/** Resursa creată de o operație, ex. 'customers/1/campaigns/22' → '22'. */
export function idFromResourceName(resourceName: string | undefined): string | null {
  if (!resourceName) return null
  const last = resourceName.split('/').pop() || ''
  // assetGroupListingGroupFilters/{grup}~{filtru}: ID-ul e partea de după „~"
  return last.includes('~') ? last.split('~').pop() || null : last || null
}

/** micros (int64 ca text sau număr) → sumă în moneda contului. */
export function fromMicros(v: string | number | null | undefined): number {
  const n = Number(v)
  return Number.isFinite(n) ? n / 1_000_000 : 0
}

/**
 * Sumă → micros, multiplu de unitatea facturabilă a monedei
 * (`currency_constant.billable_unit_micros`: 10.000 = 0,01 la RON și EUR).
 */
export function toMicros(amount: number, billableUnitMicros = 10_000): string {
  const unit = billableUnitMicros > 0 ? billableUnitMicros : 10_000
  return String(Math.max(1, Math.round((amount * 1_000_000) / unit)) * unit)
}

/**
 * Unitatea facturabilă a monedelor Google Ads, citită o dată (currency_constant, 9 dec. 2026): 122 de monede au
 * 0,01 (10.000 de micro), acestea au 0,001 sau 1. Cu tabelul în cod, nicio lansare și nicio schimbare de buget
 * nu mai cheltuie o operație pe ea; o monedă necunoscută se citește ca înainte.
 */
const KNOWN_UNITS: Record<string, number> = {
  ...Object.fromEntries('BHD IQD KWD LYD OMR'.split(' ').map(c => [c, 1_000])),
  ...Object.fromEntries('CLP COP DJF GNF IDR ISK JPY KRW PKR PYG ROL RSD RWF TRL UGX VND VUV XAF XOF XPF'.split(' ').map(c => [c, 1_000_000])),
  ...Object.fromEntries(('AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY CRC CSD CVE CZK '
    + 'DEM DKK DOP DZD EEK EGP ETB EUR FJD FRF GBP GEL GHS GIP GMD GTQ GYD HKD HNL HRK HUF ILS INR JMD JOD KES KGS KHR KYD KZT LAK LBP LKR LTL MAD '
    + 'MDL MGA MKD MMK MNT MOP MRU MTL MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PLN QAR RON RUB SAR SCR SEK SGD SIT SKK SRD '
    + 'STN SVC THB TJS TND TRY TTD TWD TZS UAH USD UYU UZS VEB VEF VES WST XCD YER ZAR ZMW').split(' ').map(c => [c, 10_000])),
}

const unitCache = new Map<string, number>(Object.entries(KNOWN_UNITS))

/** Unitatea facturabilă a monedei contului; 0,01 dacă Google nu răspunde. */
export async function billableUnitMicros(accessToken: string, customerId: string, currency: string, loginCustomerId?: string | null): Promise<number> {
  const code = currency.toUpperCase()
  const cached = unitCache.get(code)
  if (cached) return cached
  try {
    const [row] = await search<{ currencyConstant?: { billableUnitMicros?: string } }>(accessToken, customerId,
      // i18n-ignore: interogare tehnică (GAQL)
      `SELECT currency_constant.code, currency_constant.billable_unit_micros FROM currency_constant WHERE currency_constant.code = '${code.replace(/[^A-Z]/g, '')}'`,
      loginCustomerId)
    const unit = Number(row?.currencyConstant?.billableUnitMicros) || 10_000
    unitCache.set(code, unit)
    return unit
  } catch {
    return 10_000
  }
}

/** Rulează o interogare GAQL și întoarce toate rândurile (cu paginare). */
export async function search<T>(
  accessToken: string,
  customerId: string,
  query: string,
  loginCustomerId?: string | null,
): Promise<T[]> {
  const rows: T[] = []
  let pageToken: string | undefined
  do {
    const data = await request<{ results?: T[]; nextPageToken?: string }>(
      `customers/${customerId}/googleAds:search`,
      accessToken,
      { method: 'POST', body: { query, ...(pageToken ? { pageToken } : {}) }, loginCustomerId },
    )
    rows.push(...(data.results || []))
    pageToken = data.nextPageToken
  } while (pageToken)
  return rows
}

/** ID-urile conturilor la care utilizatorul are acces direct. */
export async function listAccessibleCustomers(accessToken: string): Promise<string[]> {
  const data = await request<{ resourceNames?: string[] }>('customers:listAccessibleCustomers', accessToken)
  return (data.resourceNames || []).map(normalizeCustomerId)
}

// ─── Descoperirea conturilor ──────────────────────────────────────────────────

export type DiscoveredAccount = {
  customerId: string
  loginCustomerId: string | null
  descriptiveName: string | null
  currencyCode: string | null
  timeZone: string | null
  isManager: boolean
  isTestAccount: boolean
  status: string | null
}

export const MAX_ACCOUNTS = 200

// Câmpurile comune din resursele `customer` și `customer_client` (REST, camelCase)
type CustomerFields = {
  id?: string
  descriptiveName?: string
  currencyCode?: string
  timeZone?: string
  manager?: boolean
  testAccount?: boolean
  status?: string
}

/**
 * Toate conturile Google Ads pe care utilizatorul le poate folosi:
 * conturile cu acces direct + conturile client de sub conturile manager (nivelul 1).
 * Erorile per cont sunt colectate, nu opresc descoperirea.
 */
export async function discoverAccounts(accessToken: string): Promise<{ accounts: DiscoveredAccount[]; errors: GoogleAdsApiError[] }> {
  const accounts = new Map<string, DiscoveredAccount>()
  const errors: GoogleAdsApiError[] = []

  const ids = await listAccessibleCustomers(accessToken)

  for (const id of ids) {
    if (accounts.size >= MAX_ACCOUNTS) break
    try {
      const [row] = await search<{ customer?: CustomerFields }>(accessToken, id, `
        SELECT customer.id, customer.descriptive_name, customer.currency_code,
               customer.time_zone, customer.manager, customer.test_account, customer.status
        FROM customer`)
      const c = row?.customer
      if (!c) continue

      if (!accounts.has(id)) {
        accounts.set(id, {
          customerId: id,
          loginCustomerId: null,
          descriptiveName: c.descriptiveName ?? null,
          currencyCode: c.currencyCode ?? null,
          timeZone: c.timeZone ?? null,
          isManager: !!c.manager,
          isTestAccount: !!c.testAccount,
          status: c.status ?? null,
        })
      }

      if (c.manager) {
        const children = await search<{ customerClient?: CustomerFields }>(accessToken, id, `
          SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code,
                 customer_client.time_zone, customer_client.manager, customer_client.test_account,
                 customer_client.status
          FROM customer_client
          WHERE customer_client.level = 1`, id)
        for (const r of children) {
          const cc = r.customerClient
          if (!cc?.id) continue
          const childId = String(cc.id)
          if (accounts.has(childId) || accounts.size >= MAX_ACCOUNTS) continue
          accounts.set(childId, {
            customerId: childId,
            loginCustomerId: id,
            descriptiveName: cc.descriptiveName ?? null,
            currencyCode: cc.currencyCode ?? null,
            timeZone: cc.timeZone ?? null,
            isManager: !!cc.manager,
            isTestAccount: !!cc.testAccount,
            status: cc.status ?? null,
          })
        }
      }
    } catch (err) {
      if (err instanceof GoogleAdsApiError) errors.push(err)
      else throw err
    }
  }

  return { accounts: [...accounts.values()], errors }
}

// ─── Legătura cu Merchant Center (ProductLinkService, ProductLinkInvitationService) ───

/**
 * Leagă direct un cont Merchant Center de contul Google Ads. Google o face pe loc doar când utilizatorul
 * administrează ambele conturi; altfel refuză (productLinkError) și nu rămâne nimic în urmă.
 */
export async function createMerchantLink(accessToken: string, customerId: string, merchantId: string, loginCustomerId?: string | null): Promise<string | null> {
  const data = await request<{ resourceName?: string }>(`customers/${customerId}/productLinks:create`, accessToken, {
    method: 'POST', body: { productLink: { merchantCenter: { merchantCenterId: merchantId } } }, loginCustomerId,
  })
  return data.resourceName ?? null
}

/** Acceptă o cerere de legare primită în contul Google Ads (trimisă din Merchant Center). */
export async function acceptLinkInvitation(accessToken: string, customerId: string, resourceName: string, loginCustomerId?: string | null): Promise<void> {
  await request(`customers/${customerId}/productLinkInvitations:update`, accessToken, {
    method: 'POST', body: { resourceName, productLinkInvitationStatus: 'ACCEPTED' }, loginCustomerId,
  })
}
