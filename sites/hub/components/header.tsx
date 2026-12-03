'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowRight, Menu, X } from 'lucide-react'
import { LiquidGlass } from '@/components/liquid-glass'
import { NAV, START_HREF, STRIP_KEY } from '@/lib/site'
import { cx, pill, Shine } from '@/components/ui'

// =============================================
// The header, full width: a black strip with the news on top (it can be closed and stays
// closed), then the bar with the logo, the sections and "Get started". At the top of the
// page the bar is clear; once the page moves, the strip folds away and the bar turns to
// liquid glass: the page shows through it, bent along its bottom edge, which catches the
// light. A drop of glass slides under the section you point at (or the one in view),
// stretching as it goes. On phones the sections open in a glass panel under the bar.
// =============================================

const NAV_IDS = NAV.map(n => n.id)

// ─── Scroll position ─────────────────────────────────────────────────────────
function subscribeScroll(onChange: () => void) {
  window.addEventListener('scroll', onChange, { passive: true })
  return () => window.removeEventListener('scroll', onChange)
}

/** Has the page moved away from the very top? (on the server: no) */
function useScrolled() {
  return useSyncExternalStore(subscribeScroll, () => window.scrollY > 8, () => false)
}

// ─── The announcement strip ──────────────────────────────────────────────────
const stripListeners = new Set<() => void>()
let closedNow = false

function subscribeStrip(onChange: () => void) {
  stripListeners.add(onChange)
  return () => {
    stripListeners.delete(onChange)
  }
}

/** Closed on this visit, or on an earlier one (the layout's script marks <html> before the page paints). */
function readStripClosed() {
  return closedNow || document.documentElement.dataset.strip === 'off'
}

function closeStrip() {
  closedNow = true
  try {
    localStorage.setItem(STRIP_KEY, '1')
  } catch {
    /* no storage: closed for this visit only */
  }
  stripListeners.forEach(l => l())
}

function useStripClosed() {
  return useSyncExternalStore(subscribeStrip, readStripClosed, () => false)
}

