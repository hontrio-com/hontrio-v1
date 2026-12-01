import {
  Activity, BarChart3, BellRing, Bug, Gauge, Mail, MessageSquare, Receipt, ScrollText, Send, ToggleRight, TrendingUp, Users, Wifi,
} from 'lucide-react'
import type { NavItem } from '@/components/app/shell/nav'

// =============================================
// Harta panoului de administrare: paginile lui, pe grupe.
// =============================================

export const ADMIN_NAV: { label: string; items: NavItem[] }[] = [
  {
    label: 'admin.group_business',
    items: [
      { label: 'admin.nav_attention', href: '/admin/attention', icon: BellRing },
      { label: 'admin.nav_stats', href: '/admin/stats', icon: BarChart3 },
      { label: 'admin.nav_financial', href: '/admin/financial', icon: TrendingUp },
      { label: 'admin.nav_invoices', href: '/admin/invoices', icon: Receipt },
    ],
  },
  {
    label: 'admin.group_customers',
    items: [
      { label: 'admin.nav_users', href: '/admin/users', icon: Users },
      { label: 'admin.nav_tickets', href: '/admin/tickets', icon: MessageSquare },
      { label: 'admin.nav_broadcast', href: '/admin/broadcast', icon: Send },
    ],
  },
  {
    label: 'admin.group_system',
    items: [
      { label: 'admin.nav_activity', href: '/admin/activity', icon: Activity },
      { label: 'admin.nav_audit', href: '/admin/audit', icon: ScrollText },
      { label: 'admin.nav_emails', href: '/admin/emails', icon: Mail },
      { label: 'admin.nav_health', href: '/admin/health', icon: Wifi },
      { label: 'admin.nav_errors', href: '/admin/errors', icon: Bug },
      { label: 'admin.nav_costs', href: '/admin/costs', icon: Gauge },
      { label: 'admin.nav_flags', href: '/admin/flags', icon: ToggleRight },
    ],
  },
]

/** Pagina din meniu în care e omul acum (cea mai lungă potrivire de adresă). */
export function activeAdminItem(pathname: string): NavItem | null {
  const hits = ADMIN_NAV.flatMap(g => g.items).filter(i => pathname === i.href || pathname.startsWith(`${i.href}/`))
  return hits.sort((a, b) => b.href.length - a.href.length)[0] ?? null
}
