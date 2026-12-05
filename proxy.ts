import { getToken } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, SOURCE_LOCALE, detectLocale, isLocale } from '@/lib/i18n/config'
import { MESSAGES } from '@/lib/i18n/dictionaries'
import { createT, type TFunction } from '@/lib/i18n/translate'
import { blockedWhileImpersonating, impersonationBlockedMessage } from '@/lib/auth/impersonation-rules'
import { TERMS_VERSION } from '@/lib/auth/validation'
import { ADMIN_MFA_COOKIE, mfaCookieValid, mfaRequiredMessage } from '@/lib/auth/admin-mfa'
import { canAccess, isAdminRole } from '@/lib/admin/permissions'

// ─── Hostname detection ──────────────────────────────────────────────────────
// hontrio.com (no subdomain) → landing/marketing pages
// app.hontrio.com → platform (dashboard, auth, API)
// localhost → both (for development)
//
// Antetele de securitate (CSP, HSTS, X-Frame-Options...) vin din next.config.ts,
// pentru toate rutele.

const APP_SUBDOMAIN = 'app'
const MAIN_DOMAIN = 'hontrio.com'

function getHostType(request: NextRequest): 'landing' | 'app' {
  const host = request.headers.get('host') || ''
  if (host.includes('localhost') || host.includes('127.0.0.1')) return 'app'
  if (host.includes('.vercel.app')) return 'app'
  if (host.startsWith(`${APP_SUBDOMAIN}.`)) return 'app'
  return 'landing'
}

/** Mesajul de refuz, în limba cererii (alegerea din cookie, altfel țara și browserul). */
function forbidden(request: NextRequest, message: (t: TFunction) => string = t => t('api.forbidden'), status = 403) {
  const chosen = request.cookies.get(LOCALE_COOKIE)?.value
  const locale = isLocale(chosen) ? chosen : detectLocale(request.headers.get('x-vercel-ip-country'), request.headers.get('accept-language'))
  const t = createT(locale, MESSAGES[locale], locale === SOURCE_LOCALE ? undefined : MESSAGES[SOURCE_LOCALE])
  return NextResponse.json({ error: message(t) }, { status })
}

