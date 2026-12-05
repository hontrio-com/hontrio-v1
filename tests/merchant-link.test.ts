import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyLink, linkMerchant, maskIds, nextLinkAction, type LinkApi, type LinkInvitation, type LinkStep, type MerchantService } from '@/lib/google/merchant-link'

// Legarea Merchant Center de Google Ads: hotărârea pasului următor și rezultatul spus omului, cu Google înlocuit
// de un cont închipuit. `calls` ține cererile care schimbă ceva la Google, în ordinea lor.

const MERCHANT = '5551234567'
const CUSTOMER = '1234567890'
const ids = { merchantId: MERCHANT, customerId: CUSTOMER }

/** O eroare cum o aruncă lib/google/ads (httpStatus + errorCode) sau lib/merchant/api (httpStatus + reason). */
const refusal = (httpStatus: number, code: string, message = code) => Object.assign(new Error(message), { httpStatus, errorCode: code })
const merchantRefusal = (httpStatus: number, reason: string, message = reason) => Object.assign(new Error(message), { httpStatus, reason })

type World = {
  linked: string[]
  invitations: LinkInvitation[]
  services: MerchantService[]
  rights: string[] | Error
  readable: true | Error
  create: 'link' | 'nothing' | Error
  propose: 'invite' | 'link' | 'nothing' | Error
  accept: 'link' | Error
  approve: 'link' | Error
  /** Legătura apare abia după atâtea citiri de la pasul reușit. */
  delay: number
}

function world(over: Partial<World> = {}) {
  const w: World = {
    linked: [], invitations: [], services: [], rights: ['ADMIN'], readable: true,
    create: 'link', propose: 'invite', accept: 'link', approve: 'link', delay: 0, ...over,
  }
  const calls: string[] = []
  let pendingLink = false
  let readsLeft = 0
  const link = () => { pendingLink = true; readsLeft = w.delay }
  const api: LinkApi = {
    linkedMerchantIds: async () => {
      if (pendingLink && readsLeft-- <= 0) { w.linked = [...w.linked, MERCHANT]; pendingLink = false }
      return w.linked
    },
    invitations: async () => w.invitations,
    merchantRights: async () => { if (w.rights instanceof Error) throw w.rights; return w.rights },
    canReadMerchant: async () => { if (w.readable instanceof Error) throw w.readable },
    services: async () => w.services,
    createLink: async () => {
      calls.push('create_link')
      if (w.create instanceof Error) throw w.create
      if (w.create === 'link') link()
    },
    acceptInvitation: async resourceName => {
      calls.push(`accept:${resourceName}`)
      if (w.accept instanceof Error) throw w.accept
      w.invitations = w.invitations.map(i => (i.resourceName === resourceName ? { ...i, status: 'ACCEPTED' } : i))
      link()
    },
    propose: async () => {
      calls.push('propose')
      if (w.propose instanceof Error) throw w.propose
      if (w.propose === 'link') link()
      if (w.propose === 'invite') w.invitations = [...w.invitations, { resourceName: 'customers/1/productLinkInvitations/9', merchantId: MERCHANT, status: 'PENDING_APPROVAL' }]
    },
    approveService: async name => {
      calls.push(`approve:${name}`)
      if (w.approve instanceof Error) throw w.approve
      link()
    },
    wait: async () => {},
  }
  return { api, calls, w }
}

const step = (name: LinkStep['step'], over: Partial<LinkStep> = {}): LinkStep => ({ step: name, ok: true, status: null, code: null, message: null, ...over })
const pending: LinkInvitation = { resourceName: 'customers/1/productLinkInvitations/7', merchantId: MERCHANT, status: 'PENDING_APPROVAL' }

test('conturile deja legate: nu se trimite nimic', async () => {
  const { api, calls } = world({ linked: [MERCHANT] })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'already_linked')
  assert.equal(r.seen, true)
  assert.deepEqual(calls, [])
})

test('administrator în ambele conturi: legătura directă, dintr-o singură cerere', async () => {
  const { api, calls } = world()
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.equal(r.seen, true)
  assert.deepEqual(calls, ['create_link'])
})

test('legătura apare cu întârziere: se mai citește înainte de răspuns', async () => {
  const { api } = world({ delay: 2 })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.equal(r.seen, true)
})

test('Google confirmă legătura, dar citirea nu o arată încă: legată, cu „se vede în curând”', async () => {
  const { api, calls } = world({ delay: 99 })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.equal(r.seen, false)
  assert.deepEqual(calls, ['create_link'])
})

