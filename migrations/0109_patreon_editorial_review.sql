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
 last_public_check_at timestamptz,
 public_confirmed_at timestamptz,
 published_at timestamptz,
 public_url text,
 notification_state text NOT NULL DEFAULT 'pending' CHECK(notification_state IN ('pending','sending','sent','attention')),
 notify_started_at timestamptz,
 last_attempt_at timestamptz,
 envelope_sha256 text CHECK(envelope_sha256 ~ '^[a-f0-9]{64}$'),
 provider_id text CHECK(length(provider_id) BETWEEN 1 AND 200),
 notified_at timestamptz,
 CHECK((notification_state='sent')=(notified_at IS NOT NULL AND provider_id IS NOT NULL)),
 CHECK(notification_state='pending' OR ready_at IS NOT NULL),
 CHECK((public_confirmed_at IS NULL AND published_at IS NULL AND public_url IS NULL) OR
       (public_confirmed_at IS NOT NULL AND published_at IS NOT NULL AND public_url IS NOT NULL AND public_url='https://www.patreon.com/posts/'||draft_id AND published_at>=created_at))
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

-- Reconcile only the exact registered resource ID after owner publication.
-- Original hashes remain unchanged. The existing terminal state prevents a
-- duplicate edition; owner-published explicitly does not attest exact copy.
-- Name/removal finalizers conservatively record every originally admitted name.
CREATE OR REPLACE FUNCTION pack1_patreon_editorial_record_publication(p_edition text,p_owner uuid,p_draft_id text,p_link text,p_at timestamptz)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE d patreon_editorial_drafts%ROWTYPE; r record; ok boolean;
BEGIN
 IF p_at IS NULL OR p_at>clock_timestamp() OR p_link IS NULL OR p_draft_id IS NULL
    OR p_draft_id !~ '^[0-9]{1,20}$' OR p_link<>'https://www.patreon.com/posts/'||p_draft_id THEN RETURN false; END IF;
 SELECT * INTO d FROM patreon_editorial_drafts WHERE edition_key=p_edition AND owner_auth_id=p_owner AND draft_id=p_draft_id FOR UPDATE;
 IF NOT FOUND OR p_at<d.created_at THEN RETURN false; END IF;
 IF d.public_confirmed_at IS NOT NULL THEN RETURN d.public_url=p_link AND d.published_at=p_at; END IF;
 IF d.kind='weekly' THEN
  SELECT state,last_status,admitted_at,public_url,published_at INTO r FROM patreon_weekly_native_runs
   WHERE week_end=d.receipt_key::date AND snapshot_ticket_sha256=d.ticket_sha256 AND body_sha256=d.body_sha256 AND manifest_sha256=d.manifest_sha256 AND title=d.title;
 ELSIF d.kind='pick-of-week' THEN
  SELECT state,last_status,admitted_at,public_url,published_at INTO r FROM patreon_native_pick_runs
   WHERE publication_day=d.receipt_key::date AND snapshot_ticket_sha256=d.ticket_sha256 AND body_sha256=d.body_sha256 AND manifest_sha256=d.manifest_sha256 AND title=d.title;
 ELSE
  SELECT state,last_status,admitted_at,public_url,published_at INTO r FROM patreon_season_runs
   WHERE post_key=d.receipt_key AND transport='native' AND kind=d.kind AND snapshot_ticket_sha256=d.ticket_sha256 AND native_body_sha256=d.body_sha256 AND native_manifest_sha256=d.manifest_sha256 AND title=d.title;
 END IF;
 IF NOT FOUND OR r.admitted_at IS NULL OR p_at<r.admitted_at OR r.state NOT IN ('handoff','queued','review','verified') THEN RETURN false; END IF;
 IF r.state='verified' THEN
  IF r.public_url IS DISTINCT FROM p_link OR r.published_at IS DISTINCT FROM p_at THEN RETURN false; END IF;
 ELSIF d.kind='weekly' THEN
  ok:=pack1_patreon_weekly_native_finish(d.receipt_key::date,p_link,p_at);
  IF ok IS DISTINCT FROM true THEN RETURN false; END IF;
  UPDATE patreon_weekly_native_runs SET last_status='owner-published' WHERE week_end=d.receipt_key::date;
 ELSIF d.kind='pick-of-week' THEN
  UPDATE patreon_native_pick_runs SET state='verified',last_status='owner-published',public_url=p_link,published_at=p_at,verified_at=clock_timestamp()
   WHERE publication_day=d.receipt_key::date AND state IN ('handoff','queued','review') AND snapshot_ticket_sha256=d.ticket_sha256 AND admitted_at<=p_at;
  IF NOT FOUND THEN RETURN false; END IF;
 ELSE
  ok:=pack1_patreon_season_finish(d.receipt_key,p_link,p_at);
  IF ok IS DISTINCT FROM true THEN RETURN false; END IF;
  UPDATE patreon_season_runs SET last_status='owner-published' WHERE post_key=d.receipt_key;
 END IF;
 UPDATE patreon_editorial_drafts SET public_confirmed_at=clock_timestamp(),public_url=p_link,published_at=p_at WHERE edition_key=p_edition;
 RETURN true;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_editorial_record_publication(text,uuid,text,text,timestamptz) FROM PUBLIC;
