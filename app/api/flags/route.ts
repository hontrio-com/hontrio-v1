import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { flagsForUser } from '@/lib/flags'

// =============================================
// GET /api/flags — funcțiile pornite pentru contul din sesiune (lib/flags.ts).
// Fără sesiune: niciuna.
// =============================================

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) return NextResponse.json({ flags: [] })
  try {
    return NextResponse.json({ flags: await flagsForUser(createAdminClient(), session.user.id) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ flags: [] })
  }
}
