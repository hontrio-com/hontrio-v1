'use client'

import { useState } from 'react'
import { useSession } from 'next-auth/react'
import { Link2 } from 'lucide-react'
import { toast } from 'sonner'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { Button } from '@/components/app/button'
import { Callout } from '@/components/app/feedback'
import { postPatiently } from '@/components/campaigns/audit-request'

// =============================================
// „Leagă conturile”: Hontrio leagă contul Merchant Center al magazinului de
// contul lui Google Ads, în locul omului (/api/integrations/google/merchant/link).
// Butonul stă lângă lipsa legăturii, în pașii de pregătire și în cardul
// lansării, iar răspunsul se arată sub ea. Administratorul intrat în contul
// unui client vede o propoziție în locul butonului: legarea o pornește doar
// titularul contului (Termeni, art. 10.5).
// =============================================

type LinkNote = { tone: 'warning' | 'danger'; text: string }

/** Lipsa pe care butonul o poate rezolva: contul Merchant Center al magazinului se știe și nu e legat de Google Ads. */
export function canLinkMerchant(id: string, params: Record<string, string | number> | null | undefined): boolean {
  return (id === 'merchant_not_linked' || id === 'merchant_other') && !!params?.merchant
}

export type MerchantLinking = {
  busy: boolean
  /** Secundele până când serverul primește din nou o încercare. */
  wait: number | null
  note: LinkNote | null
  /** Sesiunea e a unui administrator intrat în contul clientului. */
  blocked: boolean
  run: () => Promise<void>
}

/** Starea legării, ținută de cel care arată butonul și răspunsul în locuri diferite. */
export function useLinkMerchant(onLinked: () => unknown): MerchantLinking {
  const { t } = useT()
  const { data: session } = useSession()
  const [busy, setBusy] = useState(false)
  const [wait, setWait] = useState<number | null>(null)
  const [note, setNote] = useState<LinkNote | null>(null)

  async function run() {
    setBusy(true)
    setNote(null)
    try {
      const { ok, body } = await postPatiently('/api/integrations/google/merchant/link', setWait)
      const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
      if (!ok) {
        setNote({ tone: 'danger', text: text(body.error) ?? t('campaigns.link_failed') })
        return
      }
      const message = text(body.message) ?? ''
      // Legătura se vede deja: lipsa dispare la reîncărcare, cu buton cu tot, așa că vestea vine ca notificare
      if (body.linked === true && body.confirmed === true) toast.success(message)
      else setNote({ tone: 'warning', text: message })
      if (body.linked === true) await onLinked()
    } catch {
      setNote({ tone: 'danger', text: t('campaigns.link_failed') })
    } finally {
      setWait(null)
      setBusy(false)
    }
  }

  return { busy, wait, note, blocked: !!session?.impersonator, run }
}

export function LinkMerchantButton({ link, disabled = false, className }: { link: MerchantLinking; disabled?: boolean; className?: string }) {
  const { t } = useT()
  if (link.blocked) return <p className={cn('max-w-[15rem] text-[12px] leading-relaxed text-neutral-500', className)}>{t('campaigns.link_owner_only')}</p>
  return (
    <Button size="sm" variant="primary" className={className} loading={link.busy} disabled={disabled || link.busy} onClick={link.run}>
      {!link.busy && <Link2 />}{link.wait !== null ? t('campaigns.link_retry_in', { seconds: link.wait }) : t('campaigns.link_button')}
    </Button>
  )
}

export function LinkMerchantNote({ link, className }: { link: MerchantLinking; className?: string }) {
  if (!link.note) return null
  return <Callout tone={link.note.tone} className={className}>{link.note.text}</Callout>
}
