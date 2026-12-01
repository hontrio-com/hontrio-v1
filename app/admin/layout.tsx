'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { Drawer } from 'vaul'
import { AlertOctagon, Menu } from 'lucide-react'
import { useT } from '@/lib/i18n/context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AdminSidebar, type AdminCounts } from '@/components/app/shell/admin-sidebar'
import { CommandMenu } from '@/components/app/shell/command-menu'
import { useStores } from '@/components/app/shell/stores'
import { Toaster } from '@/components/app/toaster'

// =============================================
// Rama panoului de administrare: aceeași construcție ca rama platformei
// (designul Bezeno), doar cu paginile de administrare în meniu și fără bara
// de jos de pe telefon.
// =============================================

const DESKTOP = '(min-width: 1024px)'

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { data: session } = useSession()
  const { t } = useT()
  const pathname = usePathname()
  // Meniul de pe telefon e deschis doar pe pagina pe care l-ai deschis: o navigare îl închide
  const [menuAt, setMenuAt] = useState<string | null>(null)
  const mobileOpen = menuAt === pathname
  const setMobileOpen = (open: boolean) => setMenuAt(open ? pathname : null)
  const [searchOpen, setSearchOpen] = useState(false)
  const { stores, active, choose } = useStores()
  // Numerele din meniu și banda „pilot oprit”: se recitesc la fiecare pagină (fără verificarea în doi pași, nimic)
  const [counts, setCounts] = useState<AdminCounts | null>(null)
  useEffect(() => {
    let alive = true
    fetch('/api/admin/counts').then(r => (r.ok ? r.json() : null)).then(d => { if (alive) setCounts(d) }).catch(() => {})
    return () => { alive = false }
  }, [pathname])

  // ⌘K / Ctrl+K, de oriunde
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(o => !o) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Pe ecran mare meniul de telefon nu se vede: dacă fereastra se lărgește cât e deschis, se închide
  useEffect(() => {
    const media = window.matchMedia(DESKTOP)
    const onChange = () => { if (media.matches) setMenuAt(null) }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const user = { name: session?.user?.name || t('settings.default_user'), email: session?.user?.email || '' }
  const sidebar = (layoutId: string, onNavigate: () => void, onClose?: () => void) => (
    <AdminSidebar pathname={pathname} user={user} layoutId={layoutId} onNavigate={onNavigate} onClose={onClose} counts={counts} role={session?.user?.adminRole}
      onSearch={() => { setMobileOpen(false); setSearchOpen(true) }} />
  )

  return (
    <TooltipProvider delayDuration={200}>
      <div className="app flex min-h-screen bg-canvas text-neutral-950">
        <aside className="sticky top-0 hidden h-screen w-[264px] shrink-0 border-r border-line bg-rail lg:block">
          {sidebar('admin-nav-desktop', () => {})}
        </aside>

        {/* Bara de sus, pe telefon: meniul și logo-ul la mijloc, ca în platformă */}
        <div className="fixed inset-x-0 top-0 z-40 grid h-14 grid-cols-[1fr_auto_1fr] items-center border-b border-line bg-white/80 px-4 backdrop-blur-xl lg:hidden">
          <button type="button" onClick={() => setMobileOpen(true)} aria-label={t('sidebar.open_menu')}
            className="grid size-9 place-items-center justify-self-start rounded-full border border-line bg-white outline-none focus-visible:ring-[3px] focus-visible:ring-black/15">
            <Menu className="size-4" />
          </button>
          <Link href="/admin/stats" className="flex items-center rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-black/15">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-black.png" alt="Hontrio" className="h-5 w-auto" />
          </Link>
        </div>
        <Drawer.Root open={mobileOpen} onOpenChange={setMobileOpen} direction="left">
          <Drawer.Portal>
            <Drawer.Overlay className="fixed inset-0 z-50 bg-neutral-950/30 lg:hidden" />
            <Drawer.Content aria-describedby={undefined}
              className="app fixed inset-y-0 left-0 z-50 w-[86%] max-w-[320px] bg-rail shadow-2xl outline-none lg:hidden">
              <Drawer.Title className="sr-only">{t('sidebar.menu_title')}</Drawer.Title>
              {sidebar('admin-nav-mobile', () => setMobileOpen(false), () => setMobileOpen(false))}
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>

        <main className="min-w-0 flex-1 px-4 pb-16 pt-20 sm:px-6 lg:px-10 lg:pt-8">
          <div className="mx-auto w-full max-w-6xl">
            {/* Oprirea de urgență a pilotului se vede pe toate paginile, cât timp este pornită */}
            {counts?.pilot_paused && (
              <Link href="/admin/health" className="mb-6 flex items-center gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-[13px] font-medium text-red-800 transition-colors hover:bg-red-100">
                <AlertOctagon className="size-4 shrink-0" />
                <span className="flex-1">{t('admin.pilot_all_banner')}</span>
                <span className="underline underline-offset-2">{t('admin.pilot_all_banner_link')}</span>
              </Link>
            )}
            {children}
          </div>
        </main>

        <CommandMenu open={searchOpen} onOpenChange={setSearchOpen} admin stores={stores} activeStoreId={active?.id ?? null} onChooseStore={choose} />
        <Toaster />
      </div>
    </TooltipProvider>
  )
}