test('legătura directă refuzată: cererea pleacă din Merchant Center și se aprobă în Google Ads', async () => {
  const { api, calls } = world({ create: refusal(403, 'productLinkError.CREATION_NOT_PERMITTED') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.deepEqual(calls, ['create_link', 'propose', 'accept:customers/1/productLinkInvitations/9'])
})

test('cererea din Merchant Center aprobată de Google pe loc: fără pasul din Google Ads', async () => {
  const { api, calls } = world({ create: refusal(400, 'productLinkError.CREATION_NOT_PERMITTED'), propose: 'link' })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.deepEqual(calls, ['create_link', 'propose'])
})

test('fără drept de aprobare în Google Ads: cererea rămâne trimisă și omul află cine o aprobă', async () => {
  const { api, calls } = world({
    create: refusal(403, 'productLinkError.CREATION_NOT_PERMITTED'),
    accept: refusal(403, 'productLinkInvitationError.PERMISSION_DENIED', 'The customer 123-456-7890 does not have the permission'),
  })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'pending_ads')
  assert.equal(r.seen, false)
  assert.match(r.detail ?? '', /PERMISSION_DENIED/)
  assert.doesNotMatch(r.detail ?? '', /123-456-7890/)
  assert.deepEqual(calls, ['create_link', 'propose', 'accept:customers/1/productLinkInvitations/9'])
})

test('fără rol de administrator în Merchant Center: se spune limpede, nimic nu rămâne în urmă', async () => {
  const { api, calls } = world({
    rights: ['STANDARD'],
    create: refusal(403, 'productLinkError.CREATION_NOT_PERMITTED'),
    propose: merchantRefusal(403, 'PERMISSION_DENIED_ADMIN'),
  })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'merchant_not_admin')
  assert.deepEqual(calls, ['create_link', 'propose'])
})

test('administrator în Merchant Center, dar Google refuză din alt motiv: refuzul lui, nu „nu ești administrator”', async () => {
  const { api } = world({
    create: refusal(403, 'productLinkError.CREATION_NOT_PERMITTED'),
    propose: merchantRefusal(403, 'PERMISSION_DENIED_NOT_ALLOWLISTED_TO_LINK_ACCOUNT'),
  })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'refused')
  assert.match(r.detail ?? '', /NOT_ALLOWLISTED/)
})

