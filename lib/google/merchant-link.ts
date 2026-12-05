// =============================================
// Legarea contului Merchant Center al magazinului de contul lui Google Ads, la
// apăsarea butonului de către om (niciodată din audit, din cron sau de la
// lansare).
//
// Google are două drumuri (ghidul Shopping din Google Ads API):
//   1. legătura directă, din Google Ads (ProductLinkService.CreateProductLink):
//      se face pe loc când utilizatorul administrează ambele conturi;
//   2. cererea trimisă din Merchant Center (Merchant API, services:propose),
//      aprobată apoi în Google Ads (ProductLinkInvitationService) de un
//      administrator al contului. Dacă utilizatorul administrează ambele
//      conturi, Google o aprobă singur.
// O cerere trimisă din Google Ads se aprobă în Merchant Center (services:approve).
// Între un cont Google Ads și unul Merchant Center poate exista o singură
// cerere deschisă, iar una respinsă nu mai poate fi aprobată.
//
// Aici stă doar hotărârea: se citește starea, se face pasul care lipsește și se
// citește din nou. O legătură care există nu se atinge, nimic nu se respinge și
// nimic nu se dezleagă. Înainte de a trimite ceva în numele omului, contul
// Google conectat trebuie să vadă contul Merchant Center. Cererile către Google
// vin din afară (LinkApi), ca hotărârea să poată fi verificată fără Google.
// Fiecare pas rămâne scris, cu codul și mesajul lui Google, pentru jurnal.
// =============================================

export type LinkInvitation = { resourceName: string; merchantId: string; status: string }
export type MerchantService = { name: string; provider: string; externalAccountId: string; approvalState: string; actor: string }

export type LinkApi = {
  /** Conturile Merchant Center legate (legătură aprobată) de contul Google Ads. */
  linkedMerchantIds: () => Promise<string[]>
  /** Cererile de legare cu Merchant Center văzute din contul Google Ads, în orice stare. */
  invitations: () => Promise<LinkInvitation[]>
  /** Drepturile contului Google conectat în contul Merchant Center (ADMIN, STANDARD, …). */
  merchantRights: () => Promise<string[]>
  /** Contul Google conectat poate citi contul Merchant Center (o citire mică de produse). */
  canReadMerchant: () => Promise<void>
  /** Legăturile contului Merchant Center, văzute din el. */
  services: () => Promise<MerchantService[]>
  createLink: () => Promise<void>
  acceptInvitation: (resourceName: string) => Promise<void>
  propose: () => Promise<void>
  approveService: (name: string) => Promise<void>
  wait: (ms: number) => Promise<void>
}

export type LinkAction = 'create_link' | 'accept_invitation' | 'propose' | 'approve_service'
export type LinkStepName = LinkAction | 'read_links' | 'read_invitations' | 'read_rights' | 'read_merchant' | 'read_services'

export type LinkStep = {
  step: LinkStepName
  ok: boolean
  /** Codul HTTP al refuzului (null = Google nu a răspuns: timp depășit sau rețea). */
  status: number | null
  code: string | null
  message: string | null
  /** Ce s-a aflat la o citire reușită, pe scurt. */
  note?: string
}

export type LinkOutcome =
  /** Conturile erau deja legate: nu s-a trimis nimic. */
  | 'already_linked'
  /** Legătura s-a făcut acum. */
  | 'linked'
  /** Cererea există și așteaptă aprobarea unui administrator al contului Google Ads. */
  | 'pending_ads'
  /** Cererea (trimisă din Google Ads) așteaptă aprobarea în Merchant Center. */
  | 'pending_merchant'
  /** Contul Google conectat nu vede contul Merchant Center: nu s-a trimis nimic. */
  | 'merchant_no_access'
  /** Contul Google conectat nu este administrator în Merchant Center. */
  | 'merchant_not_admin'
  /** Google a refuzat din alt motiv (codul și mesajul lui, în `detail`). */
  | 'refused'
  /** Google nu a răspuns limpede: nu se știe dacă legătura s-a făcut. */
  | 'unknown'

export type LinkResult = {
  outcome: LinkOutcome
  /** Legătura se vede la citirea din Google Ads (altfel Google o arată cu o mică întârziere). */
  seen: boolean
  /** Ce a răspuns Google la pasul care a oprit legarea, cu ID-urile ascunse. */
  detail: string | null
  steps: LinkStep[]
}

const OPEN_INVITATION = ['PENDING_APPROVAL', 'REQUESTED']
const ACTIONS: readonly LinkStepName[] = ['create_link', 'accept_invitation', 'propose', 'approve_service']
/** Pașii după care, dacă Google îi confirmă, legătura există. */
const MAKES_LINK: readonly LinkStepName[] = ['create_link', 'accept_invitation', 'approve_service']
const ADS_PROVIDER = 'providers/GOOGLE_ADS'
/** Citirile de după un pas reușit și pauza dintre ele: legătura poate apărea cu întârziere. */
const READS_AFTER_SUCCESS = 4
const WAIT_MS = 3000

