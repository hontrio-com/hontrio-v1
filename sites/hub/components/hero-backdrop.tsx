'use client'

import dynamic from 'next/dynamic'

// =============================================
// The hero's background: Waves from React Bits, a field of fine black lines that bend
// under the cursor, kept faint. Over it: a white glow behind the text, a fade under the
// header and a fade into the next section. It loads after the page, in the browser only.
// =============================================

const Waves = dynamic(() => import('@/components/backgrounds/Waves'), { ssr: false })

export function HeroBackdrop() {
  return (
    <div className="absolute inset-0 -z-10">
      <div className="absolute inset-0 animate-[hero-in_900ms_ease-out_both]">
        <Waves lineColor="#0a0a0a" lightMode opacity={0.3} spacing={12} amplitude={30} speed={0.6} />
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(ellipse 46% 40% at 50% 52%, rgb(255 255 255 / 0.92), rgb(255 255 255 / 0.5) 55%, rgb(255 255 255 / 0) 85%)',
        }}
      />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-36 bg-linear-to-b from-white to-white/0" />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-linear-to-b from-white/0 to-white" />
    </div>
  )
}
