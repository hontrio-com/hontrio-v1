// =============================================
// Rolurile echipei în panoul de administrare (users.admin_role):
// - proprietar: tot;
// - suport: conturile (fără bani, ștergere, roluri, suspendare sau pilot),
//   tichetele, anunțurile, e-mailurile, intrarea în conturi pentru suport;
// - financiar: conturile (doar citire), Financiar, Facturi și facturarea.
// Proxy-ul aplică harta pe adrese (pagini și API); rutele cu mai multe acțiuni
// (un cont, Statistici) verifică și acțiunea. Fără server (se testează direct).
// =============================================

export const ADMIN_ROLES = ['owner', 'support', 'finance'] as const
export type AdminRole = typeof ADMIN_ROLES[number]

const OWNER: AdminRole[] = ['owner']
const SUPPORT: AdminRole[] = ['owner', 'support']
const FINANCE: AdminRole[] = ['owner', 'finance']

// Adresele cu acces restrâns; restul panoului este al tuturor rolurilor
const RULES: [prefix: string, roles: AdminRole[]][] = [
  ['/admin/financial', FINANCE], ['/api/admin/financial', FINANCE],
  ['/admin/invoices', FINANCE], ['/api/admin/invoices', FINANCE], ['/api/admin/billing', FINANCE],
  ['/admin/tickets', SUPPORT], ['/api/admin/tickets', SUPPORT], ['/api/admin/saved-replies', SUPPORT],
  ['/admin/broadcast', SUPPORT], ['/api/admin/broadcast', SUPPORT], ['/api/admin/notify', SUPPORT],
  ['/admin/emails', SUPPORT], ['/api/admin/emails', SUPPORT],
  ['/admin/audit', OWNER], ['/api/admin/audit', OWNER],
  ['/admin/costs', OWNER], ['/api/admin/costs', OWNER],
  ['/admin/errors', OWNER], ['/api/admin/errors', OWNER],
  ['/admin/flags', OWNER], ['/api/admin/flags', OWNER],
  ['/api/admin/autopilot', OWNER],
  ['/api/admin/users/role', OWNER], ['/api/admin/users/delete', OWNER],
]

export function isAdminRole(value: unknown): value is AdminRole {
  return (ADMIN_ROLES as readonly unknown[]).includes(value)
}

/** Poate rolul să deschidă adresa (pagină sau API) din panou? */
export function canAccess(role: AdminRole | null | undefined, pathname: string): boolean {
  if (!role) return false
  const rule = RULES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))
  return !rule || rule[1].includes(role)
}

// Acțiunile pe un cont (/api/admin/accounts/{id}/actions)
const ACCOUNT_ACTIONS: Record<string, AdminRole[]> = {
  pause_autopilot: OWNER, resume_autopilot: OWNER, suspend: OWNER, unsuspend: OWNER, run_autopilot: OWNER,
  revoke_sessions: SUPPORT, resend_verification: SUPPORT, send_password_reset: SUPPORT, sync_store: SUPPORT,
}

export function canAccountAction(role: AdminRole | null | undefined, action: string): boolean {
  return !!role && (ACCOUNT_ACTIONS[action] ?? OWNER).includes(role)
}

/** Intrarea în contul unui client, pentru suport. */
export const canImpersonate = (role: AdminRole | null | undefined) => role === 'owner' || role === 'support'
/** Banii: venitul, taxele estimate și cifrele de reclame agregate. */
export const seesMoney = (role: AdminRole | null | undefined) => role === 'owner' || role === 'finance'
/** Rolurile și ștergerea conturilor. */
export const isOwner = (role: AdminRole | null | undefined) => role === 'owner'