const digits = (s: string) => s.replace(/\D/g, '')

/** ID-urile (șiruri lungi de cifre) rămân cu ultimele 4 cifre, iar adresele de e-mail dispar: pentru jurnal și erori. */
export function maskIds(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[e-mail]')
    .replace(/\d[\d-]{5,}\d/g, run => {
      const d = digits(run)
      return d.length >= 7 ? `…${d.slice(-4)}` : run
    })
}

/** Ce a spus Google într-o eroare (GoogleAdsApiError: httpStatus + errorCode; MerchantApiError: httpStatus + reason). */
function failure(err: unknown): Pick<LinkStep, 'status' | 'code' | 'message'> {
  const e = (err ?? {}) as { httpStatus?: unknown; errorCode?: unknown; reason?: unknown; message?: unknown }
  return {
    status: typeof e.httpStatus === 'number' ? e.httpStatus : null,
    code: typeof e.errorCode === 'string' ? e.errorCode : typeof e.reason === 'string' ? e.reason : null,
    message: maskIds(String(e.message ?? err)).slice(0, 300),
  }
}

/** Google a refuzat limpede: nu un timp depășit, o eroare a lui, prea multe cereri ori un token expirat. */
const definitive = (s: Pick<LinkStep, 'status'>) => s.status !== null && s.status >= 400 && s.status < 500 && ![401, 408, 429].includes(s.status)
/** „Legătura există deja”, spus de Google la crearea ei. */
const linkExists = (s: LinkStep) => !s.ok && /(^|[^A-Z])LINK_EXISTS/.test(s.code ?? '')
const detailOf = (s: LinkStep | null | undefined) => (s && !s.ok ? [s.code, s.message].filter(Boolean).join(' · ').slice(0, 240) || null : null)

const describeServices = (list: MerchantService[]) =>
  list.filter(s => s.provider === ADS_PROVIDER).map(s => `${s.externalAccountId}:${s.approvalState}/${s.actor}`).join(',') || `none of ${list.length}`

/**
 * Pasul următor, după starea citită și după pașii făcuți deja (null = nu mai e nimic de trimis).
 * Fiecare pas se face cel mult o dată.
 */
export function nextLinkAction(invitation: LinkInvitation | null, steps: LinkStep[]): LinkAction | null {
  const of = (a: LinkAction) => steps.find(s => s.step === a) ?? null
  // Google a confirmat un pas care face legătura: nu se mai trimite nimic peste el
  if (steps.some(s => (s.ok && MAKES_LINK.includes(s.step)) || linkExists(s))) return null
  // Un pas la care Google nu a răspuns limpede: nu se știe ce a rămas în urma lui
  if (steps.some(s => ACTIONS.includes(s.step) && !s.ok && !definitive(s))) return null
  // Cererea a venit din Merchant Center: se aprobă în Google Ads
  if (invitation?.status === 'PENDING_APPROVAL') return of('accept_invitation') ? null : 'accept_invitation'
  // Cererea a plecat din Google Ads: se aprobă în Merchant Center
  if (invitation?.status === 'REQUESTED') return of('approve_service') ? null : 'approve_service'
  // Nimic deschis: întâi legătura directă (un refuz nu lasă nimic în urmă), apoi cererea din Merchant Center
  if (!of('create_link')) return 'create_link'
  if (!of('propose')) return 'propose'
  return null
}

/** Ce i se spune omului când legătura nu se vede, după pașii făcuți și după ultima stare citită. */
export function classifyLink(steps: LinkStep[], invitation: LinkInvitation | null, rights: string[] | null): { outcome: LinkOutcome; detail: string | null } {
  const of = (a: LinkStepName) => steps.find(s => s.step === a) ?? null
  const acted = steps.filter(s => ACTIONS.includes(s.step))
  // Google a confirmat un pas care face legătura, dar citirea nu o arată încă
  if (acted.some(s => (s.ok && MAKES_LINK.includes(s.step)) || linkExists(s))) return { outcome: 'linked', detail: null }
  const refused = [...acted].reverse().find(s => !s.ok) ?? null
  if (refused && !definitive(refused)) return { outcome: 'unknown', detail: detailOf(refused) }
  if (invitation?.status === 'PENDING_APPROVAL') return { outcome: 'pending_ads', detail: detailOf(of('accept_invitation')) }
  if (invitation?.status === 'REQUESTED') return { outcome: 'pending_merchant', detail: detailOf(of('approve_service')) }
  const proposed = of('propose')
  // Cererea a plecat din Merchant Center, dar nu se vede încă în Google Ads
  if (proposed?.ok) return { outcome: 'pending_ads', detail: null }
  // Fără rolul de administrator în Merchant Center nu merge niciunul dintre drumuri
  if (proposed && (rights ? !rights.includes('ADMIN') : /ADMIN/.test(proposed.code ?? ''))) return { outcome: 'merchant_not_admin', detail: detailOf(proposed) }
  return { outcome: 'refused', detail: detailOf(refused) }
}

