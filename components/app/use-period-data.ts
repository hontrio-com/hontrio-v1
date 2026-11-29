'use client'

import { useCallback, useEffect, useState } from 'react'
import { DEFAULT_PERIOD, periodQuery, type PeriodChoice } from '@/lib/period'

// =============================================
// Cifrele unei pagini pe perioada aleasă (Campanii, fișa unei campanii,
// Rapoarte), ca la Prezentarea generală: o cerere pe alegere. Cea rămasă de
// la o alegere de dinainte se oprește, deci pe ecran sunt mereu cifrele
// ultimei alegeri; cât se încarcă cele noi, rămân cele vechi (`busy`).
// Starea se schimbă doar în callback-urile răspunsului, nu în efectul care
// pornește încărcarea.
// =============================================

/** Pe ecran, cifrele care încă se schimbă cu perioada: puțin estompate. Tranziția globală nu atinge opacitatea. */
export const dimmed = (busy: boolean) => ({ opacity: busy ? 0.55 : 1, transition: 'opacity 200ms ease' }) // i18n-ignore: stil, nu text

/** `endpoint` null = nimic de cerut (ex. o campanie fără nicio campanie Google în spate). */
export function usePeriodData<T>(endpoint: string | null, initial: PeriodChoice = { key: DEFAULT_PERIOD }) {
  const [choice, setChoice] = useState<PeriodChoice>(initial)
  const query = periodQuery(choice)
  const url = endpoint === null ? null : `${endpoint}${endpoint.includes('?') ? '&' : '?'}${query}`
  const [result, setResult] = useState<{ url: string; data: T } | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  const load = useCallback((target: string, signal?: AbortSignal): Promise<void> =>
    fetch(target, { signal })
      .then(r => { if (!r.ok) throw new Error(); return r.json() as Promise<T> })
      .then(data => {
        if (signal?.aborted) return
        setResult({ url: target, data })
        setFailedUrl(null)
      })
      .catch(() => { if (!signal?.aborted) setFailedUrl(target) }), [])

  useEffect(() => {
    if (url === null) return
    const ctrl = new AbortController()
    load(url, ctrl.signal)
    return () => ctrl.abort()
  }, [url, load])

  const failed = url !== null && failedUrl === url
  return {
    choice,
    setChoice,
    data: url === null ? null : result?.data ?? null,
    /** Pe ecran sunt încă cifrele altei perioade: cele noi se încarcă. */
    busy: url !== null && !!result && result.url !== url && !failed,
    /** Prima încărcare n-a venit încă. */
    loading: url !== null && !result && !failed,
    /** Ultima cerere n-a mers (pe ecran rămân cifrele de dinainte, dacă sunt). */
    failed,
    reload: () => (url === null ? Promise.resolve() : load(url)),
  }
}
