// =============================================
// Cererile pornite de om pe care serverul nu le primește mai des de o dată pe
// minut (auditul contului Google Ads, citirea din Merchant Center). Când
// refuză din acest motiv (429), serverul spune câte secunde mai sunt: aici se
// așteaptă, cu numărătoarea pe buton, apoi cererea se repetă o singură dată.
// Fără numărătoare omul apăsa întruna și primea doar refuzuri.
// =============================================

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export type PatientAnswer = { ok: boolean; status: number; body: Record<string, unknown> }

async function post(url: string): Promise<PatientAnswer> {
  const r = await fetch(url, { method: 'POST' })
  const body = await r.json().catch(() => ({})) as Record<string, unknown>
  return { ok: r.ok, status: r.status, body }
}

/** `onWait` primește secundele rămase, la fiecare secundă, apoi `null` când cererea pleacă din nou. */
export async function postPatiently(url: string, onWait: (seconds: number | null) => void): Promise<PatientAnswer> {
  const first = await post(url)
  const seconds = first.status === 429 ? Number(first.body.retry_after) : NaN
  if (!Number.isFinite(seconds) || seconds <= 0) return first
  for (let left = Math.min(Math.ceil(seconds), 90); left > 0; left--) {
    onWait(left)
    await sleep(1000)
  }
  onWait(null)
  return post(url)
}

export type AuditAnswer = {
  /** Auditul a rulat (chiar dacă citirea contului nu a reușit: vezi `failure`). */
  ok: boolean
  /** Refuzul serverului, gata tradus. */
  refusal: string | null
  /** Citirea contului nu a reușit: mesajul păstrat (cheie de traducere), de arătat cu translateStored. */
  failure: string | null
}

export async function requestAudit(onWait: (seconds: number | null) => void): Promise<AuditAnswer> {
  const { ok, body } = await postPatiently('/api/campaigns/audit', onWait)
  const audit = body.audit as { error?: unknown } | null | undefined
  return {
    ok,
    refusal: !ok && typeof body.error === 'string' ? body.error : null,
    failure: ok && typeof audit?.error === 'string' ? audit.error : null,
  }
}
