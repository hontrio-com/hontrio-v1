import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'

// =============================================
// GET /api/health — publică, pentru verificarea din afară (UptimeRobot, Better
// Stack): 200 când serverul și baza de date răspund, 503 altfel. Fără nimic
// despre conturi. Răspunsul se ține minte 30 de secunde în fiecare instanță,
// ca o verificare deasă să nu încarce baza.
// =============================================

let cached: { at: number; ok: boolean; ms: number } | null = null

export async function GET() {
  const now = Date.now()
  if (!cached || now - cached.at > 30_000) {
    const start = Date.now()
    let ok = false
    try {
      const { error } = await Promise.race([
        createAdminClient().from('users').select('id').limit(1),
        new Promise<{ error: Error }>(resolve => setTimeout(() => resolve({ error: new Error('timeout') }), 3000)),
      ])
      ok = !error
    } catch {
      ok = false
    }
    cached = { at: now, ok, ms: Date.now() - start }
  }
  return NextResponse.json({ ok: cached.ok, db_ms: cached.ms, at: new Date(cached.at).toISOString() }, {
    status: cached.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  })
}
