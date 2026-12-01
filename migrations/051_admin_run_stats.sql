-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — rulările, pe fel și pornire (01.12.2026). Aplicată prin MCP.
-- Câte sincronizări și treceri ale pilotului, câte eșuate și cât au durat
-- (pagina Costuri și consum), socotite în bază din job_runs.
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION admin_run_stats(p_since timestamptz)
RETURNS TABLE (kind text, trigger text, runs bigint, failed bigint, avg_ms numeric, total_ms numeric)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT r.kind, r.trigger, count(*)::bigint, count(*) FILTER (WHERE r.ok = false)::bigint,
         round(avg(extract(epoch FROM (r.finished_at - r.started_at)) * 1000)),
         round(sum(extract(epoch FROM (r.finished_at - r.started_at)) * 1000))
  FROM job_runs r
  WHERE r.started_at >= p_since AND r.finished_at IS NOT NULL
  GROUP BY r.kind, r.trigger
$$;
REVOKE ALL ON FUNCTION admin_run_stats(timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION admin_run_stats(timestamptz) TO service_role;
