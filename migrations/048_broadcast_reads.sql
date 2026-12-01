-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — rata de citire a anunțurilor (01.12.2026). Aplicată prin MCP.
-- Câte notificări are fiecare anunț și câte au fost citite, într-o singură
-- cerere (istoricul din /admin/broadcast).
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION admin_broadcast_reads(p_ids uuid[])
RETURNS TABLE (broadcast_id uuid, total bigint, read bigint)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT n.broadcast_id, count(*) AS total, count(*) FILTER (WHERE n.is_read) AS read
  FROM notifications n
  WHERE n.broadcast_id = ANY(p_ids)
  GROUP BY n.broadcast_id
$$;

REVOKE ALL ON FUNCTION admin_broadcast_reads(uuid[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_broadcast_reads(uuid[]) TO service_role;