// Paginile de cont: deschise fără sesiune
const AUTH_PAGES = ['/login', '/register', '/forgot-password', '/reset-password', '/verify-email']

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const hostType = getHostType(request)

  // ?lang=ro|en: limba aleasă printr-un link (pentru verificări sau pentru un link trimis cuiva
  // din altă țară). Pe pagină nu există selector; alegerea se ține minte în cookie, ca cea din
  // Setări, iar adresa rămâne curată.
  const lang = request.nextUrl.searchParams.get('lang')
  if (lang !== null && request.method === 'GET' && !pathname.startsWith('/api/')) {
    const clean = request.nextUrl.clone()
    clean.searchParams.delete('lang')
    const redirect = NextResponse.redirect(clean)
    if (isLocale(lang)) redirect.cookies.set(LOCALE_COOKIE, lang, { path: '/', maxAge: LOCALE_COOKIE_MAX_AGE, sameSite: 'lax' })
    return redirect
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // LANDING DOMAIN (hontrio.com) — only serve public pages
  // ═══════════════════════════════════════════════════════════════════════════
  if (hostType === 'landing') {
    if (
      pathname === '/' ||
      pathname.startsWith('/_next') ||
      pathname.startsWith('/favicon') ||
      /\.(svg|png|jpg|jpeg|gif|ico|css|js|woff|woff2|mp4|webm|ogg|mp3|wav)$/.test(pathname)
    ) {
      return NextResponse.next()
    }
    // Any platform route on bare domain → redirect to app.hontrio.com
    const appUrl = new URL(pathname, `https://${APP_SUBDOMAIN}.${MAIN_DOMAIN}`)
    appUrl.search = request.nextUrl.search
    return NextResponse.redirect(appUrl)
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // APP DOMAIN (app.hontrio.com) — full platform with auth
  // ═══════════════════════════════════════════════════════════════════════════
  const token = await getToken({ req: request })
  // O sesiune retrasă (parolă schimbată, cont șters) rămâne în cookie fără `id`
  const authed = typeof token?.id === 'string' && token.id.length > 0
  const response = NextResponse.next()

  // Administratorul în contul unui client: ce rămâne doar al clientului (lib/auth/impersonation-rules.ts)
  if (authed && token?.impersonator && blockedWhileImpersonating(pathname, request.method)) {
    return forbidden(request, impersonationBlockedMessage)
  }

  // Ora administratorului în contul clientului a trecut. Rutele ar citi de aici înainte sesiunea lui de
  // administrator (lib/auth/auth.config.ts), deci un clic în pagina clientului rămasă deschisă ar lucra pe
  // magazinul administratorului. Nicio astfel de cerere nu mai trece: API-urile primesc un refuz limpede, iar
  // paginile trec prin ieșirea din cont, care îi dă înapoi sesiunea de administrator
  if (authed && token?.impersonator && Date.now() > (Number(token.impersonation?.until) || 0) && !pathname.startsWith('/api/auth')) {
    if (pathname.startsWith('/api/')) {
      const denied = forbidden(request, t => t('api.impersonation_expired'), 401)
      denied.headers.set('x-impersonation', 'expired')
      return denied
    }
    if (request.method === 'GET') return NextResponse.redirect(new URL('/api/auth/impersonation/stop', request.url))
  }

  // ===== CORS for API routes =====
  if (pathname.startsWith('/api/')) {
    const origin = request.headers.get('origin') || ''
    const allowedOrigins = [
      process.env.NEXTAUTH_URL || 'http://localhost:3000',
      process.env.NEXT_PUBLIC_APP_URL || '',
      `https://${MAIN_DOMAIN}`,
      `https://${APP_SUBDOMAIN}.${MAIN_DOMAIN}`,
    ].filter(Boolean)

    if (allowedOrigins.includes(origin)) {
      response.headers.set('Access-Control-Allow-Origin', origin)
      response.headers.set('Vary', 'Origin')
    }
    response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization')
    response.headers.set('Access-Control-Allow-Credentials', 'true')

    if (request.method === 'OPTIONS') {
      return new NextResponse(null, { status: 204, headers: response.headers })
    }

    // Rutele publice: autentificarea, cronurile (secretul lor) și întoarcerea din Shopify
    // (callback-ul verifică singur sesiunea; webhook-urile, semnătura)
    if (
      pathname.startsWith('/api/auth') ||
      pathname.startsWith('/api/cron/') ||
      pathname.startsWith('/api/shopify/callback') ||
      pathname.startsWith('/api/shopify/webhooks')
    ) {
      return response
    }
  }

  // ===== Static media files — always public (public/ folder) =====
  if (/\.(mp4|webm|ogg|mp3|wav|svg|png|jpg|jpeg|gif|ico|pdf)$/.test(pathname)) {
    return response
  }

  // ===== Public routes =====
  if (AUTH_PAGES.some(p => pathname.startsWith(p)) || pathname.startsWith('/api/auth')) {
    if (authed && (pathname === '/login' || pathname === '/register')) {
      return NextResponse.redirect(new URL('/dashboard', request.url))
    }
    return response
  }

  // ===== Protected routes =====
  if (!authed) {
    const loginUrl = new URL('/login', request.url)
    loginUrl.searchParams.set('callbackUrl', pathname)
    return NextResponse.redirect(loginUrl)
  }

  // ===== Acordul pentru Termeni =====
  // Un cont fără acord înregistrat (făcut cu Google sau de dinainte de acord) îl dă întâi, pe
  // /accept-terms; până atunci nu are acces la nicio pagină și niciun API al platformei.
  // Sesiunile mai vechi nu au câmpul și îl primesc la prima reîmprospătare (cel mult un minut).
  const needsTerms = token?.termsAccepted === false
  // O versiune nouă a Termenilor, încă neacceptată: pagina o arată la cerere (din anunțul din aplicație), fără să oprească nimic
  const outdatedTerms = typeof token?.termsVersion === 'string' && token.termsVersion < TERMS_VERSION
  if (pathname === '/accept-terms') {
    return needsTerms || outdatedTerms ? response : NextResponse.redirect(new URL('/dashboard', request.url))
  }
  if (needsTerms) {
    if (pathname.startsWith('/api/')) return forbidden(request)
    return NextResponse.redirect(new URL('/accept-terms', request.url))
  }

  // ===== Onboarding route protection =====
  if (pathname === '/onboarding') {
    if (token?.onboardingCompleted === true) {
      return NextResponse.redirect(new URL('/dashboard', request.url))
    }
  }

  // ===== Admin routes =====
  if (pathname.startsWith('/admin') || pathname.startsWith('/api/admin')) {
    if (token?.role !== 'admin') {
      if (pathname.startsWith('/api/')) return forbidden(request)
      return NextResponse.redirect(new URL('/dashboard', request.url))
    }
    // Verificarea în doi pași: fără codul din aplicație (cel mult de acum 12 ore), panoul nu se deschide.
    // Pagina și ruta verificării sunt singurele care trec (lib/auth/admin-mfa.ts)
    const mfaRoute = pathname === '/admin/mfa' || pathname === '/api/admin/mfa'
    if (!mfaRoute && !mfaCookieValid(request.cookies.get(ADMIN_MFA_COOKIE)?.value, String(token.id), Number(token.sv) || 0)) {
      if (pathname.startsWith('/api/')) {
        const denied = forbidden(request, mfaRequiredMessage)
        denied.headers.set('x-admin-mfa', 'required')
        return denied
      }
      const verify = new URL('/admin/mfa', request.url)
      verify.searchParams.set('next', `${pathname}${request.nextUrl.search}`)
      return NextResponse.redirect(verify)
    }
    // Rolul în echipă (lib/admin/permissions.ts); sesiunile de dinainte de roluri sunt ale proprietarului
    const adminRole = isAdminRole(token.adminRole) ? token.adminRole : 'owner'
    if (!mfaRoute && !canAccess(adminRole, pathname)) {
      if (pathname.startsWith('/api/')) return forbidden(request)
      return NextResponse.redirect(new URL('/admin/stats', request.url))
    }
  }

  // Root on app subdomain → go to dashboard
  if (pathname === '/') {
    return NextResponse.redirect(new URL('/dashboard', request.url))
  }

  return response
}

export const config = {
  matcher: [
    '/',
    '/onboarding',
    '/accept-terms',
    '/dashboard/:path*',
    '/campaigns/:path*',
    '/products/:path*',
    '/recommendations/:path*',
    '/reports/:path*',
    '/settings/:path*',
    '/support/:path*',
    '/admin/:path*',
    '/api/user/:path*',
    '/api/stores/:path*',
    '/api/integrations/:path*',
    '/api/catalog/:path*',
    '/api/overview/:path*',
    '/api/recommendations/:path*',
    '/api/campaigns/:path*',
    '/api/tickets/:path*',
    '/api/notifications/:path*',
    '/api/onboarding/:path*',
    '/api/admin/:path*',
    '/api/search/:path*',
    '/api/shopify/:path*',
    // Rutele acestea își verifică singure sesiunea; sunt aici ca regulile administratorului din contul unui
    // client (ce nu poate face, ora care a trecut) să li se aplice și lor
    '/api/merchant/:path*',
    '/api/reports/:path*',
    '/api/billing/:path*',
    '/api/auth/accept-terms',
    '/login',
    '/register',
    '/forgot-password',
    '/reset-password',
    '/verify-email',
  ],
}
