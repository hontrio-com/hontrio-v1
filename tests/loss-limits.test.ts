import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lossLimitsFrom } from '@/lib/campaigns/plan-cache'

// Limitele opririi de siguranță pentru verificarea din oră în oră: le păstrează
// trecerea zilnică, iar până la prima ei trecere se iau din planul păstrat al
// paginii Campanii. Oprirea nu citește tot catalogul în fiecare oră.

const store = { no_conversions: 105, low_roas: 314 }

test('limitele trecerii zilnice: magazinul și fiecare grupă, iar o grupă fără comandă medie rămâne fără limită', () => {
  const rows = [
    { kind: 'plan', payload: { plan: { structure: { loss_limit: { no_conversions: 1, low_roas: 3 } } }, groups: [] } },
    { kind: 'loss_limits', payload: { store, groups: { g1: { no_conversions: 50, low_roas: 148 }, g2: null } } },
  ]
  // Cele păstrate de pilot au întâietate față de planul paginii
  assert.deepEqual(lossLimitsFrom(rows), { store, groups: { g1: { no_conversions: 50, low_roas: 148 }, g2: null } })
})

test('până la prima trecere a pilotului: din planul păstrat al paginii Campanii', () => {
  const rows = [{
    kind: 'plan',
    payload: {
      plan: { structure: { loss_limit: store } },
      groups: [{ group: { id: 'g1' }, loss_limit: { no_conversions: 50, low_roas: 148 } }, { group: { id: 'g2' }, loss_limit: null }, { loss_limit: store }],
    },
  }]
  assert.deepEqual(lossLimitsFrom(rows), { store, groups: { g1: { no_conversions: 50, low_roas: 148 }, g2: null } })
})

test('fără plan sau cu limite stricate: nicio limită, iar oprirea rămâne pe trecerea zilnică', () => {
  assert.equal(lossLimitsFrom([]), null)
  assert.equal(lossLimitsFrom([{ kind: 'plan', payload: { audit: null } }]), null)
  // O limită fără sumă pozitivă nu oprește nimic, nici una scrisă ca text
  assert.deepEqual(lossLimitsFrom([{ kind: 'loss_limits', payload: { store: { no_conversions: 0, low_roas: 3 }, groups: { g1: { no_conversions: '50', low_roas: '148' } } } }]),
    { store: null, groups: { g1: { no_conversions: 50, low_roas: 148 } } })
})