// ─── The section in view ─────────────────────────────────────────────────────
/** The header section crossing the middle of the screen (none over the hero and the final form). */
function useActiveSection() {
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const visible = new Map<string, boolean>()
    const observer = new IntersectionObserver(
      entries => {
        for (const e of entries) visible.set(e.target.id, e.isIntersecting)
        setActive(NAV_IDS.find(id => visible.get(id)) ?? null)
      },
      { rootMargin: '-45% 0px -54% 0px' },
    )
    for (const id of NAV_IDS) {
      const el = document.getElementById(id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [])
  return active
}

// ─── The sections, with the sliding drop ─────────────────────────────────────
function DesktopNav({ active }: { active: string | null }) {
  const navRef = useRef<HTMLElement>(null)
  const dropRef = useRef<HTMLSpanElement>(null)
  const last = useRef<{ left: number; width: number } | null>(null)
  const [pointed, setPointed] = useState<string | null>(null)
  const target = pointed ?? active

  useEffect(() => {
    const nav = navRef.current
    const drop = dropRef.current
    if (!nav || !drop) return
    const place = (animate: boolean) => {
      const link = target ? nav.querySelector<HTMLElement>(`[data-nav="${target}"]`) : null
      if (!link) {
        drop.style.opacity = '0'
        last.current = null
        return
      }
      const left = link.offsetLeft
      const right = nav.clientWidth - left - link.offsetWidth
      const prev = last.current
      // The edge in front sets off first and the one behind catches up: the drop stretches, then settles.
      // From nothing, it appears in place.
      drop.style.transitionDuration =
        animate && prev ? (left > prev.left ? '440ms, 260ms, 180ms' : '260ms, 440ms, 180ms') : '0ms, 0ms, 180ms'
      drop.style.left = `${left}px`
      drop.style.right = `${right}px`
      drop.style.opacity = '1'
      last.current = { left, width: nav.clientWidth }
    }
    place(true)
    // When the text settles into its font, the links move: the drop follows without sliding
    const resize = new ResizeObserver(() => {
      if (last.current && last.current.width !== nav.clientWidth) place(false)
    })
    resize.observe(nav)
    return () => resize.disconnect()
  }, [target])

  return (
    <nav ref={navRef} aria-label="Sections" className="relative hidden h-9 items-center lg:flex" onMouseLeave={() => setPointed(null)}>
      <span
        ref={dropRef}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 rounded-full bg-black/[0.06] opacity-0 shadow-[inset_0_0_0_0.5px_rgba(0,0,0,0.04),inset_0_1px_0_rgba(255,255,255,0.7)] transition-[left,right,opacity] ease-[cubic-bezier(0.3,1.3,0.5,1)]"
      />
      {NAV.map(n => (
        <a
          key={n.id}
          href={`/#${n.id}`}
          data-nav={n.id}
          aria-current={active === n.id ? 'true' : undefined}
          onMouseEnter={() => setPointed(n.id)}
          onFocus={() => setPointed(n.id)}
          onBlur={() => setPointed(null)}
          className={cx(
            'relative inline-flex h-9 items-center whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-ink',
            target === n.id ? 'text-ink' : 'text-neutral-600 hover:text-ink',
          )}
        >
          {n.label}
        </a>
      ))}
    </nav>
  )
}

export function Header() {
  const scrolled = useScrolled()
  const stripClosed = useStripClosed()
  const active = useActiveSection()
  const [open, setOpen] = useState(false)
  const stripShown = !stripClosed && !scrolled
  const close = () => setOpen(false)

  // The phone menu: Escape closes it, and so does a screen wide enough for the full bar.
  // While it is open, the page behind it stays put.
  useEffect(() => {
    if (!open) return
    const wide = window.matchMedia('(min-width: 1024px)')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onWide = () => {
      if (wide.matches) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    wide.addEventListener('change', onWide)
    document.documentElement.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      wide.removeEventListener('change', onWide)
      document.documentElement.style.overflow = ''
    }
  }, [open])

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-[60] focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-white"
      >
        Skip to content
      </a>

      {/* Behind the phone menu: dims the page, and a tap on it closes the menu */}
      <div
        aria-hidden
        onClick={close}
        className={cx(
          'fixed inset-0 z-40 bg-black/20 transition-opacity duration-300 lg:hidden',
          open ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      />

      <header className="fixed inset-x-0 top-0 z-50">
        {/* The strip folds by its row height, so nothing below it jumps */}
        <div
          data-strip
          inert={!stripShown}
          className={cx(
            'grid bg-ink text-white transition-[grid-template-rows] duration-300 ease-out',
            stripShown ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
          )}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="relative mx-auto flex h-9 max-w-6xl items-center justify-center px-11 text-[12.5px]">
              <a href={START_HREF} className="group flex min-w-0 items-center gap-2 text-white/75 transition-colors hover:text-white">
                <span aria-hidden className="relative flex size-1.5 shrink-0">
                  <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:hidden" />
                  <span className="relative size-1.5 rounded-full bg-emerald-400" />
                </span>
                <span className="truncate">
                  <span className="sm:hidden">Business Hub is open in ChatGPT.</span>
                  <span className="hidden sm:inline">ChatGPT Business Hub is now open to online stores.</span>
                </span>
                <span className="hidden shrink-0 font-medium text-white sm:inline">We’ll set yours up</span>
                <ArrowRight aria-hidden className="size-3 shrink-0 transition-transform group-hover:translate-x-0.5" />
              </a>
              <button
                type="button"
                onClick={closeStrip}
                aria-label="Dismiss"
                className="absolute right-3 grid size-6 place-items-center rounded-full text-white/50 transition hover:bg-white/10 hover:text-white"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="relative">
          {/* The glass, behind the bar's content: clear at the top of the page, there once it moves */}
          <LiquidGlass
            edges="bottom"
            bezel={14}
            strength={10}
            className={cx(
              'glass glass-bar pointer-events-none absolute inset-0 [--glass-tint:0.7] transition-opacity duration-300',
              scrolled || open ? 'opacity-100' : 'opacity-0',
            )}
          />
          <div className="relative mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 lg:grid lg:grid-cols-[1fr_auto_1fr]">
            <Link href="/" aria-label="Hontrio home" onClick={close} className="flex shrink-0 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink">
              <Image src="/logo-black.png" alt="Hontrio" width={772} height={106} loading="eager" className="h-[18px] w-auto sm:h-[22px]" />
            </Link>

            <DesktopNav active={active} />

            <div className="flex items-center justify-end gap-1.5">
              <a href={START_HREF} className={cx(pill, 'hidden h-9 whitespace-nowrap rounded-full px-4 text-sm min-[380px]:inline-flex')}>
                <Shine />
                <span className="relative">Get started</span>
                <ArrowRight aria-hidden className="relative size-3.5 transition-transform group-hover:translate-x-0.5" />
              </a>
              <button
                type="button"
                onClick={() => setOpen(o => !o)}
                aria-expanded={open}
                aria-controls="site-menu"
                aria-label={open ? 'Close menu' : 'Open menu'}
                className="grid size-10 place-items-center rounded-full text-ink transition hover:bg-black/[0.06] lg:hidden"
              >
                {open ? <X aria-hidden className="size-5" /> : <Menu aria-hidden className="size-5" />}
              </button>
            </div>
          </div>
        </div>

        {/* Phones: the sections in a glass panel under the bar, whiter so the text stays clear */}
        <div id="site-menu" inert={!open} className="pointer-events-none absolute inset-x-0 top-full lg:hidden">
          <LiquidGlass
            edges="bottom"
            bezel={18}
            strength={14}
            className={cx(
              'glass glass-bar px-5 pb-6 pt-1 [--glass-tint:0.78] transition-[opacity,transform,visibility] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]',
              open ? 'pointer-events-auto visible translate-y-0 opacity-100' : 'invisible -translate-y-2 opacity-0',
            )}
          >
            <nav aria-label="Sections">
              {NAV.map(n => (
                <a
                  key={n.id}
                  href={`/#${n.id}`}
                  onClick={close}
                  aria-current={active === n.id ? 'true' : undefined}
                  className="block border-b border-black/[0.07] py-4 text-[17px] font-medium text-neutral-800 aria-[current]:text-ink"
                >
                  {n.label}
                </a>
              ))}
            </nav>
            <a href={START_HREF} onClick={close} className={cx(pill, 'mt-5 h-12 w-full rounded-full text-[15px]')}>
              <Shine />
              <span className="relative">Get started</span>
              <ArrowRight aria-hidden className="relative size-4 transition-transform group-hover:translate-x-0.5" />
            </a>
          </LiquidGlass>
        </div>
      </header>
    </>
  )
}
