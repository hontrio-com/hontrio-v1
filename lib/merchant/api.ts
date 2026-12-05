import { forgetAccessToken } from '@/lib/google/token-cache'

// =============================================
// Merchant API v1 (REST) — clientul Hontrio pentru Merchant Center-ul omului.
// Content API for Shopping s-a oprit pe 18.08.2026; Merchant API folosește
// același drept OAuth (`auth/content`) pe care îl cere deja conectarea Google.
// Câmpurile vin din definițiile oficiale google/shopping/merchant/*/v1.
// =============================================

const BASE_URL = 'https://merchantapi.googleapis.com'

export class MerchantApiError extends Error {
  constructor(message: string, public httpStatus: number, public reason: string | null) {
    super(message)
  }
}

async function request<T>(path: string, accessToken: string, init: { method?: string; body?: unknown; query?: Record<string, string> } = {}): Promise<T> {
  const url = new URL(`${BASE_URL}/${path}`)
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v)
  const res = await fetch(url, {
    method: init.method || 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: init.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(30000),
  })
  if (res.status === 204) return {} as T
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) forgetAccessToken(accessToken)
  if (!res.ok) {
    const err = (data as { error?: { message?: string; status?: string; details?: { reason?: string }[] } }).error
    throw new MerchantApiError(
      err?.message || `Merchant API: HTTP ${res.status}`, // i18n-ignore: detaliu tehnic (marcă + cod HTTP)
      res.status,
      err?.details?.find(d => d.reason)?.reason || err?.status || null,
    )
  }
  return data as T
}

// ─── Produsele ───────────────────────────────────────────────────────────────

export type McPrice = { amountMicros?: string; currencyCode?: string }

export type McProduct = {
  name: string
  offerId: string
  contentLanguage: string
  feedLabel: string
  /** Sursa principală din care vine produsul. */
  dataSource?: string
  productAttributes?: {
    title?: string
    link?: string
    gtins?: string[]
    mpn?: string
    brand?: string
    price?: McPrice
    availability?: string
    googleProductCategory?: string
    costOfGoodsSold?: McPrice
    customLabel0?: string
    customLabel1?: string
    customLabel2?: string
    customLabel3?: string
    customLabel4?: string
  }
  productStatus?: {
    destinationStatuses?: { reportingContext?: string; approvedCountries?: string[]; pendingCountries?: string[]; disapprovedCountries?: string[] }[]
    itemLevelIssues?: {
      code?: string; severity?: string; resolution?: string; attribute?: string; reportingContext?: string
      description?: string; detail?: string; documentation?: string; applicableCountries?: string[]
    }[]
  }
}

/**
 * Toate produsele procesate ale contului (după regulile și sursele suplimentare).
 * `complete` = s-au citit toate; fără timp destul (`deadline`), lista se oprește și
 * cine o folosește nu trebuie să trateze produsele necitite ca lipsă din Merchant Center.
 */
export async function listProducts(
  accessToken: string, accountId: string, opts: { deadline?: number } = {},
): Promise<{ products: McProduct[]; complete: boolean }> {
  const all: McProduct[] = []
  let pageToken: string | undefined
  do {
    // Ultima pagină cerută trebuie să încapă în timp (o pagină de 1.000 durează câteva secunde)
    if (opts.deadline && Date.now() > opts.deadline - 20_000) return { products: all, complete: false }
    const data = await request<{ products?: McProduct[]; nextPageToken?: string }>(
      `products/v1/accounts/${accountId}/products`, accessToken,
      { query: { pageSize: '1000', ...(pageToken ? { pageToken } : {}) } },
    )
    all.push(...(data.products ?? []))
    pageToken = data.nextPageToken
  } while (pageToken)
  return { products: all, complete: true }
}

/**
 * Contul Google conectat poate citi acest cont Merchant Center? O singură cerere mică (un produs), pe aceeași
 * cale ca sincronizarea. Refuzul lui Google (401, 403, 404) vine ca MerchantApiError.
 */
export async function probeAccount(accessToken: string, accountId: string): Promise<void> {
  await request<{ products?: McProduct[] }>(`products/v1/accounts/${accountId}/products`, accessToken, { query: { pageSize: '1' } })
}

// ─── Sursele de date ─────────────────────────────────────────────────────────

export type DataSourceReference = { self?: boolean; primaryDataSourceName?: string; supplementalDataSourceName?: string }

export type McDataSource = {
  name: string
  dataSourceId?: string
  displayName?: string
  input?: string
  primaryProductDataSource?: { feedLabel?: string; contentLanguage?: string; defaultRule?: { takeFromDataSources?: DataSourceReference[] } }
  supplementalProductDataSource?: { feedLabel?: string; contentLanguage?: string; referencingPrimaryDataSources?: DataSourceReference[] }
}

export async function listDataSources(accessToken: string, accountId: string): Promise<McDataSource[]> {
  const all: McDataSource[] = []
  let pageToken: string | undefined
  do {
    const data = await request<{ dataSources?: McDataSource[]; nextPageToken?: string }>(
      `datasources/v1/accounts/${accountId}/dataSources`, accessToken,
      { query: { pageSize: '1000', ...(pageToken ? { pageToken } : {}) } },
    )
    all.push(...(data.dataSources ?? []))
    pageToken = data.nextPageToken
  } while (pageToken)
  return all
}

