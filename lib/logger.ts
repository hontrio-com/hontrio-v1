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

// Aceeași eroare (ruta și mesajul) se scrie cel mult o dată pe minut din fiecare instanță; între timp, se numără
const recent = new Map<string, { at: number; pending: number }>()

/**
 * Eroarea intră în error_events (panoul de administrare › Erori și alertele): grupată după rută și mesaj, cu
 * numărul de apariții și ultimele detalii. Doar în serverul Next (nu în teste sau scripturi). Nu așteaptă.
 */
function recordError(route: string, message: string, extra?: Record<string, unknown>) {
  if (!process.env.NEXT_RUNTIME || !process.env.SUPABASE_SERVICE_ROLE_KEY) return
  const fingerprint = `${route}|${message}`.slice(0, 300)
  const now = Date.now()
  const seen = recent.get(fingerprint)
  if (seen && now - seen.at < 60_000) { seen.pending++; return }
  const count = 1 + (seen?.pending ?? 0)
  recent.set(fingerprint, { at: now, pending: 0 })
  if (recent.size > 500) recent.clear()
  let details: Record<string, unknown> | null = null
  try { details = extra ? JSON.parse(JSON.stringify(extra).slice(0, 2000)) as Record<string, unknown> : null } catch { details = null }
  void import('@/lib/supabase/admin')
    .then(({ createAdminClient }) => createAdminClient().rpc('error_event_bump', { p_fingerprint: fingerprint, p_route: route, p_message: message, p_extra: details, p_count: count }))
    .catch(() => {})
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