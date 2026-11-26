'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useSession, signOut } from 'next-auth/react'
import { Drawer } from 'vaul'
import { Menu, Plus } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAvatar } from '@/hooks/use-avatar'
import { Sidebar } from '@/components/app/shell/sidebar'
import { BottomBar } from '@/components/app/shell/bottom-bar'
import { CommandMenu } from '@/components/app/shell/command-menu'
import { Toaster } from '@/components/app/toaster'
import { useStores } from '@/components/app/shell/stores'
import { TermsUpdateBanner } from '@/components/app/shell/terms-update-banner'

// =============================================
// Rama platformei, în designul Bezeno: meniul fix în stânga, iar pagina pe un
// fundal gri foarte deschis, centrată. Pe telefon: sus meniul (în stânga),
// logo-ul la mijloc și campania nouă (în dreapta); meniul glisează din stânga
// (vaul, ca panourile laterale: se închide și trăgându-l înapoi), iar jos stă
// bara cu paginile folosite cel mai des. Căutarea universală se deschide cu
// ⌘K / Ctrl+K.
// =============================================

const DESKTOP = '(min-width: 1024px)'

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession()
  const { t } = useT()
  const pathname = usePathname()
  const router = useRouter()
  // Meniul de pe telefon e deschis doar pe pagina pe care l-ai deschis: o navigare îl închide
  const [menuAt, setMenuAt] = useState<string | null>(null)
  const mobileOpen = menuAt === pathname
  const setMobileOpen = (open: boolean) => setMenuAt(open ? pathname : null)
  const [searchOpen, setSearchOpen] = useState(false)
  const avatarUrl = useAvatar()
  const { stores, active, switching, choose } = useStores()

  const userName = session?.user?.name || t('settings.default_user')
  const userEmail = session?.user?.email || ''
  const userRole = (session?.user as { role?: string } | undefined)?.role || 'user'
  const admin = userRole === 'admin'

  // Un cont nou își face întâi pașii de pornire (adminii nu)
  useEffect(() => {
    if (!session?.user || admin) return
    fetch('/api/user/me').then(r => r.json()).then(d => { if (d.user?.onboarding_completed === false) router.push('/onboarding') }).catch(() => {})
  }, [session, admin, router])

  // ⌘K / Ctrl+K, de oriunde
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(o => !o) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Pe ecran mare meniul de telefon nu se vede: dacă fereastra se lărgește cât e deschis, se închide (altfel pagina
  // ar rămâne blocată în spatele lui)
  useEffect(() => {
    const media = window.matchMedia(DESKTOP)
    const onChange = () => { if (media.matches) setMenuAt(null) }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const sidebar = (layoutId: string, onNavigate: () => void, onClose?: () => void) => (
    <Sidebar pathname={pathname} admin={admin} layoutId={layoutId} onNavigate={onNavigate} onClose={onClose}
      onSearch={() => { setMobileOpen(false); setSearchOpen(true) }}
      stores={stores} activeStore={active} switching={switching} onChooseStore={choose}
      user={{ name: userName, email: userEmail, avatarUrl }}
      onLogout={() => signOut({ callbackUrl: '/login' })} />
  )

  return (
    <TooltipProvider delayDuration={200}>
      <div className="app flex min-h-screen bg-canvas text-neutral-950">
        {/* Meniul, pe desktop */}
        <aside className="sticky top-0 hidden h-screen w-[264px] shrink-0 border-r border-line bg-rail lg:block">
          {sidebar('nav-active-desktop', () => {})}
        </aside>

        {/* Bara de sus, pe telefon: meniul, logo-ul la mijloc, campania nouă */}
        <div className="fixed inset-x-0 top-0 z-40 grid h-14 grid-cols-[1fr_auto_1fr] items-center border-b border-line bg-white/80 px-4 backdrop-blur-xl lg:hidden">
          <button type="button" onClick={() => setMobileOpen(true)} aria-label={t('sidebar.open_menu')}
            className="grid size-9 place-items-center justify-self-start rounded-full border border-line bg-white outline-none focus-visible:ring-[3px] focus-visible:ring-black/15">
            <Menu className="size-4" />
          </button>
          <Link href="/dashboard" className="flex items-center rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-black/15">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.png" alt="Hontrio" className="h-5 w-auto" />
          </Link>
          <Link href="/campaigns?new=1" aria-label={t('sidebar.new_campaign')}
            className="grid size-9 place-items-center justify-self-end rounded-full bg-black text-white outline-none focus-visible:ring-[3px] focus-visible:ring-black/15">
            <Plus className="size-4" />
          </Link>
        </div>

        {/* Meniul, pe telefon */}
        <Drawer.Root open={mobileOpen} onOpenChange={setMobileOpen} direction="left">
          <Drawer.Portal>
            <Drawer.Overlay className="fixed inset-0 z-50 bg-neutral-950/30 lg:hidden" />
            <Drawer.Content aria-describedby={undefined}
              className="app fixed inset-y-0 left-0 z-50 w-[86%] max-w-[320px] bg-rail shadow-2xl outline-none lg:hidden">
              <Drawer.Title className="sr-only">{t('sidebar.menu_title')}</Drawer.Title>
              {sidebar('nav-active-mobile', () => setMobileOpen(false), () => setMobileOpen(false))}
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>

        <main className="min-w-0 flex-1 px-4 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-20 sm:px-6 lg:px-10 lg:pb-16 lg:pt-8">
          <div className="mx-auto w-full max-w-6xl">
            <TermsUpdateBanner />
            {children}
          </div>
        </main>

        <BottomBar pathname={pathname} admin={admin} />

        <CommandMenu open={searchOpen} onOpenChange={setSearchOpen} admin={admin} stores={stores} activeStoreId={active?.id ?? null} onChooseStore={choose} />
        <Toaster aboveBottomBar />
      </div>
    </TooltipProvider>
  )
}
