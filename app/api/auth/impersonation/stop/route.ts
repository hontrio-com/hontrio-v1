import { NextResponse, type NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { adminTokenBack, authOptions } from '@/lib/auth/auth.config'
import { writeSession } from '@/lib/auth/impersonation'
import { createAdminClient } from '@/lib/supabase/admin'
import { getT } from '@/lib/i18n/server'

// =============================================
// POST /api/auth/impersonation/stop — „Înapoi în admin”: administratorul iese
// din contul clientului. Ieșirea se scrie în jurnal, iar sesiunea redevine a
// lui (dacă între timp nu mai e administrator, iese de tot). E sub /api/auth
// pentru că în contul clientului rolul sesiunii nu e „admin”.
// GET — aceeași ieșire pentru o pagină cerută după ce ora a trecut (proxy.ts
// trimite aici): sesiunea redevine a administratorului, apoi fișa clientului.
// =============================================

const readToken = (request: NextRequest) => getToken({ req: request, secret: process.env.NEXTAUTH_SECRET, cookieName: authOptions.cookies?.sessionToken?.name })
/** De ce se încheie: ora a trecut sau administratorul a ales să iasă. */
const endedBy = (until: number | undefined) => (Date.now() > (until ?? 0) ? 'expired' as const : 'admin' as const)

export async function POST(request: NextRequest) {
  const t = await getT()
  const token = await readToken(request)
  if (!token?.id || !token.impersonator) return NextResponse.json({ error: t('api.invalid_request') }, { status: 400 })

  const back = await adminTokenBack(createAdminClient(), token, endedBy(token.impersonation?.until))
  const response = NextResponse.json({ ok: true, redirect: back.id ? `/admin/users/${token.id}` : '/login' })
  if (!(await writeSession(response, back))) return NextResponse.json({ error: t('api.internal_error') }, { status: 500 })
  return response
}

export async function GET(request: NextRequest) {
  const token = await readToken(request)
  // Sesiunea nu mai e una de „Conectare” (alt tab a ieșit deja): pagina de pornire hotărăște unde ajunge omul
  if (!token?.id || !token.impersonator) return NextResponse.redirect(new URL('/dashboard', request.url))

  const back = await adminTokenBack(createAdminClient(), token, endedBy(token.impersonation?.until))
  const response = NextResponse.redirect(new URL(back.id ? `/admin/users/${token.id}` : '/login', request.url))
  if (!(await writeSession(response, back))) return NextResponse.redirect(new URL('/login', request.url))
  return response
}
