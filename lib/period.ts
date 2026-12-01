// =============================================
// Perioada cifrelor (Prezentarea generală, Campanii, fișa unei campanii,
// Rapoarte), în funcții pure (le folosesc și serverul, și paginile): ce zile
// arată cifrele, în fusul magazinului (azi, ieri, ultimele 7, 30 sau 90 de
// zile, luna aceasta, luna trecută, ultimele 12 luni sau zilele alese în
// calendar), cu ce zile se compară (tot atâtea, chiar dinainte) și pe ce zile
// stau barele și graficele: perioada, dar cel puțin 14 zile, ca o zi singură
// să se vadă printre cele dinainte.
// =============================================

export const PRESETS = ['today', 'yesterday', '7', '30', 'month', 'last_month', '90', '365'] as const
export type Preset = (typeof PRESETS)[number]
export type PeriodChoice = { key: Preset } | { key: 'custom'; from: string; to: string }

export const DEFAULT_PERIOD: Preset = '30'
/** Cel mai lung interval care se poate alege în calendar: doi ani. */
export const MAX_DAYS = 731
/** Barele cardurilor acoperă cel puțin atâtea zile. */
export const MIN_WINDOW = 14

export type Period = {
  key: Preset | 'custom'
  from: string
  to: string
  days: number
  /**
   * Zilele cu care se compară: tot atâtea, chiar dinainte. Când ar începe înainte de cele 400 de zile păstrate
   * (`compare` false, de exemplu la „ultimele 12 luni”), fereastra e goală (`prev_from` după `prev_to`): o bucată
   * din perioada de dinainte ar da o comparație falsă.
   */
  prev_from: string
  prev_to: string
  compare: boolean
  /** De unde încep barele și graficele: `from`, sau mai devreme, la o perioadă mai scurtă de 14 zile. */
  window_from: string
  /** Ziua de azi a magazinului. */
  today: string
}

const DAY_MS = 86_400_000
/** Cât păstrăm comenzile și cifrele din Google (politica de confidențialitate): 400 de zile. */
export const KEPT_DAYS = 400

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
/** Zilele dintre două date AAAA-LL-ZZ (b − a). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)
/** O zi reală AAAA-LL-ZZ (nu 2026-02-30). */
export const isDay = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s
export const isPreset = (s: unknown): s is Preset => typeof s === 'string' && (PRESETS as readonly string[]).includes(s)

/** Zilele cu care se compară o perioadă de `days` zile care începe la `from` (vezi `Period.prev_from`). */
export function compareWindow(from: string, days: number, today: string): { prev_from: string; prev_to: string; compare: boolean } {
  const prevFrom = addDays(from, -days)
  const prevTo = addDays(from, -1)
  if (prevFrom < addDays(today, -(KEPT_DAYS - 1))) return { prev_from: from, prev_to: prevTo, compare: false }
  return { prev_from: prevFrom, prev_to: prevTo, compare: true }
}

/** Zilele unei perioade gata făcute, față de ziua de azi a magazinului. */
export function presetRange(key: Preset, today: string): { from: string; to: string } {
  if (key === 'today') return { from: today, to: today }
  if (key === 'yesterday') {
    const day = addDays(today, -1)
    return { from: day, to: day }
  }
  const first = `${today.slice(0, 8)}01`
  if (key === 'month') return { from: first, to: today }
  if (key === 'last_month') {
    const end = addDays(first, -1)
    return { from: `${end.slice(0, 8)}01`, to: end }
  }
  return { from: addDays(today, -(Number(key) - 1)), to: today }
}

/**
 * Perioada cerută (o cheie, sau zilele alese în calendar), adusă la zile sigure: zilele din calendar se pun în
 * ordine și nu trec de azi. Ce nu se poate citi (o cheie necunoscută, zile greșite, mai mult de doi ani) devine
 * perioada obișnuită, ultimele 30 de zile.
 */
