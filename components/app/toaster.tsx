'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { Toaster as Sonner } from 'sonner'
import { CircleAlert, CircleCheck, Info, Loader2, TriangleAlert } from 'lucide-react'

// =============================================
// Mesajele scurte de după o acțiune („Salvat", „Nu s-a putut salva"), jos în
// dreapta, pe sonner (github.com/emilkowalski/sonner). Dispar singure; se
// folosesc cu `toast.success(...)` / `toast.error(...)` din „sonner". Pe
// telefon, în platformă, stau deasupra barei de jos.
// =============================================

const NARROW = '(max-width: 1023px)'

/** Ecranul e sub `lg`, unde platforma are bara de jos. */
function useNarrow(): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = window.matchMedia(NARROW)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return useSyncExternalStore(subscribe, () => window.matchMedia(NARROW).matches, () => false)
}

export function Toaster({ aboveBottomBar = false }: { aboveBottomBar?: boolean }) {
  const narrow = useNarrow()
  // Bara de jos are cam 70px, plus marginea de jos a telefonului
  const lifted = aboveBottomBar && narrow
  return (
    <Sonner position="bottom-right" theme="light" gap={8} visibleToasts={4}
      offset={lifted ? { bottom: 96, right: 16 } : 20}
      mobileOffset={lifted ? { bottom: 96, left: 12, right: 12 } : 16}
      icons={{
        success: <CircleCheck className="size-4 text-emerald-600" />,
        error: <CircleAlert className="size-4 text-red-600" />,
        warning: <TriangleAlert className="size-4 text-amber-600" />,
        info: <Info className="size-4 text-neutral-500" />,
        loading: <Loader2 className="size-4 animate-spin text-neutral-500" />,
      }}
      toastOptions={{
        classNames: {
          toast: 'app !items-start !gap-2.5 !rounded-xl !border !border-neutral-200 !bg-white !px-4 !py-3 !text-[13px] !font-medium !text-neutral-900 !shadow-pop',
          // i18n-ignore: clase de stil, nu text
          description: '!font-normal !text-neutral-500',
          icon: '!mt-px',
        },
      }} />
  )
}
