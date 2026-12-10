-- Owner-reviewed Patreon draft delivery. Original edition and name-admission
-- receipts remain authoritative; no second writer, automated Publish, or
-- historical backfill is authorized by applying this migration.
CREATE TABLE IF NOT EXISTS patreon_editorial_review_config (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled_from date
);
INSERT INTO patreon_editorial_review_config(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS patreon_editorial_drafts (
 edition_key text PRIMARY KEY CHECK(length(edition_key) BETWEEN 1 AND 180),
 kind text NOT NULL CHECK(kind IN ('weekly','pick-of-week','season-results','midseason-guide')),
 receipt_key text NOT NULL CHECK(length(receipt_key) BETWEEN 1 AND 160),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180),
 owner_auth_id uuid REFERENCES neon_auth."user"(id) ON DELETE SET NULL,
 draft_id text NOT NULL UNIQUE CHECK(draft_id ~ '^[0-9]{1,20}$'),
 ticket_sha256 text NOT NULL CHECK(ticket_sha256 ~ '^[a-f0-9]{64}$'),
 body_sha256 text NOT NULL CHECK(body_sha256 ~ '^[a-f0-9]{64}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ready_at timestamptz,
 notification_state text NOT NULL DEFAULT 'pending' CHECK(notification_state IN ('pending','sending','sent','attention')),
 notify_started_at timestamptz,
 last_attempt_at timestamptz,
 envelope_sha256 text CHECK(envelope_sha256 ~ '^[a-f0-9]{64}$'),
 provider_id text CHECK(length(provider_id) BETWEEN 1 AND 200),
 notified_at timestamptz,
 CHECK((notification_state='sent')=(notified_at IS NOT NULL AND provider_id IS NOT NULL)),
 CHECK(notification_state='pending' OR ready_at IS NOT NULL)
);
REVOKE ALL ON patreon_editorial_review_config,patreon_editorial_drafts FROM PUBLIC;

-- Keep the admitted original receipt and pending names. An already-created
-- draft stays reserved even if the editor or mail connection fails.
CREATE OR REPLACE FUNCTION pack1_patreon_editorial_review_fence()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $body$
BEGIN
 IF NEW.last_status='publish-confirmed' AND OLD.last_status IS DISTINCT FROM NEW.last_status
  AND EXISTS(SELECT 1 FROM patreon_editorial_review_config WHERE singleton AND enabled_from<=(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date)
 THEN RAISE EXCEPTION 'PATREON_DRAFT_ONLY'; END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_editorial_review_fence() FROM PUBLIC;
DROP TRIGGER IF EXISTS pack1_patreon_editorial_review_fence ON patreon_weekly_native_runs;
CREATE TRIGGER pack1_patreon_editorial_review_fence BEFORE UPDATE ON patreon_weekly_native_runs FOR EACH ROW EXECUTE FUNCTION pack1_patreon_editorial_review_fence();
DROP TRIGGER IF EXISTS pack1_patreon_editorial_review_fence ON patreon_season_runs;
CREATE TRIGGER pack1_patreon_editorial_review_fence BEFORE UPDATE ON patreon_season_runs FOR EACH ROW EXECUTE FUNCTION pack1_patreon_editorial_review_fence();
DROP TRIGGER IF EXISTS pack1_patreon_editorial_review_fence ON patreon_native_pick_runs;
CREATE TRIGGER pack1_patreon_editorial_review_fence BEFORE UPDATE ON patreon_native_pick_runs FOR EACH ROW EXECUTE FUNCTION pack1_patreon_editorial_review_fence();
