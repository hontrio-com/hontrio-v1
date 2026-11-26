import {
  BarChart3, LayoutDashboard, LifeBuoy, Lightbulb, Megaphone, Package, Settings, Shield,
  type LucideIcon,
} from 'lucide-react'

// =============================================
// Harta platformei: ce pagini are, în ce grupe, și cuvintele după care le
// găsește căutarea (⌘K). Meniul, căutarea și calea din antet o citesc de aici.
// =============================================

export type NavItem = { label: string; href: string; icon: LucideIcon; keywords?: string[] }
export type NavGroup = { label: string | null; items: NavItem[]; admin?: boolean }

export const NAV: NavGroup[] = [
  {
    label: 'sidebar.section_ads',
    items: [
      { label: 'sidebar.dashboard', href: '/dashboard', icon: LayoutDashboard, keywords: ['dashboard', 'acasa', 'home', 'prezentare'] },
      { label: 'sidebar.campaigns', href: '/campaigns', icon: Megaphone, keywords: ['campanii', 'campaigns', 'reclame', 'ads', 'google', 'pmax', 'shopping'] },
      { label: 'sidebar.reports', href: '/reports', icon: BarChart3, keywords: ['rapoarte', 'reports', 'statistici', 'roas', 'vanzari'] },
    ],
  },
  {
    label: 'sidebar.section_store',
    items: [
      { label: 'sidebar.products', href: '/products', icon: Package, keywords: ['produse', 'products', 'catalog', 'stoc'] },
      { label: 'sidebar.recommendations', href: '/recommendations', icon: Lightbulb, keywords: ['recomandari', 'recommendations', 'sugestii'] },
    ],
  },
  {
    label: 'sidebar.section_account',
    items: [
      { label: 'sidebar.settings', href: '/settings', icon: Settings, keywords: ['setari', 'settings', 'profil', 'integrari', 'google ads', 'merchant'] },
      { label: 'sidebar.support', href: '/support', icon: LifeBuoy, keywords: ['suport', 'support', 'ajutor', 'tichet'] },
    ],
  },
  {
    label: 'sidebar.admin',
    admin: true,
    items: [
      { label: 'dashboard.admin_panel', href: '/admin/stats', icon: Shield },
    ],
  },
]

/**
 * Bara de jos, pe telefon: paginile folosite cel mai des, cu iconițele din meniu. Prezentarea generală are acolo o
 * etichetă scurtă; Recomandările, Suportul și restul rămân în meniul din stânga sus.
 */
const BOTTOM_HREFS: Record<string, string | null> = {
  '/dashboard': 'sidebar.tab_home', '/campaigns': null, '/reports': null, '/products': null, '/settings': null,
}
export const BOTTOM_TABS: NavItem[] = NAV.flatMap(g => g.items)
  .filter(i => i.href in BOTTOM_HREFS)
  .map(i => ({ ...i, label: BOTTOM_HREFS[i.href] ?? i.label }))

/** Pagina din meniu în care e omul acum (cea mai lungă potrivire de adresă). */
export function activeItem(pathname: string, admin: boolean): NavItem | null {
  const all = NAV.filter(g => !g.admin || admin).flatMap(g => g.items)
  const hits = all.filter(i => pathname === i.href || (i.href !== '/dashboard' && pathname.startsWith(i.href)) || (i.href === '/admin/stats' && pathname === '/admin'))
  return hits.sort((a, b) => b.href.length - a.href.length)[0] ?? null
}
