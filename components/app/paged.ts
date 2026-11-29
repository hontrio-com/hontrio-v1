'use client'

import { useCallback, useEffect, useState } from 'react'

// =============================================
// Listele pe pagini (Produse, produsele din Campanii, editorul grupei,
// tichetele), fără ca omul să aștepte după o pagină:
// - fiecare pagină primită rămâne în memorie: o pagină deja văzută apare pe
//   loc, iar după un minut se reîmprospătează în spate, cât stă pe ecran;
// - pagina următoare și cea dinainte se cer cât omul se uită la cea de acum;
// - pagina peste care trece mouse-ul pornește înainte de clic;
// - aceeași cerere plecată de două ori (preîncărcare și clic) merge o dată.
// O cerere este o cheie: adresa, iar la POST și corpul JSON, după „#”.
// =============================================

/** Până la un minut, o pagină din memorie nu se mai cere. */
const FRESH_MS = 60_000
/** Până la zece minute, o pagină din memorie apare pe loc (și se reîmprospătează în spate). */
const KEEP_MS = 10 * 60_000
const MAX_PAGES = 120

type Entry = { at: number; data: unknown }
const memory = new Map<string, Entry>()
const running = new Map<string, Promise<unknown>>()
const warmed = new Set<string>()

/** Cheia unei cereri. Adresele nu conțin „#” (URLSearchParams îl codifică), deci corpul se poate lipi după el. */
export function pageKey(url: string, body?: unknown): string {
  return body === undefined ? url : `${url}#${JSON.stringify(body)}`
}

function remember(key: string, data: unknown) {
  memory.delete(key)
  memory.set(key, { at: Date.now(), data })
  while (memory.size > MAX_PAGES) {
    const oldest = memory.keys().next().value
    if (oldest === undefined) break
    memory.delete(oldest)
  }
}

const isFresh = (key: string) => {
  const e = memory.get(key)
  return !!e && Date.now() - e.at < FRESH_MS
}

/** Pagina din memorie, dacă nu e prea veche. */
export function rememberedPage<T>(key: string | null): T | undefined {
  if (key === null) return undefined
  const e = memory.get(key)
  return e && Date.now() - e.at < KEEP_MS ? (e.data as T) : undefined
}

/** Cere o pagină (o singură dată, oricâte părți o cer deodată) și o ține minte. */
export function loadPage<T>(key: string, low = false): Promise<T> {
  const already = running.get(key)
  if (already) return already as Promise<T>
  const hash = key.indexOf('#')
  const url = hash < 0 ? key : key.slice(0, hash)
  const body = hash < 0 ? undefined : key.slice(hash + 1)
  const request = fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body,
    priority: low ? 'low' : 'high',
  })
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<T> })
    .then(data => { remember(key, data); return data })
    .finally(() => { running.delete(key) })
  running.set(key, request)
  return request
}

/** Pornește dinainte o pagină pe care omul o va cere probabil. Nu face nimic dacă e proaspătă sau pleacă deja. */
export function prefetchPage<T>(key: string | null): Promise<T | undefined> {
  if (key === null) return Promise.resolve(undefined)
  if (isFresh(key)) return Promise.resolve(rememberedPage<T>(key))
  return loadPage<T>(key, true).catch(() => undefined)
}

/** Uită paginile ale căror chei încep așa (ex. '/api/catalog' după o sincronizare). */
export function forgetPages(prefix: string) {
  for (const key of [...memory.keys()]) if (key.startsWith(prefix)) memory.delete(key)
}

/**
 * După schimbarea paginii (butoanele sunt la capătul listei): dacă începutul listei a rămas deasupra ecranului sau sub
 * bara de sus a telefonului, lista urcă la el. Elementul își dă distanța față de marginea de sus cu scroll-mt-*.
 */
export function revealListTop(el: Element | null) {
  if (!el) return
  const covered = window.innerWidth < 1024 ? 64 : 0
  if (el.getBoundingClientRect().top < covered) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** Descarcă dinainte primele poze ale unei pagini spre care se îndreaptă omul: la clic sunt deja aici. */
export function warmImages(urls: (string | null | undefined)[], max = 8) {
  if (typeof window === 'undefined') return
  for (const url of urls.slice(0, max)) {
    if (!url || warmed.has(url)) continue
    warmed.add(url)
    const img = new Image()
    img.decoding = 'async'
    img.fetchPriority = 'low'
    img.src = url
  }
}

/**
 * O pagină dintr-o listă, după cheia ei (null = nimic de cerut). Ce e în memorie apare pe loc; altfel pe ecran rămâne
 * pagina de dinainte (`pending`) până vine cea nouă. `ahead`: din pagina sosită, cheile paginilor de cerut dinainte
 * (de obicei următoarea și cea dinainte). Starea se schimbă doar în răspunsul cererii, nu în efectul care o pornește.
 */
export function usePage<T>(key: string | null, ahead?: (data: T) => (string | null)[]) {
  const [result, setResult] = useState<{ key: string; data: T } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    if (key === null) return
    let alive = true
    // Proaspătă în memorie: nu se mai cere, doar se ține minte ca pagina de pe ecran
    const fresh = isFresh(key) ? rememberedPage<T>(key) : undefined
    ;(fresh !== undefined ? Promise.resolve(fresh) : loadPage<T>(key))
      .then(data => { if (alive) { setResult({ key, data }); setFailedKey(null) } })
      .catch(() => { if (alive) setFailedKey(key) })
    return () => { alive = false }
  }, [key, round])

  const own = result !== null && result.key === key ? result.data : undefined
  const stored = rememberedPage<T>(key)
  const data = key === null ? null : own ?? stored ?? result?.data ?? null
  const shown = own !== undefined || stored !== undefined

  // După ce pagina de acum e pe ecran, cele de alături pleacă în liniște, una după alta
  const aheadKeys = shown && data !== null && ahead ? ahead(data).filter((k): k is string => k !== null && k !== key).join('\n') : ''
  useEffect(() => {
    if (!shown || !aheadKeys) return
    const id = window.setTimeout(() => {
      aheadKeys.split('\n').reduce<Promise<unknown>>((prev, k) => prev.then(() => prefetchPage(k)), Promise.resolve())
    }, 200)
    return () => window.clearTimeout(id)
  }, [shown, aheadKeys])

  const reload = useCallback(() => {
    if (key !== null) memory.delete(key)
    setRound(n => n + 1)
  }, [key])

  const failed = key !== null && failedKey === key
  return {
    data,
    /** Prima încărcare: nimic de arătat încă. */
    loading: key !== null && data === null && !failed,
    /** Pe ecran este încă pagina de dinainte; cea cerută vine. */
    pending: key !== null && !shown && data !== null && !failed,
    /** Ultima cerere n-a mers (pe ecran rămâne pagina de dinainte, dacă este). */
    failed,
    /** Cere din nou pagina de acum (după o schimbare sau o sincronizare). */
    reload,
  }
}
