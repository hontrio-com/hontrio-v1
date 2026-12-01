-- ═══════════════════════════════════════════════════════════════════════
-- Hontrio — panoul de administrare, prioritatea 2 (01.12.2026). Aplicată prin MCP.
--
-- - admin_account_notes + users.admin_tags: notele interne și etichetele
--   unui cont (doar echipa le vede).
-- - admin_ticket_notes: notele interne pe un tichet (clientul nu le vede;
--   stau separat de ticket_replies, ca să nu ajungă niciodată la el).
-- - admin_saved_replies: răspunsurile salvate pentru tichete.
-- - admin_broadcasts + notifications.broadcast_id: anunțurile, cu publicul
--   ales, română și engleză, e-mail, programare, istoric și rata de citire.
-- - email_log: fiecare e-mail trimis de platformă, cu starea lui la Resend.
-- - job_runs: rulările sincronizării și ale pilotului (istoricul și erorile).
-- Toate se citesc doar de pe server (cheia de serviciu).
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS admin_account_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id uuid,
  author_email text,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_account_notes_user_idx ON admin_account_notes (user_id, created_at DESC);
ALTER TABLE admin_account_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_account_notes FROM anon, authenticated;

ALTER TABLE users ADD COLUMN IF NOT EXISTS admin_tags text[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS admin_ticket_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id uuid,
  author_email text,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_ticket_notes_ticket_idx ON admin_ticket_notes (ticket_id, created_at);
ALTER TABLE admin_ticket_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_ticket_notes FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS admin_saved_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE admin_saved_replies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_saved_replies FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS admin_broadcasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid,
  created_by_email text,
  kind text NOT NULL DEFAULT 'info',
  title_ro text NOT NULL,
  message_ro text NOT NULL,
  title_en text,
  message_en text,
  audience jsonb NOT NULL DEFAULT '{}'::jsonb,
  send_email boolean NOT NULL DEFAULT false,
  -- scheduled | sending | sent | cancelled | withdrawn | failed
  status text NOT NULL DEFAULT 'scheduled',
  scheduled_at timestamptz,
  sent_at timestamptz,
  recipients integer NOT NULL DEFAULT 0,
  emails_sent integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_broadcasts_created_idx ON admin_broadcasts (created_at DESC);
CREATE INDEX IF NOT EXISTS admin_broadcasts_due_idx ON admin_broadcasts (scheduled_at) WHERE status = 'scheduled';
ALTER TABLE admin_broadcasts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON admin_broadcasts FROM anon, authenticated;

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS broadcast_id uuid REFERENCES admin_broadcasts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS notifications_broadcast_idx ON notifications (broadcast_id) WHERE broadcast_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS email_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid,
  to_email text NOT NULL,
  kind text NOT NULL,
  subject text NOT NULL,
  provider_id text,
  -- sent | failed | local | delivered | delivery_delayed | bounced | complained | opened | clicked
  status text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz
);
CREATE INDEX IF NOT EXISTS email_log_created_idx ON email_log (created_at DESC);
CREATE INDEX IF NOT EXISTS email_log_user_idx ON email_log (user_id, created_at DESC);
ALTER TABLE email_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON email_log FROM anon, authenticated;

CREATE TABLE IF NOT EXISTS job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- commerce_sync | autopilot
  kind text NOT NULL,
  store_id uuid,
  user_id uuid,
  -- cron | admin | user
  trigger text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  ok boolean,
  note text,
  error text
);
CREATE INDEX IF NOT EXISTS job_runs_store_idx ON job_runs (store_id, started_at DESC);
CREATE INDEX IF NOT EXISTS job_runs_started_idx ON job_runs (started_at DESC);
ALTER TABLE job_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON job_runs FROM anon, authenticated;
