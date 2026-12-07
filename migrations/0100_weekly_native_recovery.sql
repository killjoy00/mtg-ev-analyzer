-- Preserve immutable, non-personal evidence of an explicitly retired native
-- attempt. Never rearm an uncertain receipt automatically. The owner must
-- first close the publisher, pause recaps, remove every abandoned Patreon
-- draft/schedule, and the server must complete the official absence check.
CREATE TABLE IF NOT EXISTS patreon_weekly_native_retired_attempts (
 snapshot_ticket_sha256 text PRIMARY KEY CHECK(snapshot_ticket_sha256 ~ '^[a-f0-9]{64}$'),
 week_end date NOT NULL CHECK(extract(isodow from week_end)=7),
 retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 receipt jsonb NOT NULL CHECK(jsonb_typeof(receipt)='object'),
 pending_name_count integer NOT NULL CHECK(pending_name_count>=0),
 cleanup_attested boolean NOT NULL CHECK(cleanup_attested)
);
REVOKE ALL ON patreon_weekly_native_retired_attempts FROM PUBLIC;

CREATE OR REPLACE FUNCTION pack1_patreon_weekly_native_rearm(p_week date,p_expected text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE old_run patreon_weekly_native_runs%ROWTYPE; rec record; pending_count integer:=0; active boolean;
BEGIN
 IF p_expected IS NULL OR p_expected !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 -- This function is owner-admin only. Lock the paused config against enabling.
 SELECT enabled INTO active FROM patreon_weekly_native_config WHERE singleton FOR UPDATE;
 IF active IS DISTINCT FROM false THEN RETURN false; END IF;
 -- Preserve the account -> receipt ordering used by admission and finish.
 FOR rec IN SELECT DISTINCT auth_user_id FROM patreon_weekly_native_pending_names
  WHERE week_end=p_week AND auth_user_id IS NOT NULL ORDER BY auth_user_id LOOP
  PERFORM pack1_identity_attachment_allowed(rec.auth_user_id);
 END LOOP;
 SELECT * INTO old_run FROM patreon_weekly_native_runs WHERE week_end=p_week FOR UPDATE;
 IF NOT FOUND OR old_run.state NOT IN ('claimed','handoff','queued','review') OR old_run.snapshot_ticket_sha256<>p_expected
  OR old_run.public_url IS NOT NULL OR old_run.published_at IS NOT NULL OR old_run.verified_at IS NOT NULL
  -- Tickets expire 20 minutes after preparation (before claim). Prevent an
  -- old admitted device from racing a freshly authorized replacement.
  OR old_run.claimed_at+interval '20 minutes'>clock_timestamp()
  OR NOT EXISTS(SELECT 1 FROM patreon_weekly_native_replacements WHERE week_end=p_week)
  THEN RETURN false; END IF;
 FOR rec IN SELECT auth_user_id,deletion_requested_at FROM patreon_weekly_native_pending_names
  WHERE week_end=p_week ORDER BY id FOR UPDATE LOOP
  -- Never discard pending deletion evidence. Escalate that separate case.
  IF rec.auth_user_id IS NULL OR rec.deletion_requested_at IS NOT NULL THEN RETURN false; END IF;
  pending_count:=pending_count+1;
 END LOOP;
 -- Only hashed manifests, timestamps, state and counts are archived. Names
 -- are released only after explicit owner confirmation of external cleanup
 -- and the API's complete exact-title/old-resource absence checks.
 INSERT INTO patreon_weekly_native_retired_attempts(snapshot_ticket_sha256,week_end,receipt,pending_name_count,cleanup_attested)
 VALUES(old_run.snapshot_ticket_sha256,p_week,to_jsonb(old_run),pending_count,true)
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 DELETE FROM patreon_weekly_native_runs WHERE week_end=p_week AND snapshot_ticket_sha256=p_expected;
 IF NOT FOUND THEN RAISE EXCEPTION 'NATIVE_REARM_RACE'; END IF;
 UPDATE patreon_weekly_native_replacements SET expires_at=clock_timestamp()+interval '7 days' WHERE week_end=p_week;
 -- Do not resume publication. The owner must enable the reviewed new client.
 RETURN true;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_weekly_native_rearm(date,text) FROM PUBLIC;
