'use client'

import { useSyncExternalStore } from 'react'
import { LAUNCH_ENDS_AT, SPOTS_LEFT } from '@/lib/site'

// =============================================
// The launch offer on the price card: "Launch price" with the spots still open, and the
// time left until the fixed end date (lib/site.ts). The clock ticks every 20 seconds and
// shows days, hours and minutes. Once the date passes, all of it disappears by itself.
// On the server (and in the first paint) the clock shows dashes, then fills in.
// =============================================

const ENDS = new Date(LAUNCH_ENDS_AT).getTime()
const TICK = 20_000

function subscribe(onTick: () => void) {
  const id = window.setInterval(onTick, TICK)
  return () => window.clearInterval(id)
}

/** The time now, rounded to the tick, so the value holds still between ticks. */
function useNow() {
  return useSyncExternalStore(subscribe, () => Math.floor(Date.now() / TICK) * TICK, () => null)
}

const ENDS_LABEL = new Date(ENDS).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })

function Unit({ value, label }: { value: string; label: string }) {
  return (
    <span className="flex flex-col items-center rounded-xl bg-white px-2 py-1.5 shadow-[0_0_0_1px_rgba(0,0,0,0.05)]">
      <span className="text-[17px] font-semibold leading-tight tabular-nums text-ink">{value}</span>
      <span className="text-[10.5px] text-neutral-500">{label}</span>
    </span>
  )
}

/** "Launch price" and the spots left, over the plan's name. */
export function LaunchBadge() {
  const now = useNow()
  if (now !== null && now >= ENDS) return null
  return (
    <div className="mb-4 flex items-center justify-between gap-3 text-[13px]">
      <span className="inline-flex items-center gap-2 font-semibold text-ink">
        <span aria-hidden className="relative flex size-1.5">
          <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:hidden" />
          <span className="relative size-1.5 rounded-full bg-emerald-500" />
        </span>
        Launch price
      </span>
      <span className="font-medium text-neutral-600">{SPOTS_LEFT} spots left</span>
    </div>
  )
}

/** The time left at the launch price. */
export function LaunchClock() {
  const now = useNow()
  if (now !== null && now >= ENDS) return null
  const left = now === null ? null : ENDS - now
  const days = left === null ? '–' : String(Math.floor(left / 86_400_000))
  const hours = left === null ? '–' : String(Math.floor((left % 86_400_000) / 3_600_000)).padStart(2, '0')
  const minutes = left === null ? '–' : String(Math.floor((left % 3_600_000) / 60_000)).padStart(2, '0')
  return (
    <div className="mt-6 flex items-center justify-between gap-4">
      <p className="text-[13px] leading-snug text-neutral-600">
        This price ends
        <br />
        <span className="font-medium text-ink">{ENDS_LABEL}</span>
      </p>
      <div role="timer" aria-label="Time left at this price" className="grid grid-cols-3 gap-1.5">
        <Unit value={days} label="days" />
        <Unit value={hours} label="hrs" />
        <Unit value={minutes} label="min" />
      </div>
    </div>
  )
}
