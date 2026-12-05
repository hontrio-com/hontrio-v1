import fs from 'fs'
import path from 'path'

const LOG_DIR = path.join(process.cwd(), 'logs')
const LOG_FILE = path.join(LOG_DIR, 'error.log')
const MAX_SIZE_MB = 5

function ensureLogDir() {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true })
  }
}

function rotatIfNeeded() {
  try {
    if (!fs.existsSync(LOG_FILE)) return
    const stats = fs.statSync(LOG_FILE)
    if (stats.size > MAX_SIZE_MB * 1024 * 1024) {
      const archived = LOG_FILE.replace('.log', `.${Date.now()}.log`)
      fs.renameSync(LOG_FILE, archived)
    }
  } catch {}
}

export type LogLevel = 'ERROR' | 'WARN' | 'INFO'

export function log(level: LogLevel, route: string, message: string, extra?: Record<string, unknown>) {
  try {
    const timestamp = new Date().toISOString()
    const extraStr = extra ? ' ' + JSON.stringify(extra) : ''
    const line = `[${timestamp}] [${level}] ${route} — ${message}${extraStr}`

    // Consola ajunge în logurile platformei (Vercel); acolo fișierul nu se poate scrie
    if (level === 'ERROR') console.error(line)
    else if (level === 'WARN') console.warn(line)
    else console.info(line)
    if (process.env.VERCEL) return

    ensureLogDir()
    rotatIfNeeded()
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8')
  } catch {
    // nu blocăm request-ul dacă logging-ul pică
  }
}

export function logError(route: string, message: string, extra?: Record<string, unknown>) {
  log('ERROR', route, message, extra)
  recordError(route, message, extra)
}

// Aceeași eroare (ruta, mesajul și magazinul sau contul din detalii) se scrie cel mult o dată pe minut din fiecare
// instanță. Repetările din acel minut se numără și se scriu la sfârșitul lui, cu ultimele lor detalii.
type Recent = { at: number; pending: number; fingerprint: string; route: string; message: string; extra?: Record<string, unknown>; timer?: ReturnType<typeof setTimeout> }
const recent = new Map<string, Recent>()
const WINDOW_MS = 60_000
const MAX_EXTRA = 2000

/**
 * Detaliile unei erori, cât încap într-un rând (în jur de 2000 de caractere). Când sunt mai lungi rămân
 * identificatorii și începutul: un JSON tăiat la mijloc nu se mai poate citi și s-ar pierde tot.
 */
export function errorDetails(extra?: Record<string, unknown>): Record<string, unknown> | null {
  if (!extra) return null
  try {
    const json = JSON.stringify(extra)
    if (json.length <= MAX_EXTRA) return JSON.parse(json) as Record<string, unknown>
    const kept: Record<string, unknown> = { truncated: true }
    for (const [k, v] of Object.entries(extra)) {
      if (typeof v === 'number' || typeof v === 'boolean') kept[k] = v
      else if (typeof v === 'string') kept[k] = v.length > 300 ? `${v.slice(0, 300)}…` : v
    }
    kept.raw = json.slice(0, 1200)
    return JSON.stringify(kept).length <= 2 * MAX_EXTRA ? kept : { truncated: true, raw: json.slice(0, MAX_EXTRA) }
  } catch {
    return null
  }
}

// `after` din Next ține instanța trează până se termină scrierea (altfel, după răspuns, rândul se putea pierde).
// Încărcat la prima eroare, ca testele și scripturile să nu tragă Next după ele.
let afterFn: ((task: () => Promise<void>) => void) | null | undefined

function keepAlive(task: Promise<void>) {
  // În afara unei cereri (de exemplu dintr-un temporizator) `after` refuză; scrierea a pornit oricum
  const register = () => { try { afterFn?.(() => task) } catch {} }
  if (afterFn !== undefined) { register(); return }
  void import('next/server').then(m => { afterFn = m.after; register() }).catch(() => { afterFn = null })
}

function writeError(fingerprint: string, route: string, message: string, extra: Record<string, unknown> | undefined, count: number) {
  const details = errorDetails(extra)
  keepAlive(import('@/lib/supabase/admin')
    .then(({ createAdminClient }) => createAdminClient().rpc('error_event_bump', { p_fingerprint: fingerprint, p_route: route, p_message: message, p_extra: details, p_count: count }))
    .then(() => undefined, () => undefined))
}

/** Scrie repetările numărate ale unei erori (la sfârșitul minutului ei sau când se golește memoria). */
function flushPending(key: string) {
  const seen = recent.get(key)
  if (!seen) return
  if (seen.timer) clearTimeout(seen.timer)
  seen.timer = undefined
  if (!seen.pending) return
  const { pending, extra } = seen
  seen.pending = 0
  seen.extra = undefined
  seen.at = Date.now()
  writeError(seen.fingerprint, seen.route, seen.message, extra, pending)
}

/**
 * Eroarea intră în error_events (panoul de administrare › Erori și alertele): grupată după rută și mesaj, cu
 * numărul de apariții și ultimele detalii. Doar în serverul Next (nu în teste sau scripturi). Nu așteaptă.
 */
function recordError(route: string, message: string, extra?: Record<string, unknown>) {
  if (!process.env.NEXT_RUNTIME || !process.env.SUPABASE_SERVICE_ROLE_KEY) return
  const fingerprint = `${route}|${message}`.slice(0, 300)
  // Aceeași eroare la alt magazin sau la alt cont se scrie de fiecare dată, cu detaliile ei
  const who = extra?.storeId ?? extra?.userId
  const key = typeof who === 'string' || typeof who === 'number' ? `${fingerprint}|${who}` : fingerprint
  const now = Date.now()
  const seen = recent.get(key)
  if (seen && now - seen.at < WINDOW_MS) {
    seen.pending++
    seen.extra = extra
    if (!seen.timer) {
      seen.timer = setTimeout(() => flushPending(key), WINDOW_MS - (now - seen.at))
      ;(seen.timer as { unref?: () => void }).unref?.()
    }
    return
  }
  const count = 1 + (seen?.pending ?? 0)
  if (seen?.timer) clearTimeout(seen.timer)
  if (recent.size >= 500) {
    for (const k of [...recent.keys()]) if (k !== key) flushPending(k)
    recent.clear()
  }
  recent.set(key, { at: now, pending: 0, fingerprint, route, message })
  writeError(fingerprint, route, message, extra, count)
}

export function logWarn(route: string, message: string, extra?: Record<string, unknown>) {
  log('WARN', route, message, extra)
}

// Helper pentru API routes — prinde statusCode si loghează automat
export function logApiError(
  route: string,
  status: number,
  message: string,
  extra?: Record<string, unknown>
) {
  if (status >= 500) {
    logError(route, `HTTP ${status} — ${message}`, extra)
  } else if (status >= 400) {
    logWarn(route, `HTTP ${status} — ${message}`, extra)
  }
}