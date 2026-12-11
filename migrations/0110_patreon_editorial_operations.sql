-- Additive, dormant editorial controls. Existing receipts are never reset.
CREATE TABLE IF NOT EXISTS patreon_editorial_schedule (
 kind text PRIMARY KEY CHECK(kind IN ('weekly','pick-of-week','season-results','midseason-guide')),
 paused boolean NOT NULL DEFAULT false,
 resume_after date,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO patreon_editorial_schedule(kind) VALUES ('weekly'),('pick-of-week'),('season-results'),('midseason-guide') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS patreon_editorial_skips (
 kind text NOT NULL REFERENCES patreon_editorial_schedule(kind),
 receipt_key text NOT NULL CHECK(length(receipt_key) BETWEEN 1 AND 160),
 due_on date,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(kind,receipt_key)
);
ALTER TABLE patreon_editorial_drafts ADD COLUMN IF NOT EXISTS recovery_requested_at timestamptz;
CREATE TABLE IF NOT EXISTS patreon_editorial_guide_notices (
 season_id text NOT NULL,
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
 owner_auth_id uuid REFERENCES neon_auth."user"(id) ON DELETE SET NULL,
 notification_state text NOT NULL DEFAULT 'pending' CHECK(notification_state IN ('pending','sending','sent','attention')),
 envelope_sha256 text CHECK(envelope_sha256 ~ '^[a-f0-9]{64}$'),
 notify_started_at timestamptz,
 last_attempt_at timestamptz,
 notified_at timestamptz,
 provider_id text CHECK(length(provider_id) BETWEEN 1 AND 200),
 PRIMARY KEY(season_id,evidence_sha256),
 CHECK((notification_state='sent')=(notified_at IS NOT NULL AND provider_id IS NOT NULL))
);
REVOKE ALL ON patreon_editorial_schedule,patreon_editorial_skips,patreon_editorial_guide_notices FROM PUBLIC;

-- Serialize schedule mutations against new reservations. An existing claim
-- may finish its exact draft; pause/skip cannot erase or rearm it.
CREATE OR REPLACE FUNCTION pack1_patreon_editorial_allowed(p_kind text,p_key text,p_due date)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE cfg patreon_editorial_schedule%ROWTYPE;
BEGIN
 SELECT * INTO cfg FROM patreon_editorial_schedule WHERE kind=p_kind FOR SHARE;
 IF NOT FOUND OR p_key IS NULL OR p_due IS NULL THEN RETURN false; END IF;
 RETURN NOT cfg.paused AND (cfg.resume_after IS NULL OR p_due>cfg.resume_after)
  AND NOT EXISTS(SELECT 1 FROM patreon_editorial_skips WHERE kind=p_kind AND receipt_key=p_key);
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_editorial_allowed(text,text,date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pack1_patreon_editorial_skip(p_kind text,p_key text,p_due date)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $body$
BEGIN
 PERFORM 1 FROM patreon_editorial_schedule WHERE kind=p_kind FOR UPDATE;
 IF NOT FOUND OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 160 THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM patreon_editorial_skips WHERE kind=p_kind AND receipt_key=p_key) THEN RETURN true; END IF;
 IF EXISTS(SELECT 1 FROM patreon_editorial_drafts WHERE kind=p_kind AND receipt_key=p_key)
  OR (p_kind='weekly' AND EXISTS(SELECT 1 FROM patreon_weekly_native_runs WHERE week_end::text=p_key))
  OR (p_kind='pick-of-week' AND EXISTS(SELECT 1 FROM patreon_native_pick_runs WHERE publication_day::text=p_key))
  OR (p_kind IN ('season-results','midseason-guide') AND EXISTS(SELECT 1 FROM patreon_season_runs WHERE kind=p_kind AND post_key=p_key))
 THEN RETURN false; END IF;
 INSERT INTO patreon_editorial_skips(kind,receipt_key,due_on) VALUES(p_kind,p_key,p_due);
 RETURN true;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_editorial_skip(text,text,date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pack1_patreon_editorial_schedule_fence()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE k text; edition text; due_day date;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM patreon_editorial_review_config WHERE singleton
   AND enabled_from<=(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date) THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='patreon_weekly_native_runs' THEN
  k:='weekly'; edition:=NEW.week_end::text; due_day:=NEW.week_end+1;
 ELSIF TG_TABLE_NAME='patreon_native_pick_runs' THEN
  k:='pick-of-week'; edition:=NEW.publication_day::text; due_day:=NEW.publication_day;
 ELSIF TG_TABLE_NAME='patreon_season_runs' THEN
  IF NEW.transport<>'native' THEN RETURN NEW; END IF;
  k:=NEW.kind; edition:=NEW.post_key; due_day:=NEW.milestone;
 ELSE RETURN NEW;
 END IF;
 IF NOT pack1_patreon_editorial_allowed(k,edition,due_day) THEN RAISE EXCEPTION 'PATREON_EDITION_PAUSED_OR_SKIPPED'; END IF;
 RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_editorial_schedule_fence() FROM PUBLIC;
DROP TRIGGER IF EXISTS pack1_patreon_editorial_schedule_fence ON patreon_weekly_native_runs;
CREATE TRIGGER pack1_patreon_editorial_schedule_fence BEFORE INSERT ON patreon_weekly_native_runs FOR EACH ROW EXECUTE FUNCTION pack1_patreon_editorial_schedule_fence();
DROP TRIGGER IF EXISTS pack1_patreon_editorial_schedule_fence ON patreon_native_pick_runs;
CREATE TRIGGER pack1_patreon_editorial_schedule_fence BEFORE INSERT ON patreon_native_pick_runs FOR EACH ROW EXECUTE FUNCTION pack1_patreon_editorial_schedule_fence();
DROP TRIGGER IF EXISTS pack1_patreon_editorial_schedule_fence ON patreon_season_runs;
CREATE TRIGGER pack1_patreon_editorial_schedule_fence BEFORE INSERT ON patreon_season_runs FOR EACH ROW EXECUTE FUNCTION pack1_patreon_editorial_schedule_fence();
