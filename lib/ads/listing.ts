import { fingerprint, normalizeItemId, treeSize, EXCLUDE_LABEL, MAX_LISTING_ITEMS, type ListingSpec } from '@/lib/google/operations'
import { exclusionLabelMap, type Plan } from '@/lib/campaigns/plan'

// =============================================
// Arborele de produse al fiecărei campanii Hontrio și eticheta Hontrio din
// Merchant Center, socotite din plan și din campaniile care rulează. Funcții
// pure (fără Google, fără bază), folosite de lansare, de pilot și de
// reîmprospătarea Merchant Center, ca toate să hotărască la fel.
// =============================================

export type CampaignRow = {
  id: string; user_id: string; store_id: string; type: 'shopping' | 'performance_max'; status: string
  stage: 'starter' | 'growth' | 'segment' | null; segment: string | null; name: string | null
  customer_id: string | null; google_campaign_id: string | null; google_budget_id: string | null
  google_asset_group_id: string | null; google_ad_group_id: string | null
  merchant_center_id: string | null; feed_label: string | null
  daily_budget: number | null; target_roas: number | null; cpc_ceiling: number | null; currency: string | null
  excluded_item_ids: string[]; included_item_ids: string[] | null
  launched_at: string | null; target_changed_at: string | null; budget_changed_at: string | null; loss_check_from: string | null
  /** Grupa omului a cărei campanie e; null = campania principală (sau un segment vechi al ei). */
  product_group_id: string | null
  /** Cheia arborelui pe branduri pus în Google (listingKey); null = arbore pe listă. */
  listing_key: string | null
}

export const CAMPAIGN_COLUMNS = 'id, user_id, store_id, type, status, stage, segment, name, customer_id, google_campaign_id, google_budget_id, google_asset_group_id, google_ad_group_id, merchant_center_id, feed_label, daily_budget, target_roas, cpc_ceiling, currency, excluded_item_ids, included_item_ids, launched_at, target_changed_at, budget_changed_at, loss_check_from, product_group_id, listing_key'

export function parseCampaign(r: Record<string, unknown>): CampaignRow {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  return {
    ...(r as unknown as CampaignRow),
    daily_budget: num(r.daily_budget),
    target_roas: num(r.target_roas),
    cpc_ceiling: num(r.cpc_ceiling),
    excluded_item_ids: (r.excluded_item_ids as string[] | null) ?? [],
    included_item_ids: (r.included_item_ids as string[] | null) ?? null,
    product_group_id: (r.product_group_id as string | null | undefined) ?? null,
    listing_key: (r.listing_key as string | null | undefined) ?? null,
  }
}

const running = (c: Pick<CampaignRow, 'status'>) => c.status === 'active' || c.status === 'paused'

/** ID-urile din Merchant Center (litere mici) ale produselor unei grupe, cum le-a împărțit planul. */
export function groupItems(plan: Plan, assigned: Map<string, string>, groupId: string): string[] {
  return [...new Set(plan.offers.filter(o => o.item_id && assigned.get(o.offer_id) === groupId).map(o => normalizeItemId(o.item_id!)))].sort()
}

/**
 * Produsele campaniei unei grupe, cum le pune pilotul (desiredListing): toți membrii găsiți în Merchant Center,
 * fără excluderile planului. Și cei fără stoc sau respinși acum: pe aceia Google nu îi arată oricum, iar arborele
 * nu se mai schimbă la fiecare schimbare de stoc (fiecare schimbare ar costa o operație din limita zilnică).
 */
export function groupCoverage(plan: Plan, assigned: Map<string, string>, groupId: string): string[] {
  const excluded = new Set(plan.exclusions.item_ids.map(normalizeItemId))
  return groupItems(plan, assigned, groupId).filter(id => !excluded.has(id))
}

/**
 * Arborele dorit al unei campanii: lista ei (o grupă, sau un segment vechi pe marje) sau totul minus
 * excluderi și minus produsele campaniilor cu lista lor. `members` = produsele grupei acum (regulile ei
 * pot prinde produse noi), în locul listei salvate. `brands` = grupele pe branduri întregi (brandGroups):
 * campania unei astfel de grupe, și campania principală cât timp rulează una, filtrează după brand când
 * arborele iese mai mic (`recipe`; arborele trimis se calculează cu brandurile din Google, exactBrandListing).
 * Listele întoarse rămân cele de produse; `key` = cheia arborelui pe branduri (null = arbore pe listă).
 */
