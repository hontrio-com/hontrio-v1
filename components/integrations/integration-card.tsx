'use client'

import type { CSSProperties, ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { CommercePlatform } from '@/lib/commerce/platforms'
import { Card } from '@/components/app/surface'
import { Skeleton } from '@/components/app/feedback'

// =============================================
// Cardul unei integrări din Setări: logo-ul oficial pe o scenă în culorile
// mărcii (pete de culoare la colțuri, granulație fină, lumină albă în mijloc,
// ca logo-ul să se vadă curat), numele, o frază scurtă, starea și ce poți face.
// Formularele și detaliile se deschid într-o fereastră.
// =============================================

export type IntegrationState = 'connected' | 'warning' | 'error' | 'idle'
export type IntegrationBrand = CommercePlatform | 'google_ads' | 'merchant'

const STATE_STYLES: Record<Exclude<IntegrationState, 'idle'>, { text: string; dot: string }> = {
  connected: { text: 'text-emerald-700', dot: 'bg-emerald-500' },
  warning: { text: 'text-amber-700', dot: 'bg-amber-500' },
  error: { text: 'text-red-700', dot: 'bg-red-500' },
}

// Culorile scenei, din paleta fiecărei mărci, deschise destul cât logo-ul (cu textul lui închis) să iasă în față.
// Petele stau la colțuri: stânga sus, dreapta sus, dreapta jos, stânga jos.
const STAGES: Record<IntegrationBrand, { base: string; spots: [string, string, string, string] }> = {
  edinio: { base: '#ecfbef', spots: ['#9eeeb0', '#dcf7a8', '#8fe4c6', '#c2f3d0'] },
  woocommerce: { base: '#f5effd', spots: ['#d2bdf9', '#f2c5ea', '#c4bcf8', '#e3cdfa'] },
  shopify: { base: '#f2f9e9', spots: ['#c9ea9f', '#b3e8cd', '#e2f0a6', '#c0e3b6'] },
  gomag: { base: '#fbf3f3', spots: ['#fbbfb6', '#c0d3f8', '#ffd2b0', '#cbd7fa'] },
  merchantpro: { base: '#f3f1fc', spots: ['#c8bbf4', '#b7eacb', '#d6c8f8', '#c3edd3'] },
  opencart: { base: '#eff8fd', spots: ['#b2def8', '#bbede8', '#c1d6fa', '#cdeaf9'] },
  google_ads: { base: '#f5f8fe', spots: ['#bfd5fc', '#fbe39e', '#b7e5c8', '#cddcfc'] },
  merchant: { base: '#f2f6fe', spots: ['#bcd2fb', '#c0e3fa', '#cbcff9', '#bfe5d3'] },
}

function stageStyle(brand: IntegrationBrand): CSSProperties {
  const { base, spots: [tl, tr, br, bl] } = STAGES[brand]
  return {
    backgroundColor: base,
    backgroundImage: [
      // Lumina din mijloc: în spatele logo-ului, scena este aproape albă
      'radial-gradient(40% 62% at 50% 52%, rgba(255,255,255,0.96) 0%, rgba(255,255,255,0.6) 48%, rgba(255,255,255,0) 100%)',
      `radial-gradient(70% 100% at 0% 0%, ${tl} 0%, transparent 70%)`,
      `radial-gradient(70% 100% at 100% 0%, ${tr} 0%, transparent 70%)`,
      `radial-gradient(70% 100% at 100% 100%, ${br} 0%, transparent 70%)`,
      `radial-gradient(70% 100% at 0% 100%, ${bl} 0%, transparent 70%)`,
    ].join(', '),
  }
}

// Granulația: zgomot gri, cu contrast mărit, desenat o singură dată (SVG) și repetat peste culori.
// Amestecat „overlay", se vede pe culori și aproape deloc pe lumina albă din spatele logo-ului.
const GRAIN = `url("data:image/svg+xml,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='g' x='0' y='0' color-interpolation-filters='sRGB'>"
  + "<feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/>"
  + "<feComponentTransfer><feFuncR type='linear' slope='2.4' intercept='-0.7'/><feFuncG type='linear' slope='2.4' intercept='-0.7'/>"
  + "<feFuncB type='linear' slope='2.4' intercept='-0.7'/><feFuncA type='linear' slope='0' intercept='1'/></feComponentTransfer>"
  + "</filter><rect width='100%' height='100%' filter='url(#g)'/></svg>",
)}")`

export function IntegrationCard({ brand, logo, name, tagline, state = 'idle', stateLabel, badge, details, actions, loading }: {
  brand: IntegrationBrand
  logo: ReactNode
  name: string
  tagline: string
  state?: IntegrationState
  stateLabel?: string
  /** O etichetă pe scenă, în stânga sus (ex. „Recomandat"). */
  badge?: ReactNode
  /** Ce este legat acum (magazinul, contul): un rând sau două. */
  details?: ReactNode
  actions: ReactNode
  /** Starea încă se citește: în locul ei și al butoanelor, schițe. */
  loading?: boolean
}) {
  const style = state !== 'idle' && !loading ? STATE_STYLES[state] : null
  return (
    <Card className="group flex flex-col p-1.5 transition-colors duration-200 hover:border-neutral-300">
      <div className="relative isolate flex h-[112px] items-center justify-center overflow-hidden rounded-[0.95rem] ring-1 ring-inset ring-black/[0.06]">
        <div aria-hidden className="absolute inset-0 transition-[filter] duration-500 group-hover:saturate-150" style={stageStyle(brand)} />
        <div aria-hidden className="pointer-events-none absolute inset-0 opacity-55 mix-blend-overlay" style={{ backgroundImage: GRAIN, backgroundSize: '160px 160px' }} />
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-px bg-white/70" />
        <div className="relative transition-transform duration-300 ease-out group-hover:scale-[1.05]">{logo}</div>
        {badge && <span className="absolute left-2.5 top-2.5">{badge}</span>}
        {style && stateLabel && (
          <span className={cn('absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.06] backdrop-blur-sm', style.text)}>
            <span className={cn('size-1.5 rounded-full', style.dot)} />
            {stateLabel}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col px-3.5 pb-3.5 pt-3.5">
        <p className="text-[15px] font-semibold tracking-[-0.01em] text-neutral-950">{name}</p>
        <p className="mt-0.5 text-[12.5px] leading-snug text-neutral-500">{tagline}</p>
        {loading ? (
          <div className="mt-auto space-y-2 pt-4"><Skeleton className="h-10 rounded-full" /></div>
        ) : (
          <>
            {details && (
              <div className="mt-3 min-w-0 space-y-0.5 rounded-xl bg-neutral-50 px-3 py-2 text-[12.5px] text-neutral-500 ring-1 ring-inset ring-neutral-200/60">{details}</div>
            )}
            <div className="mt-auto flex items-center gap-2 pt-4">{actions}</div>
          </>
        )}
      </div>
    </Card>
  )
}
