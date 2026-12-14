-- Owner-confirmed recovery of one same-day Weekly that failed before any
-- draft identity or article content was transferred. Never rearm a registered,
-- ambiguous later-stage, legacy replacement, skipped, or historical edition.
-- Retain the full non-personal failed receipt in the existing retirement ledger.
CREATE OR REPLACE FUNCTION pack1_patreon_weekly_retry_window(p_week date,p_now timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $body$
 SELECT coalesce(p_week>='2026-12-06'::date
  AND extract(isodow from p_now AT TIME ZONE 'America/Chicago')=1
  AND extract(hour from p_now AT TIME ZONE 'America/Chicago')>=12
  AND p_week=(p_now AT TIME ZONE 'America/Chicago')::date-1
  AND p_week=(p_now AT TIME ZONE 'America/Los_Angeles')::date-1,false)
$body$;
REVOKE ALL ON FUNCTION pack1_patreon_weekly_retry_window(date,timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION pack1_patreon_weekly_retry_unregistered(p_week date,p_expected text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE old_run patreon_weekly_native_runs%ROWTYPE; rec record; pending_count integer:=0; active boolean; enabled boolean;
BEGIN
 IF p_expected IS NULL OR p_expected !~ '^[a-f0-9]{64}$'
  OR NOT pack1_patreon_weekly_retry_window(p_week,clock_timestamp()) THEN RETURN false; END IF;
 SELECT enabled_from<=(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date INTO active
  FROM patreon_editorial_review_config WHERE singleton FOR SHARE;
 SELECT c.enabled INTO enabled FROM patreon_weekly_native_config c WHERE singleton FOR SHARE;
 IF active IS DISTINCT FROM true OR enabled IS DISTINCT FROM true THEN RETURN false; END IF;
 -- Serialize against new claim/skip and schedule transitions.
 PERFORM 1 FROM patreon_editorial_schedule WHERE kind='weekly' FOR UPDATE;
 IF NOT FOUND OR NOT pack1_patreon_editorial_allowed('weekly',p_week::text,p_week+1) THEN RETURN false; END IF;
 -- Follow the existing account -> receipt -> pending-name lock order.
 FOR rec IN SELECT DISTINCT auth_user_id FROM patreon_weekly_native_pending_names
  WHERE week_end=p_week AND auth_user_id IS NOT NULL ORDER BY auth_user_id LOOP
  IF NOT pack1_identity_attachment_allowed(rec.auth_user_id) THEN RETURN false; END IF;
 END LOOP;
 SELECT * INTO old_run FROM patreon_weekly_native_runs WHERE week_end=p_week FOR UPDATE;
 IF NOT FOUND OR old_run.state<>'review' OR old_run.last_status<>'review-before-confirm-create'
  OR old_run.snapshot_ticket_sha256<>p_expected OR old_run.admitted_at IS NULL
  OR old_run.public_url IS NOT NULL OR old_run.published_at IS NOT NULL OR old_run.verified_at IS NOT NULL
  OR old_run.claimed_at+interval '20 minutes'>clock_timestamp()
  OR EXISTS(SELECT 1 FROM patreon_editorial_drafts WHERE kind='weekly' AND receipt_key=p_week::text)
  OR EXISTS(SELECT 1 FROM patreon_weekly_native_replacements WHERE week_end=p_week)
  OR EXISTS(SELECT 1 FROM patreon_weekly_runs WHERE week_end=p_week)
  OR EXISTS(SELECT 1 FROM patreon_weekly_native_retired_attempts WHERE week_end=p_week)
  OR NOT pack1_patreon_weekly_retry_window(p_week,clock_timestamp()) THEN RETURN false; END IF;
 -- Old tickets have expired and the owner confirmed no external draft or post.
 -- Never discard pending deletion/name-change evidence; require fresh admission
 -- on the next ordinary scheduled claim.
 FOR rec IN SELECT auth_user_id,deletion_requested_at,name_to_remove FROM patreon_weekly_native_pending_names
  WHERE week_end=p_week ORDER BY id FOR UPDATE LOOP
  IF rec.auth_user_id IS NULL OR rec.deletion_requested_at IS NOT NULL
    OR pack1_results_publishable_name(rec.auth_user_id) IS DISTINCT FROM rec.name_to_remove THEN RETURN false; END IF;
  pending_count:=pending_count+1;
 END LOOP;
 INSERT INTO patreon_weekly_native_retired_attempts(snapshot_ticket_sha256,week_end,receipt,pending_name_count,cleanup_attested)
 VALUES(old_run.snapshot_ticket_sha256,p_week,to_jsonb(old_run),pending_count,true)
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 DELETE FROM patreon_weekly_native_runs WHERE week_end=p_week AND snapshot_ticket_sha256=p_expected;
 IF NOT FOUND THEN RAISE EXCEPTION 'WEEKLY_RETRY_RACE'; END IF;
 -- Exactly one retirement per edition. No date extension, direct draft creation,
 -- publication, or ready/email status; ordinary client claim and admission apply.
 RETURN true;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_weekly_retry_unregistered(date,text) FROM PUBLIC;