/** O sursă suplimentară API fără etichetă și limbă: se aplică oricărei surse principale. */
export function createSupplementalDataSource(accessToken: string, accountId: string, displayName: string): Promise<McDataSource> {
  return request<McDataSource>(`datasources/v1/accounts/${accountId}/dataSources`, accessToken, {
    method: 'POST',
    body: { displayName, supplementalProductDataSource: {} },
  })
}

/** Înlocuiește regula implicită a unei surse principale (lista se trimite întreagă). */
export function setDefaultRule(accessToken: string, primaryName: string, takeFromDataSources: DataSourceReference[]): Promise<McDataSource> {
  return request<McDataSource>(`datasources/v1/${primaryName}`, accessToken, {
    method: 'PATCH',
    query: { updateMask: 'primaryProductDataSource.defaultRule' },
    body: { name: primaryName, primaryProductDataSource: { defaultRule: { takeFromDataSources } } },
  })
}

// ─── Datele trimise de Hontrio (sursa suplimentară) ──────────────────────────

export type ProductInput = {
  offerId: string
  contentLanguage: string
  feedLabel: string
  productAttributes: Record<string, unknown>
}

export function insertProductInput(accessToken: string, accountId: string, dataSource: string, input: ProductInput): Promise<unknown> {
  return request(`products/v1/accounts/${accountId}/productInputs:insert`, accessToken, {
    method: 'POST',
    query: { dataSource },
    body: input,
  })
}

/** Numele codat (base64url fără padding), ca un `offerId` cu „/" sau „~" să nu strice adresa. */
export function productInputName(accountId: string, contentLanguage: string, feedLabel: string, offerId: string): string {
  const encoded = Buffer.from(`${contentLanguage}~${feedLabel}~${offerId}`, 'utf8').toString('base64url')
  return `accounts/${accountId}/productInputs/${encoded}`
}

export function deleteProductInput(accessToken: string, name: string, dataSource: string): Promise<unknown> {
  return request(`products/v1/${name}`, accessToken, { method: 'DELETE', query: { dataSource } })
}

// ─── Rapoartele ──────────────────────────────────────────────────────────────

/** Un rând de raport: o singură cheie, numele tabelei în camelCase (ex. `priceCompetitivenessProductView`). */
export type ReportRow = Record<string, Record<string, unknown> | undefined>

export async function searchReports(accessToken: string, accountId: string, query: string, max = 5000): Promise<ReportRow[]> {
  const all: ReportRow[] = []
  let pageToken: string | undefined
  do {
    const data = await request<{ results?: ReportRow[]; nextPageToken?: string }>(
      `reports/v1/accounts/${accountId}/reports:search`, accessToken,
      { method: 'POST', body: { query, pageSize: 1000, ...(pageToken ? { pageToken } : {}) } },
    )
    all.push(...(data.results ?? []))
    pageToken = data.nextPageToken
  } while (pageToken && all.length < max)
  return all
}

export function priceOf(p: McPrice | undefined): number | null {
  const n = Number(p?.amountMicros)
  return Number.isFinite(n) && p?.amountMicros !== undefined ? n / 1_000_000 : null
}

// ─── Legătura cu Google Ads (accounts/v1: utilizatori și servicii) ──────────

export type McUser = { name?: string; state?: string; accessRights?: string[] }

/** Drepturile contului Google conectat în contul Merchant Center (ADMIN, STANDARD, …). */
export async function getOwnUser(accessToken: string, accountId: string): Promise<McUser> {
  return request<McUser>(`accounts/v1/accounts/${accountId}/users/me`, accessToken)
}

export type McAccountService = {
  /** accounts/{cont}/services/{serviciu} */
  name?: string
  /** providers/GOOGLE_ADS pentru legătura cu Google Ads */
  provider?: string
  /** ID-ul contului Google Ads, la legătura cu Google Ads */
  externalAccountId?: string
  handshake?: { approvalState?: string; actor?: string }
  mutability?: string
}

/** Serviciile contului Merchant Center: legăturile lui cu alte conturi, între ele cea cu Google Ads. */
export async function listAccountServices(accessToken: string, accountId: string): Promise<McAccountService[]> {
  const all: McAccountService[] = []
  let pageToken: string | undefined
  do {
    const data = await request<{ accountServices?: McAccountService[]; nextPageToken?: string }>(
      `accounts/v1/accounts/${accountId}/services`, accessToken, { query: { pageSize: '100', ...(pageToken ? { pageToken } : {}) } })
    all.push(...(data.accountServices ?? []))
    pageToken = data.nextPageToken
  } while (pageToken && all.length < 1000)
  return all
}

/**
 * Cere din Merchant Center legătura cu un cont Google Ads (serviciul „campaigns management”, cu furnizorul
 * GOOGLE_ADS și ID-ul contului Google Ads). Dacă utilizatorul administrează ambele conturi, Google o aprobă
 * singur; altfel cererea așteaptă aprobarea în Google Ads.
 */
export async function proposeAdsLink(accessToken: string, accountId: string, adsCustomerId: string): Promise<McAccountService> {
  return request<McAccountService>(`accounts/v1/accounts/${accountId}/services:propose`, accessToken, {
    method: 'POST',
    body: { provider: 'providers/GOOGLE_ADS', accountService: { campaignsManagement: {}, externalAccountId: adsCustomerId } },
  })
}

/** Aprobă în Merchant Center o cerere de legare primită (trimisă din Google Ads). `name`: accounts/{cont}/services/{serviciu}. */
export async function approveAccountService(accessToken: string, name: string): Promise<void> {
  await request(`accounts/v1/${name}:approve`, accessToken, { method: 'POST', body: {} })
}