export function resolvePeriod(key: string | null | undefined, today: string, from?: string | null, to?: string | null): Period {
  let k: Period['key'] = isPreset(key) ? key : DEFAULT_PERIOD
  let range = presetRange(k, today)
  if (key === 'custom' && isDay(from) && isDay(to)) {
    const start = from <= to ? from : to
    const endAsked = from <= to ? to : from
    const end = endAsked > today ? today : endAsked
    if (start <= end && daysBetween(start, end) < MAX_DAYS) {
      k = 'custom'
      range = { from: start, to: end }
    }
  }
  const days = daysBetween(range.from, range.to) + 1
  return {
    key: k,
    ...range,
    days,
    ...compareWindow(range.from, days, today),
    window_from: days < MIN_WINDOW ? addDays(range.to, -(MIN_WINDOW - 1)) : range.from,
    today,
  }
}

/**
 * Perioada pe zilele cu cifre citite din Google Ads (o zi necitită nu e o zi fără vânzări): se oprește la ultima zi
 * citită și se compară cu tot atâtea zile chiar dinainte. null = nicio zi a perioadei nu e citită încă.
 */
export function readPeriod(p: Period, lastDay: string): Period | null {
  if (lastDay >= p.to) return p
  if (lastDay < p.from) return null
  const days = daysBetween(p.from, lastDay) + 1
  return {
    ...p,
    to: lastDay,
    days,
    ...compareWindow(p.from, days, p.today),
    window_from: days < MIN_WINDOW ? addDays(lastDay, -(MIN_WINDOW - 1)) : p.from,
  }
}

/** Graficele merg pe zile până la atâtea zile, apoi pe săptămâni. */
export const CHART_DAYS = 92

/** Perioada din adresa unei cereri: `?period=…`, `?period=custom&from=…&to=…` sau vechiul `?days=7|30|90`. */
export function periodFromParams(params: URLSearchParams, today: string): Period {
  return resolvePeriod(params.get('period') ?? params.get('days'), today, params.get('from'), params.get('to'))
}

/** Parametrii adresei pentru o alegere (`period=30`, sau `period=custom&from=…&to=…`). */
export function periodQuery(choice: PeriodChoice): string {
  return choice.key === 'custom' ? `period=custom&from=${choice.from}&to=${choice.to}` : `period=${choice.key}`
}

/** Toate zilele dintre `from` și `to`, inclusiv. */
export function daysOf(from: string, to: string): string[] {
  const n = daysBetween(from, to) + 1
  return Array.from({ length: Math.max(0, n) }, (_, i) => addDays(from, i))
}

export type Bucket = { unit: 'day' | 'week' | 'month'; from: string; to: string; days: string[] }

/**
 * Zilele, strânse cât să încapă: câte una pe bară până la `maxDays` zile, apoi pe săptămâni (numărate de la capăt,
 * ca ultima să se termine în ultima zi) până la `maxWeeks` săptămâni, apoi pe luni calendaristice.
 */
export function bucketsOf(from: string, to: string, maxDays: number, maxWeeks = Infinity): Bucket[] {
  const all = daysOf(from, to)
  if (all.length <= maxDays) return all.map(d => ({ unit: 'day', from: d, to: d, days: [d] }))
  if (Math.ceil(all.length / 7) <= maxWeeks) {
    const weeks: Bucket[] = []
    for (let end = all.length; end > 0; end -= 7) {
      const days = all.slice(Math.max(0, end - 7), end)
      weeks.unshift({ unit: 'week', from: days[0], to: days[days.length - 1], days })
    }
    return weeks
  }
  const months: Bucket[] = []
  for (const d of all) {
    const last = months[months.length - 1]
    if (last && last.from.slice(0, 7) === d.slice(0, 7)) {
      last.days.push(d)
      last.to = d
    } else {
      months.push({ unit: 'month', from: d, to: d, days: [d] })
    }
  }
  return months
}