test('contul Google conectat nu vede contul Merchant Center: nu se trimite nimic', async () => {
  const { api, calls } = world({ rights: merchantRefusal(403, 'PERMISSION_DENIED'), readable: merchantRefusal(403, 'PERMISSION_DENIED') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'merchant_no_access')
  assert.deepEqual(calls, [])
})

test('drepturile nu se pot citi, dar contul se vede: legarea merge mai departe', async () => {
  const { api, calls } = world({ rights: merchantRefusal(401, 'GCP_NOT_REGISTERED') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.deepEqual(calls, ['create_link'])
})

test('Merchant Center nu răspunde la verificarea accesului: nu se trimite nimic', async () => {
  const { api, calls } = world({ rights: new Error('timeout'), readable: new Error('timeout') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'unknown')
  assert.deepEqual(calls, [])
})

test('cerere primită în Google Ads: se aprobă, fără altă cerere și fără verificarea Merchant Center', async () => {
  const { api, calls } = world({ invitations: [pending], rights: merchantRefusal(403, 'PERMISSION_DENIED'), readable: merchantRefusal(403, 'PERMISSION_DENIED') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.deepEqual(calls, ['accept:customers/1/productLinkInvitations/7'])
})

test('cerere trimisă din Google Ads: se aprobă în Merchant Center', async () => {
  const { api, calls } = world({
    invitations: [{ ...pending, status: 'REQUESTED' }],
    services: [
      { name: 'accounts/5/services/1', provider: 'providers/GOOGLE_ADS', externalAccountId: '999-999-9999', approvalState: 'PENDING', actor: 'OTHER_PARTY' },
      { name: 'accounts/5/services/2', provider: 'providers/GOOGLE_ADS', externalAccountId: '123-456-7890', approvalState: 'PENDING', actor: 'OTHER_PARTY' },
    ],
  })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.deepEqual(calls, ['approve:accounts/5/services/2'])
})

test('cerere trimisă din Google Ads, negăsită în Merchant Center: rămâne de aprobat acolo', async () => {
  const { api, calls } = world({ invitations: [{ ...pending, status: 'REQUESTED' }] })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'pending_merchant')
  assert.deepEqual(calls, [])
})

test('o cerere respinsă sau expirată nu contează: se face una nouă', async () => {
  const { api, calls } = world({ invitations: [{ ...pending, status: 'REJECTED' }, { ...pending, merchantId: '777', status: 'PENDING_APPROVAL' }] })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.deepEqual(calls, ['create_link'])
})

test('Google nu răspunde la legătura directă: nu se mai trimite nimic peste', async () => {
  const { api, calls } = world({ create: new Error('The operation was aborted due to timeout') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'unknown')
  assert.deepEqual(calls, ['create_link'])
})

test('„legătura există deja” la creare: legată, fără altă cerere', async () => {
  const { api, calls } = world({ create: refusal(400, 'productLinkError.LINK_EXISTS') })
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'linked')
  assert.equal(r.seen, false)
  assert.deepEqual(calls, ['create_link'])
})

test('contul Google Ads nu se poate citi: refuzul lui Google, fără nicio cerere', async () => {
  const { api, calls } = world()
  api.linkedMerchantIds = async () => { throw refusal(403, 'authorizationError.USER_PERMISSION_DENIED') }
  const r = await linkMerchant(api, ids)
  assert.equal(r.outcome, 'refused')
  assert.deepEqual(calls, [])
})

test('pasul următor: fiecare pas cel mult o dată, nimic după o confirmare sau după un răspuns neclar', () => {
  assert.equal(nextLinkAction(null, []), 'create_link')
  assert.equal(nextLinkAction(pending, []), 'accept_invitation')
  assert.equal(nextLinkAction({ ...pending, status: 'REQUESTED' }, []), 'approve_service')
  const refused = step('create_link', { ok: false, status: 403, code: 'productLinkError.CREATION_NOT_PERMITTED' })
  assert.equal(nextLinkAction(null, [refused]), 'propose')
  assert.equal(nextLinkAction(null, [refused, step('propose')]), null)
  assert.equal(nextLinkAction(pending, [refused, step('propose')]), 'accept_invitation')
  assert.equal(nextLinkAction(pending, [step('accept_invitation', { ok: false, status: 403, code: 'productLinkInvitationError.PERMISSION_DENIED' })]), null)
  assert.equal(nextLinkAction(null, [step('create_link')]), null)
  assert.equal(nextLinkAction(null, [step('accept_invitation')]), null)
  assert.equal(nextLinkAction(null, [step('create_link', { ok: false, status: null })]), null)
  assert.equal(nextLinkAction(null, [step('create_link', { ok: false, status: 503 })]), null)
  assert.equal(nextLinkAction(null, [step('create_link', { ok: false, status: 429 })]), null)
  assert.equal(nextLinkAction(null, [step('create_link', { ok: false, status: 400, code: 'productLinkError.INVITATION_EXISTS' })]), 'propose')
})

test('rezultatul spus omului, după pașii făcuți', () => {
  const refused = step('create_link', { ok: false, status: 403, code: 'productLinkError.CREATION_NOT_PERMITTED' })
  assert.equal(classifyLink([refused, step('propose')], null, ['ADMIN']).outcome, 'pending_ads')
  assert.equal(classifyLink([refused, step('propose', { ok: false, status: 403, code: 'PERMISSION_DENIED' })], null, null).outcome, 'refused')
  assert.equal(classifyLink([refused, step('propose', { ok: false, status: 403, code: 'PERMISSION_DENIED_ADMIN' })], null, null).outcome, 'merchant_not_admin')
  assert.equal(classifyLink([refused, step('propose', { ok: false, status: 500 })], null, ['ADMIN']).outcome, 'unknown')
  assert.equal(classifyLink([step('approve_service', { ok: false, status: 404, code: 'SERVICE_NOT_FOUND' })], { ...pending, status: 'REQUESTED' }, null).outcome, 'pending_merchant')
})

test('ID-urile și adresele de e-mail nu ajung în jurnal', () => {
  assert.equal(maskIds('customers/1234567890/productLinkInvitations/987654321'), 'customers/…7890/productLinkInvitations/…4321')
  assert.equal(maskIds('Customer 123-456-7890 (ana.pop@example.com) has 12 links, HTTP 403'), 'Customer …7890 ([e-mail]) has 12 links, HTTP 403')
})
