import { NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth/auth.config'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'
import { logApiError } from '@/lib/logger'
import { attentionItems } from '@/lib/admin/attention'

// =============================================
// GET /api/admin/attention — tot ce trebuie rezolvat (lib/admin/attention.ts),
// cele critice primele, apoi cele mai vechi.
// =============================================

export async function GET() {
  const t = await getT()
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || session.user.role !== 'admin') return NextResponse.json({ error: t('api.forbidden') }, { status: 403 })
  try {
    return NextResponse.json({ items: await attentionItems(createAdminClient()) })
  } catch (err) {
    logApiError('/api/admin/attention', 500, 'Lista nu s-a putut alcătui', { error: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  }
}