export function desiredListing(c: CampaignRow, plan: Plan, others: CampaignRow[], labelIndex: number | null, members: string[] | null = null, brands: Map<string, string[]> = new Map()): DesiredListing {
  const excluded = new Set(plan.exclusions.item_ids.map(normalizeItemId))
  const base = members ?? c.included_item_ids
  if (base) {
    // Un segment vechi (lista lui e fixă) lasă afară produsele grupelor lansate după el
    const grouped = c.product_group_id ? new Set<string>() : new Set(others
      .filter(o => o.id !== c.id && o.product_group_id && o.included_item_ids && running(o))
      .flatMap(o => o.included_item_ids!.map(normalizeItemId)))
    const included = [...new Set(base.map(normalizeItemId))].filter(id => !excluded.has(id) && !grouped.has(id)).sort()
    return { ...groupListing(plan, included, c.product_group_id ? brands.get(c.product_group_id) : null), excluded: [], included }
  }
  // Campania principală lasă afară produsele grupelor (și ale unui segment vechi)
  let taken = 0
  const brandsTaken = new Set<string>()
  for (const o of others) {
    if (o.id === c.id || !o.included_item_ids || !running(o)) continue
    for (const id of o.included_item_ids) { excluded.add(normalizeItemId(id)); taken++ }
    for (const b of (o.product_group_id ? brands.get(o.product_group_id) : null) ?? []) brandsTaken.add(b)
  }
  const list = [...excluded].sort()
  // Eticheta Hontrio ține doar excluderile planului, nu și produsele celorlalte campanii
  if (c.type === 'performance_max' && list.length > MAX_LISTING_ITEMS && labelIndex !== null && taken === 0) {
    return { listing: { kind: 'exclude_label', index: labelIndex, value: EXCLUDE_LABEL }, excluded: list, included: null, recipe: null, key: null }
  }
  return { ...mainListing(plan, list, [...brandsTaken].sort()), excluded: list, included: null }
}

export type DesiredListing = { listing: ListingSpec; excluded: string[]; included: string[] | null; recipe: BrandRecipe | null; key: string | null }

/**
 * Rețeta arborelui pe branduri: brandurile și produsele campaniei. group = campania servește exact `items`;
 * main = servește tot în afară de `items`. Arborele se calculează din brandul fiecărui produs (brandListing).
 */
export type BrandRecipe = { side: 'group' | 'main'; brands: string[]; items: string[] }

type ListingChoice = { listing: ListingSpec; recipe: BrandRecipe | null; key: string | null }

/** ID-ul din Merchant Center (litere mici) → brandul ofertei (litere mici), din plan. */
function brandsOfItems(plan: Pick<Plan, 'offers'>): Map<string, string> {
  const out = new Map<string, string>()
  for (const o of plan.offers) if (o.item_id) out.set(normalizeItemId(o.item_id), (o.brand ?? '').trim().toLocaleLowerCase('ro'))
  return out
}

/** Produsele din Merchant Center care nu sunt ale magazinului (planul le exclude): brandul lor nu se știe în Hontrio. */
function foreignItems(plan: Pick<Plan, 'offers' | 'exclusions'>): string[] {
  const known = brandsOfItems(plan)
  return [...new Set(plan.exclusions.item_ids.map(normalizeItemId))].filter(id => !known.has(id)).sort()
}

/**
 * Cheia arborelui pe branduri, ținută pe campanie (ad_campaigns.listing_key): pilotul vede din ea, fără să
 * citească ceva din Google, că arborele dorit este altul. Ține de arborele calculat cu brandurile din Hontrio
 * (brandurile, partea, excepțiile) și de produsele străine. Excepțiile se schimbă și fără ca produsele campaniei
 * să se schimbe (un produs ARDON nou intră în altă grupă, unul este scos de om), iar atunci arborele se pune la zi.
 */
function recipeKey(tree: ListingSpec, foreign: string[]): string | null {
  if (tree.kind !== 'brands') return null
  const canonical = {
    b: [...tree.brands].sort((x, y) => (x.brand < y.brand ? -1 : x.brand > y.brand ? 1 : 0)).map(b => [b.brand, b.include, [...b.flip].sort()]),
    r: [tree.rest.include, [...tree.rest.flip].sort()],
    f: foreign,
  }
  return `brands:${fingerprint(JSON.stringify(canonical))}`
}

/**
 * Campania unei grupe: pe branduri, dacă grupa cere branduri întregi și arborele iese mai mic decât lista
 * (cu brandurile din Hontrio; produsele străine nu se numără, Google le arată brandul la trimitere).
 */
export function groupListing(plan: Pick<Plan, 'offers' | 'exclusions'>, included: string[], brands: string[] | null | undefined): ListingChoice {
  const list: ListingSpec = { kind: 'include_items', item_ids: included }
  if (!brands?.length || !included.length) return { listing: list, recipe: null, key: null }
  const recipe: BrandRecipe = { side: 'group', brands: [...brands].sort(), items: included }
  const tree = brandListing(recipe, brandsOfItems(plan))
  return treeSize(tree) < treeSize(list) ? { listing: tree, recipe, key: recipeKey(tree, foreignItems(plan)) } : { listing: list, recipe: null, key: null }
}

