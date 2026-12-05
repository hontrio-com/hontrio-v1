'use client'

import { useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { ArrowLeft, Eye } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { useNow } from '@/components/app/time'

// =============================================
// Bara de jos, cât administratorul e în contul unui client: al cui e contul,
// cât mai poate rămâne și drumul înapoi în panoul de administrare. Pe orice
// pagină a platformei (e în Providers), ca să nu poată fi uitată.
//
// Când ora se termină, pagina iese singură din contul clientului. Altfel ar
// rămâne deschisă pe datele lui, iar un clic ar lucra în contul
// administratorului (serverul refuză oricum astfel de cereri: proxy.ts).
// =============================================

/** Cu atât înainte de sfârșitul orei pleacă pagina, cât cererea de ieșire mai e a acestei sesiuni. */
const LEAVE_EARLY_MS = 5_000

/** Iese din contul clientului și deschide o pagină nouă, întreagă: sesiunea s-a schimbat. */
async function leaveAccount(): Promise<void> {
  const r = await fetch('/api/auth/impersonation/stop', { method: 'POST' })
  const body = await r.json().catch(() => ({}))
  window.location.href = typeof body.redirect === 'string' ? body.redirect : '/admin/users'
}

export function ImpersonationBar() {
  const { data: session } = useSession()
  const { t } = useT()
  const now = useNow()
  const [leaving, setLeaving] = useState(false)
  const imp = session?.impersonator
  const until = imp?.until ?? null
  const clientId = imp ? session?.user?.id ?? null : null
  // Contul clientului în care era pagina aceasta, cât a fost una de „Conectare”
  const entered = useRef<string | null>(null)

  // Ora s-a terminat: pagina iese singură (și dacă a stat adormită peste oră: cronometrul sună la trezire)
  useEffect(() => {
    if (until === null) return
    const timer = setTimeout(() => {
      // Ieșirea nu a mers: pagina pornește de la capăt, iar serverul o trimite prin ieșirea din cont
      leaveAccount().catch(() => window.location.reload())
    }, Math.max(0, until - Date.now() - LEAVE_EARLY_MS))
    return () => clearTimeout(timer)
  }, [until])

  // Sesiunea a redevenit a administratorului fără ca pagina să fi ieșit (alt tab a ieșit sau ora a trecut):
  // ce e pe ecran e tot contul clientului, deci pagina se schimbă cu fișa lui din Admin
  useEffect(() => {
    if (clientId) { entered.current = clientId; return }
    if (!entered.current || session === undefined) return
    const id = entered.current
    entered.current = null
    // O pagină nouă, întreagă (nu o navigare în aplicație): sesiunea e alta decât cea cu care s-a încărcat pagina
    window.location.replace(`/admin/users/${id}`)
  }, [clientId, session])

  if (!imp) return null
  const minutes = now ? Math.ceil((imp.until - now) / 60_000) : null

  async function leave() {
    setLeaving(true)
    try {
      await leaveAccount()
    } catch {
      setLeaving(false)
    }
  }

  return (
    // Pe telefon, deasupra barei de jos a platformei
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-[70] flex justify-center px-4 lg:bottom-[calc(1rem+env(safe-area-inset-bottom))]">
      <div role="status" className="pointer-events-auto flex max-w-full items-center gap-3 rounded-full bg-neutral-950 py-1.5 pl-4 pr-1.5 text-white shadow-2xl ring-1 ring-white/10">
        <Eye className="size-4 shrink-0 text-white/60" />
        <p className="min-w-0 truncate text-[13px]">
          {t('admin.impersonating_as', { name: session.user?.name || session.user?.email || '' })}
          {minutes !== null && <span className="hidden text-white/50 sm:inline"> · {minutes > 0 ? t('admin.impersonating_left', { count: minutes }) : t('admin.impersonating_expired')}</span>}
        </p>
        <button onClick={leave} disabled={leaving}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-[13px] font-medium text-neutral-950 transition-opacity hover:opacity-90 disabled:opacity-60">
          <ArrowLeft className="size-3.5" />{t('admin.impersonating_back')}
        </button>
      </div>
    </div>
  )
}
