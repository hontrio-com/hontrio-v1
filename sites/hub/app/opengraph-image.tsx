import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ImageResponse } from 'next/og'

// =============================================
// The preview image when the site is shared (Open Graph and Twitter): the hero in black and
// white, with Google in its colors as on the page. Geist, as on the site, fetched whole from
// Google Fonts (a subset of only these letters spaced some words too wide); without the
// network it falls back to the default font. Built once, with the site, so it costs nothing.
// =============================================

export const alt = 'Get your store into ChatGPT before your competitors do.'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

const KICKER_A = 'Twenty years ago it was'
const KICKER_B = '. Now it’s ChatGPT.'
const TITLE_A = 'Get your store into ChatGPT'
const TITLE_B = 'before your competitors do.'
const FOOT = 'ChatGPT Business Hub setup for online stores'
const DOMAIN = 'gpt.hontrio.com'

const GOOGLE: [string, string][] = [
  ['G', '#4285F4'],
  ['o', '#EA4335'],
  ['o', '#FBBC05'],
  ['g', '#4285F4'],
  ['l', '#34A853'],
  ['e', '#EA4335'],
]

type Font = { name: string; data: ArrayBuffer; weight: 400 | 600; style: 'normal' }

async function geist(): Promise<Font[]> {
  try {
    const url = 'https://fonts.googleapis.com/css2?family=Geist:wght@400;600'
    const css = await (await fetch(url, { signal: AbortSignal.timeout(3000) })).text()
    const faces = [...css.matchAll(/font-weight:\s*(\d+);[\s\S]*?src:\s*url\((.+?)\)\s*format\('(?:opentype|truetype)'\)/g)]
    return await Promise.all(
      faces.map(async ([, weight, src]) => {
        const res = await fetch(src, { signal: AbortSignal.timeout(3000) })
        if (!res.ok) throw new Error(`font ${res.status}`)
        return { name: 'Geist', data: await res.arrayBuffer(), weight: (weight === '600' ? 600 : 400) as 400 | 600, style: 'normal' as const }
      }),
    )
  } catch {
    return []
  }
}

export default async function Image() {
  const [logo, fonts] = await Promise.all([
    readFile(join(process.cwd(), 'public/logo-black.png')),
    geist(),
  ])

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: '#ffffff',
          color: '#0a0a0a',
          padding: '64px 80px',
          fontFamily: 'Geist',
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`data:image/png;base64,${logo.toString('base64')}`} width={176} height={24} alt="" />
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {/* Each run of text in its own box: Satori drops the spaces where text meets an element */}
          <div style={{ display: 'flex', fontSize: 28, color: '#737373' }}>
            <div style={{ display: 'flex', whiteSpace: 'pre', textAlign: 'left' }}>{KICKER_A}</div>
            <div style={{ display: 'flex', marginLeft: 8, fontWeight: 600 }}>
              {GOOGLE.map(([letter, color], i) => (
                <div key={i} style={{ display: 'flex', color }}>
                  {letter}
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', whiteSpace: 'pre' }}>{KICKER_B}</div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', marginTop: 22, fontSize: 76, fontWeight: 600, letterSpacing: -2.5, lineHeight: 1.05 }}>
            <div style={{ display: 'flex', whiteSpace: 'pre', textAlign: 'left' }}>{TITLE_A}</div>
            <div style={{ display: 'flex', whiteSpace: 'pre', textAlign: 'left', color: '#a3a3a3' }}>{TITLE_B}</div>
          </div>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 24, color: '#737373' }}>
          <span>{FOOT}</span>
          <span style={{ color: '#0a0a0a', fontWeight: 600 }}>{DOMAIN}</span>
        </div>
      </div>
    ),
    { ...size, fonts },
  )
}