/** Campania principală cât timp rulează grupe pe branduri întregi: brandurile lor ies întregi, dacă arborele iese mai mic. */
export function mainListing(plan: Pick<Plan, 'offers' | 'exclusions'>, excluded: string[], brands: string[]): ListingChoice {
  const list: ListingSpec = excluded.length ? { kind: 'exclude_items', item_ids: excluded } : { kind: 'all' }
  if (!brands.length) return { listing: list, recipe: null, key: null }
  const recipe: BrandRecipe = { side: 'main', brands: [...brands].sort(), items: excluded }
  const tree = brandListing(recipe, brandsOfItems(plan))
  return treeSize(tree) < treeSize(list) ? { listing: tree, recipe, key: recipeKey(tree, foreignItems(plan)) } : { listing: list, recipe: null, key: null }
}

/**
 * Arborele pe branduri al unei rețete, după brandul fiecărui produs (`brandOf`: ID → brand, litere mici).
 * group: brandurile intră, iar produsele lor pe care campania nu le servește ies pe ID, sub brand; produsele
 * servite care au alt brand intră pe ID, sub „celelalte branduri". main: invers. `foreign` = produse al căror
 * brand nu se știe: grupa le scoate sub fiecare brand (campania principală nu le servește oricum).
 */
export function brandListing(recipe: BrandRecipe, brandOf: Map<string, string>, foreign: string[] = []): ListingSpec {
  const inBrands = new Set(recipe.brands)
  const items = new Set(recipe.items.map(normalizeItemId))
  const byBrand = new Map<string, string[]>(recipe.brands.map(b => [b, []]))
  for (const [id, b] of brandOf) if (inBrands.has(b)) byBrand.get(b)!.push(id)
  const unknown = foreign.map(normalizeItemId).filter(id => !brandOf.has(id) && !items.has(id))
  const elsewhere = [...items].filter(id => !inBrands.has(brandOf.get(id) ?? '\u0000')).sort()
  if (recipe.side === 'group') {
    return {
      kind: 'brands',
      brands: recipe.brands.map(brand => ({ brand, include: true, flip: [...new Set([...byBrand.get(brand)!.filter(id => !items.has(id)), ...unknown])].sort() })),
      rest: { include: false, flip: elsewhere },
    }
  }
  return {
    kind: 'brands',
    brands: recipe.brands.map(brand => ({ brand, include: false, flip: byBrand.get(brand)!.filter(id => !items.has(id)).sort() })),
    rest: { include: true, flip: elsewhere },
  }
}

/**
 * Arborele trimis la Google pentru o rețetă: cel pe branduri, calculat cu brandurile din Google (`google`, vezi
 * fetchBrandItems), ca o diferență de brand între magazin și Merchant Center să nu mute produse între campanii;
 * lista de ID-uri dacă arborele nu mai iese mai mic.
 */
export function exactBrandListing(recipe: BrandRecipe, google: Map<string, string>): ListingSpec {
  const tree = brandListing(recipe, google)
  const ids = [...new Set(recipe.items.map(normalizeItemId))].sort()
  const list: ListingSpec = recipe.side === 'group' ? { kind: 'include_items', item_ids: ids } : ids.length ? { kind: 'exclude_items', item_ids: ids } : { kind: 'all' }
  return treeSize(tree) < treeSize(list) ? tree : list
}

/** Câte filtre ar avea arborele (lista de ID-uri, sau nodurile arborelui pe branduri), ca să nu treacă de limita Google la Performance Max. */
export function listingSize(listing: ListingSpec): number {
  if (listing.kind === 'brands') return treeSize(listing)
  return listing.kind === 'exclude_items' || listing.kind === 'include_items' ? listing.item_ids.length : 0
}

/** Arborele vreunei campanii care rulează (sau al celei care se lansează acum) filtrează după eticheta Hontrio. */
export function usesExclusionLabel(plan: Plan, campaigns: CampaignRow[], labelIndex: number | null, pending: ListingSpec | null = null): boolean {
  if (pending?.kind === 'exclude_label') return true
  return campaigns.some(c => running(c) && c.type === 'performance_max' && !c.included_item_ids && !c.product_group_id
    && desiredListing(c, plan, campaigns, labelIndex).listing.kind === 'exclude_label')
}

/**
 * Ce etichete trebuie să fie în Merchant Center: excluderile planului, cât timp un arbore (al unei campanii
 * care rulează, sau `pending`, al celei care se lansează) filtrează după ele; altfel niciuna (se scot).
 * Singura regulă pentru toți cei care sincronizează Merchant Center (lansarea, pilotul, butonul din Setări),
 * ca etichetele să nu dispară de sub un arbore care încă le folosește.
 */
export function merchantLabels(plan: Plan, campaigns: CampaignRow[], labelIndex: number | null, pending: ListingSpec | null = null): Map<string, string> | null {
  return usesExclusionLabel(plan, campaigns, labelIndex, pending) ? exclusionLabelMap(plan) : null
}