export async function linkMerchant(api: LinkApi, ids: { merchantId: string; customerId: string }): Promise<LinkResult> {
  const steps: LinkStep[] = []
  const run = async <T>(step: LinkStepName, call: () => Promise<T>, note?: (value: T) => string): Promise<{ ok: true; value: T } | { ok: false }> => {
    try {
      const value = await call()
      steps.push({ step, ok: true, status: null, code: null, message: null, ...(note ? { note: maskIds(note(value)) } : {}) })
      return { ok: true, value }
    } catch (err) {
      steps.push({ step, ok: false, ...failure(err) })
      return { ok: false }
    }
  }
  const last = () => steps[steps.length - 1]
  const done = (outcome: LinkOutcome, seen: boolean, detail: string | null = null): LinkResult => ({ outcome, seen, detail, steps })

  type State = { linked: boolean; invitation: LinkInvitation | null }
  /** Starea legăturii, văzută din Google Ads (null = nu s-a putut citi). */
  const readState = async (): Promise<State | null> => {
    const links = await run('read_links', api.linkedMerchantIds, list => `${list.length}`)
    if (!links.ok) return null
    if (links.value.includes(ids.merchantId)) return { linked: true, invitation: null }
    const invitations = await run('read_invitations', api.invitations,
      list => list.filter(i => i.merchantId === ids.merchantId).map(i => i.status).join(',') || 'none')
    const open = invitations.ok ? invitations.value.find(i => i.merchantId === ids.merchantId && OPEN_INVITATION.includes(i.status)) ?? null : null
    return { linked: false, invitation: open }
  }

  let state = await readState()
  if (!state) return done(definitive(last()) ? 'refused' : 'unknown', false, detailOf(last()))
  if (state.linked) return done('already_linked', true)

  let rights: string[] | null = null
  let accessChecked = false
  /** Contul Google conectat vede contul Merchant Center? Dacă nu, nu se trimite nimic în numele lui. */
  const withoutAccess = async (): Promise<LinkResult | null> => {
    if (accessChecked) return null
    const own = await run('read_rights', api.merchantRights, r => r.join(',') || 'none')
    if (own.ok) rights = own.value
    else {
      // Drepturile nu s-au putut citi (de exemplu acces printr-un cont de manager): hotărăște citirea contului
      const read = await run('read_merchant', api.canReadMerchant)
      if (!read.ok) return done(definitive(last()) ? 'merchant_no_access' : 'unknown', false, detailOf(last()))
    }
    accessChecked = true
    return null
  }

  const perform = async (action: LinkAction, invitation: LinkInvitation | null): Promise<boolean> => {
    if (action === 'create_link') return (await run('create_link', api.createLink)).ok
    if (action === 'propose') return (await run('propose', api.propose)).ok
    if (action === 'accept_invitation') return (await run('accept_invitation', () => api.acceptInvitation(invitation!.resourceName))).ok
    // Cererea a plecat din Google Ads: se aprobă în Merchant Center, unde trebuie întâi găsită
    const services = await run('read_services', api.services, describeServices)
    if (!services.ok) {
      const { status, code, message } = last()
      steps.push({ step: 'approve_service', ok: false, status, code, message })
      return false
    }
    const pending = services.value.find(s => s.provider === ADS_PROVIDER && digits(s.externalAccountId) === ids.customerId && s.approvalState === 'PENDING')
    if (!pending) {
      steps.push({ step: 'approve_service', ok: false, status: 404, code: 'SERVICE_NOT_FOUND', message: null })
      return false
    }
    return (await run('approve_service', () => api.approveService(pending.name))).ok
  }

  for (let i = 0; i < 4; i++) {
    const action = nextLinkAction(state.invitation, steps)
    if (!action) break
    // Aprobarea în Google Ads a unei cereri primite nu trimite nimic în Merchant Center
    if (action !== 'accept_invitation') {
      const stop = await withoutAccess()
      if (stop) return stop
    }
    const sent = await perform(action, state.invitation)
    let next: State | null = null
    for (let read = 0; read < (sent ? READS_AFTER_SUCCESS : 1); read++) {
      if (read) await api.wait(WAIT_MS)
      next = await readState()
      // Gata de mers mai departe: legătura se vede, citirea nu a reușit sau cererea trimisă a apărut
      if (!next || next.linked || (action === 'propose' && next.invitation)) break
    }
    if (next?.linked) return done('linked', true)
    // Starea nu s-a mai putut citi: se judecă după pașii făcuți
    if (!next) break
    state = next
  }

  // Legătura nu se vede: ce spune Merchant Center despre ea rămâne în jurnal
  if (accessChecked && !steps.some(s => s.step === 'read_services')) await run('read_services', api.services, describeServices)
  return { ...classifyLink(steps, state.invitation, rights), seen: false, steps }
}
