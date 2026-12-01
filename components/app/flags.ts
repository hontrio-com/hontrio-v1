'use client'

import { useEffect, useState } from 'react'

// =============================================
// O funcție pornită pentru contul din sesiune (feature flags, lib/flags.ts).
// Lista se citește o singură dată pe pagină și se împarte între componente.
// Cât se încarcă, funcția contează ca oprită.
// =============================================

let request: Promise<string[]> | null = null

function loadFlags(): Promise<string[]> {
  request ??= fetch('/api/flags').then(r => (r.ok ? r.json() : { flags: [] })).then(d => (Array.isArray(d.flags) ? d.flags as string[] : [])).catch(() => [])
  return request
}

export function useFlag(key: string): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let alive = true
    loadFlags().then(flags => { if (alive) setOn(flags.includes(key)) })
    return () => { alive = false }
  }, [key])
  return on
}
