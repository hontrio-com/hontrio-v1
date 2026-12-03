'use client'

import { useEffect, useId, useRef, type ReactNode } from 'react'

// =============================================
// Liquid glass, in the manner of Apple's material: the page shows through, bent at the
// rim the way light bends through the edge of a lens, with a lit edge on top.
//
// Every browser gets the blur, the tint and the lit edge (globals.css, `.glass`). The
// bending needs an SVG filter inside backdrop-filter, which only Chromium draws (Chrome,
// Edge, Opera). There a displacement map is drawn for the element's exact size and shape:
// within `bezel` px of the edge, each point shows the page from a little further in (up to
// `strength` px), most at the very edge and fading to nothing where the flat middle starts.
// A full-width bar bends only at its bottom edge (the only edge the page crosses); a
// floating shape bends all around. While the size changes, the last map stretches along;
// a new one is drawn once the size settles.
// =============================================

type Props = {
  /** Size, position and look; include `glass` (and a rounded-* class matching `radius` for shapes). */
  className?: string
  /** 'bottom' for a full-width bar, 'all' for a floating shape. */
  edges?: 'bottom' | 'all'
  /** Corner radius in px, or 'pill' for a capsule (half the height). Shapes only. */
  radius?: number | 'pill'
  /** Width of the bending rim, in px. */
  bezel?: number
  /** How far the rim reaches in for what it shows, in px. */
  strength?: number
  children?: ReactNode
}

type NavigatorBrands = Navigator & { userAgentData?: { brands?: { brand: string }[] } }

function canRefract() {
  if (window.matchMedia('(prefers-reduced-transparency: reduce)').matches) return false
  return !!(navigator as NavigatorBrands).userAgentData?.brands?.some(b => b.brand === 'Chromium')
}

/** How much a point `depth` px inside the rim is pulled: all of it at the edge, none where the flat part starts. */
function pull(depth: number, bezel: number) {
  return depth > 0 && depth < bezel ? (1 - depth / bezel) ** 2 : 0
}

/**
 * The displacement map, as a PNG data URL: red moves sideways, green up and down,
 * 128 stays put. Every point of the rim looks inward, along the normal of the edge.
 */
function displacementMap(w: number, h: number, edges: 'bottom' | 'all', radius: number, bezel: number) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  const img = ctx.createImageData(w, h)
  const r = Math.min(radius, w / 2, h / 2)
  const hw = w / 2
  const hh = h / 2
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let dx = 0
      let dy = 0
      if (edges === 'bottom') {
        // Straight up from the bottom edge
        dy = -pull(h - (y + 0.5), bezel)
      } else {
        const px = x + 0.5 - hw
        const py = y + 0.5 - hh
        // Distance to the rounded rectangle's edge (positive inside)
        const qx = Math.abs(px) - (hw - r)
        const qy = Math.abs(py) - (hh - r)
        const depth = -(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r)
        const p = pull(depth, bezel)
        if (p > 0) {
          // The inward normal: from the corner's circle in the corners, straight in along the sides
          if (qx > 0 && qy > 0) {
            const len = Math.hypot(qx, qy) || 1
            dx = ((-Math.sign(px) * qx) / len) * p
            dy = ((-Math.sign(py) * qy) / len) * p
          } else if (qx > qy) {
            dx = -Math.sign(px) * p
          } else {
            dy = -Math.sign(py) * p
          }
        }
      }
      const i = (y * w + x) * 4
      img.data[i] = Math.round(128 + dx * 127)
      img.data[i + 1] = Math.round(128 + dy * 127)
      img.data[i + 2] = 128
      img.data[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvas.toDataURL()
}

export function LiquidGlass({ className, edges = 'all', radius = 0, bezel = 16, strength = 12, children }: Props) {
  const filterId = `glass-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const ref = useRef<HTMLDivElement>(null)
  const imageRef = useRef<SVGFEImageElement>(null)
  const displaceRef = useRef<SVGFEDisplacementMapElement>(null)

  useEffect(() => {
    const el = ref.current
    const image = imageRef.current
    const displace = displaceRef.current
    if (!el || !image || !displace || !canRefract()) return
    let timer = 0
    let drawn = ''
    const draw = () => {
      const w = el.offsetWidth
      const h = el.offsetHeight
      if (!w || !h || drawn === `${w}x${h}`) return
      drawn = `${w}x${h}`
      const map = displacementMap(w, h, edges, radius === 'pill' ? h / 2 : radius, Math.min(bezel, edges === 'all' ? h / 2 : h))
      if (!map) return
      image.setAttribute('href', map)
      image.setAttribute('width', String(w))
      image.setAttribute('height', String(h))
      displace.setAttribute('scale', String(strength * 2))
      el.style.setProperty('--glass-filter', `url(#${filterId})`)
      el.dataset.refract = ''
    }
    const resize = new ResizeObserver(() => {
      image.setAttribute('width', String(el.offsetWidth))
      image.setAttribute('height', String(el.offsetHeight))
      window.clearTimeout(timer)
      timer = window.setTimeout(draw, 140)
    })
    resize.observe(el)
    draw()
    return () => {
      resize.disconnect()
      window.clearTimeout(timer)
    }
  }, [filterId, edges, radius, bezel, strength])

  return (
    <div ref={ref} className={className}>
      <svg aria-hidden width="0" height="0" className="pointer-events-none absolute">
        <filter id={filterId} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feImage ref={imageRef} x="0" y="0" width="1" height="1" preserveAspectRatio="none" result="map" />
          <feDisplacementMap ref={displaceRef} in="SourceGraphic" in2="map" scale="0" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </svg>
      {children}
    </div>
  )
}
