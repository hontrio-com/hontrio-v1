'use client'

import Link from 'next/link'
import { motion } from 'framer-motion'
import { useT } from '@/lib/i18n/context'
import { cn } from '@/lib/utils'
import { BOTTOM_TABS, activeItem } from '@/components/app/shell/nav'

// =============================================
// Bara de jos, pe telefon: paginile folosite cel mai des, la un deget
// distanță, pe o capsulă albă care plutește deasupra paginii. Pagina deschisă
// stă pe o pastilă neagră, ca butonul „Campanie nouă", care alunecă de la o
// pagină la alta. Pe ecran mare nu apare: acolo e meniul din stânga.
// =============================================

export function BottomBar({ pathname, admin }: { pathname: string; admin: boolean }) {
  const { t } = useT()
  const current = activeItem(pathname, admin)

  return (
    <nav aria-label={t('sidebar.bottom_nav')}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:hidden">
      <div className="pointer-events-auto mx-auto flex max-w-[440px] items-stretch gap-1 rounded-[1.6rem] border border-black/[0.06] bg-white/85 p-1.5 shadow-[0_18px_40px_-16px_rgba(0,0,0,0.3),0_2px_8px_-2px_rgba(0,0,0,0.06)] backdrop-blur-xl backdrop-saturate-150">
        {BOTTOM_TABS.map(tab => {
          const active = current?.href === tab.href
          return (
            <Link key={tab.href} href={tab.href} aria-current={active ? 'page' : undefined}
              className={cn('relative flex min-w-0 flex-1 flex-col items-center gap-1 rounded-[1.15rem] px-1 pb-1.5 pt-2 text-[10.5px] font-medium tracking-[-0.01em] outline-none focus-visible:ring-[3px] focus-visible:ring-black/15',
                active ? 'text-white' : 'text-neutral-500 active:bg-neutral-100')}>
              {active && (
                // Tranziția globală (globals.css) ar întârzia pastila în urma animației: o oprim aici
                <motion.span layoutId="bottom-tab" aria-hidden style={{ transition: 'none' }}
                  className="absolute inset-0 rounded-[1.15rem] bg-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_8px_18px_-8px_rgba(0,0,0,0.6)]"
                  transition={{ type: 'spring', stiffness: 420, damping: 38 }} />
              )}
              <tab.icon className="relative size-[19px]" strokeWidth={active ? 2.2 : 1.8} />
              <span className="relative max-w-full truncate">{t(tab.label)}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
