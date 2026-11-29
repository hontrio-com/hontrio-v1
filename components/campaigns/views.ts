import type { Plan } from '@/lib/campaigns/plan'
import type { GroupPlan } from '@/lib/campaigns/groups'
import type { CampaignFigures } from '@/lib/campaigns/figures'
import { isRunning, type LiveCampaign } from '@/components/campaigns/live-campaigns'

// =============================================
// Campaniile, cum le vede omul: campania principală și câte una pentru
// fiecare grupă a lui. În spatele fiecăreia pot fi mai multe campanii Google
// (pornirea încheiată și Performance Max-ul de după, segmentele vechi):
// cifrele lor pe perioada aleasă în pagină (GET /api/campaigns/figures) se adună.
// =============================================

export type ViewStatus = 'running' | 'paused' | 'draft' | 'ended' | 'not_launched'

export type CampaignView = {
  key: string
  kind: 'main' | 'group'
  group: GroupPlan | null
  status: ViewStatus
  /** Campaniile ei din Google Ads: întâi cele care rulează. */
  google: LiveCampaign[]
  type: 'shopping' | 'performance_max'
  /** Bugetul pe zi: al celor care rulează, altfel cel plănuit. */
  budget: number | null
  /** Sumele perioadei alese, ale campaniilor ei din Google Ads. */
  totals: { cost: number; value: number; conversions: number }
  roas: number | null
  /** Pe zi, zilele graficului (perioada, dar cel puțin 14 zile). */
  trend: { date: string; value: number; cost: number }[]
}

type ByCampaign = CampaignFigures['campaigns']

const byRunning = (a: LiveCampaign, b: LiveCampaign) => Number(isRunning(b)) - Number(isRunning(a))

function sum(google: LiveCampaign[], figures: ByCampaign): CampaignView['totals'] {
  return google.reduce((s, c) => {
    const x = figures[c.google_campaign_id ?? '']?.totals
    return x ? { cost: s.cost + x.cost, value: s.value + x.value, conversions: s.conversions + x.conversions } : s
  }, { cost: 0, value: 0, conversions: 0 })
}

function trendOf(google: LiveCampaign[], figures: ByCampaign): CampaignView['trend'] {
  const out = new Map<string, { value: number; cost: number }>()
  for (const c of google) for (const p of figures[c.google_campaign_id ?? '']?.daily ?? []) {
    const prev = out.get(p.date) ?? { value: 0, cost: 0 }
    out.set(p.date, { value: prev.value + p.value, cost: prev.cost + p.cost })
  }
  return [...out].sort((a, b) => a[0].localeCompare(b[0])).map(([date, v]) => ({ date, ...v }))
}

function statusOf(google: LiveCampaign[], fallback: ViewStatus): ViewStatus {
  if (google.some(c => c.status === 'active')) return 'running'
  if (google.some(c => c.status === 'paused')) return 'paused'
  return fallback
}

/** `figures` = cifrele campaniilor Google pe perioada aleasă; fără ele (încă se încarcă), sumele sunt zero. */
export function buildViews(plan: Plan, groups: GroupPlan[], campaigns: LiveCampaign[], figures: ByCampaign = {}): CampaignView[] {
  const view = (key: string, kind: CampaignView['kind'], group: GroupPlan | null, google: LiveCampaign[], fallback: ViewStatus, planned: { type: CampaignView['type']; budget: number | null }): CampaignView => {
    const running = google.filter(isRunning)
    const totals = sum(google, figures)
    return {
      key, kind, group,
      status: statusOf(google, fallback),
      google: [...google].sort(byRunning),
      type: running.length ? (running.every(c => c.type === 'shopping') ? 'shopping' : 'performance_max') : planned.type,
      budget: running.length ? running.reduce((s, c) => s + (c.daily_budget ?? 0), 0) : planned.budget,
      totals,
      roas: totals.cost > 0 ? totals.value / totals.cost : null,
      trend: trendOf(google, figures),
    }
  }

  // Campaniile unei grupe șterse nu mai sunt ale nimănui: cifrele lor rămân în Rapoarte
  const main = campaigns.filter(c => !c.group_id && c.segment !== 'group')
  const out: CampaignView[] = [
    view('main', 'main', null, main, main.length ? 'ended' : 'not_launched', { type: plan.structure.type, budget: plan.budget.daily }),
  ]
  for (const g of groups) {
    const google = campaigns.filter(c => c.group_id === g.group.id)
    const fallback: ViewStatus = g.group.status === 'draft' ? 'draft' : g.group.status === 'ended' ? 'ended' : 'paused'
    out.push(view(g.group.id, 'group', g, google, fallback, { type: g.type, budget: g.budget.daily }))
  }
  return out
}

/** Ordinea în listă: ce rulează, ce stă pe pauză, ciornele, apoi ce s-a încheiat. */
export const STATUS_ORDER: Record<ViewStatus, number> = { running: 0, paused: 1, not_launched: 2, draft: 3, ended: 4 }
