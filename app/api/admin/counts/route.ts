import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { attentionItems } from '@/lib/admin/attention'

// =============================================
// GET /api/admin/counts — numerele din meniul panoului: ce necesită atenție
// (critic și de atenționat), tichetele fără niciun răspuns și dacă pilotul
// este oprit pentru toate conturile (banda de sus).
// =============================================

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ attention: 0, tickets: 0, pilot_paused: false }, { status: 403 })
  try {
    const items = await attentionItems(createAdminClient())
    return NextResponse.json({
      attention: items.filter(i => i.severity !== 'info').length,
      tickets: items.filter(i => i.kind === 'ticket_waiting').length,
      pilot_paused: items.some(i => i.kind === 'pilot_paused_all'),
    })
  } catch {
    return NextResponse.json({ attention: 0, tickets: 0, pilot_paused: false })
  }
}
