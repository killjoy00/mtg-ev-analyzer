-- Dormant transport capability. No production cutover is performed by this migration.
-- Existing results, immutable receipts, approvals and pending-name removal are retained.
ALTER TABLE patreon_season_config ADD COLUMN IF NOT EXISTS native_guides_enabled_from date;
CREATE OR REPLACE FUNCTION pack1_patreon_native_guide_enabled(p_milestone date)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
 SELECT EXISTS(SELECT 1 FROM patreon_season_config WHERE singleton AND native_guides_enabled_from<=p_milestone)
$body$;
REVOKE ALL ON FUNCTION pack1_patreon_native_guide_enabled(date) FROM PUBLIC;
ALTER TABLE patreon_season_runs DROP CONSTRAINT IF EXISTS patreon_season_transport_shape;
ALTER TABLE patreon_season_runs ADD CONSTRAINT patreon_season_transport_shape CHECK(
 (transport='legacy' AND image_sha256 IS NOT NULL AND image_width IS NOT NULL AND image_height IS NOT NULL
  AND native_text_manifest IS NULL AND native_body_sha256 IS NULL AND native_media_manifest IS NULL AND native_manifest_sha256 IS NULL)
 OR (transport='native' AND kind IN ('season-results','midseason-guide') AND image_sha256 IS NULL AND image_width IS NULL AND image_height IS NULL
  AND native_body_sha256 IS NOT NULL AND native_body_sha256 ~ '^[a-f0-9]{64}$'
  AND native_manifest_sha256 IS NOT NULL AND native_manifest_sha256 ~ '^[a-f0-9]{64}$'
  AND native_text_manifest IS NOT NULL AND jsonb_typeof(native_text_manifest)='array' AND jsonb_array_length(native_text_manifest) BETWEEN 1 AND 4000
  AND native_media_manifest IS NOT NULL AND jsonb_typeof(native_media_manifest)='array'
  AND ((kind='season-results' AND jsonb_array_length(native_media_manifest)=4) OR
       (kind='midseason-guide' AND jsonb_array_length(native_media_manifest) BETWEEN 4 AND 5)))
);
CREATE OR REPLACE FUNCTION pack1_patreon_season_transport_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $body$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.kind='season-results' AND NEW.transport<>'native' THEN
   RAISE EXCEPTION 'SEASON_NATIVE_REQUIRED';
  END IF;
  IF NEW.kind='midseason-guide' AND NEW.transport IS DISTINCT FROM
   (CASE WHEN pack1_patreon_native_guide_enabled(NEW.milestone) THEN 'native' ELSE 'legacy' END) THEN
   RAISE EXCEPTION 'GUIDE_TRANSPORT_REQUIRED';
  END IF;
 ELSIF NEW.transport IS DISTINCT FROM OLD.transport OR NEW.kind IS DISTINCT FROM OLD.kind
  OR NEW.post_key IS DISTINCT FROM OLD.post_key OR NEW.native_body_sha256 IS DISTINCT FROM OLD.native_body_sha256
  OR NEW.native_manifest_sha256 IS DISTINCT FROM OLD.native_manifest_sha256
  OR NEW.native_text_manifest IS DISTINCT FROM OLD.native_text_manifest OR NEW.native_media_manifest IS DISTINCT FROM OLD.native_media_manifest THEN
  RAISE EXCEPTION 'SEASON_TRANSPORT_IMMUTABLE';
 END IF;
 RETURN NEW;
END $body$;
CREATE OR REPLACE FUNCTION pack1_patreon_season_due(p_key text)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
 SELECT EXISTS (
  SELECT 1 FROM patreon_season_runs r
  JOIN draft_run_seasons s ON s.id=r.season_id
  WHERE r.post_key=p_key AND (
   (r.kind='season-results' AND r.transport='native'
    AND r.milestone=(clock_timestamp() AT TIME ZONE 'America/Los_Angeles')::date
    AND extract(hour from clock_timestamp() AT TIME ZONE 'America/Chicago')>=12
    AND EXISTS(SELECT 1 FROM patreon_season_config c WHERE c.singleton AND c.results_enabled_from<=r.milestone)
    AND s.end_date=r.milestone-1
    AND EXISTS(SELECT 1 FROM draft_run_seasons n JOIN draft_run_season_reconciliation_state st ON st.singleton AND st.last_reconciled_day>=n.start_date
        WHERE n.start_date=r.milestone AND n.set_release_date>s.set_release_date))
   OR (r.kind='midseason-guide' AND s.end_date IS NULL
    AND r.transport=CASE WHEN pack1_patreon_native_guide_enabled(r.milestone) THEN 'native' ELSE 'legacy' END
    AND EXISTS(SELECT 1 FROM patreon_midseason_drafts d JOIN patreon_midseason_plans p ON p.season_id=d.season_id AND p.revision=d.plan_revision
      WHERE d.season_id=r.season_id AND d.state='approved' AND d.approved_at<=clock_timestamp()
        AND d.evidence_sha256=r.evidence_sha256 AND d.milestone=r.milestone AND d.title=r.title AND d.body=r.body))
  )
 )
$body$;
REVOKE ALL ON FUNCTION pack1_patreon_season_due(text) FROM PUBLIC;


-- Separate aggregate guide confirmation. No named placements can be admitted.
CREATE OR REPLACE FUNCTION pack1_patreon_guide_native_confirm(p_key text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE current_state text;
BEGIN
 IF NOT pack1_patreon_season_due(p_key)
  OR NOT EXISTS(SELECT 1 FROM results_launch WHERE singleton AND launch_at+interval '14 days'<=clock_timestamp())
  OR clock_timestamp()<'2026-11-30T15:33:00Z'::timestamptz THEN RETURN false; END IF;
 SELECT state INTO current_state FROM patreon_season_runs WHERE post_key=p_key AND kind='midseason-guide' AND transport='native' FOR UPDATE;
 IF current_state IS DISTINCT FROM 'handoff' OR NOT pack1_patreon_season_due(p_key)
  OR EXISTS(SELECT 1 FROM patreon_season_pending_names WHERE post_key=p_key) THEN RETURN false; END IF;
 UPDATE patreon_season_runs SET last_status='publish-confirmed'
 WHERE post_key=p_key AND kind='midseason-guide' AND transport='native' AND last_status='admitted';
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_guide_native_confirm(text) FROM PUBLIC;

-- Durable aggregate-only Pick of the Week receipts. The scheduled frozen
-- public feed, not the desktop, owns edition identity and exact caption.
CREATE TABLE IF NOT EXISTS patreon_native_pick_runs (
 publication_day date PRIMARY KEY CHECK(extract(isodow FROM publication_day)=3),
 edition_sha256 text NOT NULL CHECK(edition_sha256 ~ '^[a-f0-9]{64}$'),
 feed jsonb NOT NULL CHECK(jsonb_typeof(feed)='object'),
 title text NOT NULL CHECK(title='Pack One Pick of the Week'),
 state text NOT NULL CHECK(state IN ('claimed','handoff','queued','verified','review')),
 text_manifest jsonb NOT NULL CHECK(jsonb_typeof(text_manifest)='array' AND jsonb_array_length(text_manifest) BETWEEN 3 AND 4000),
 media_manifest jsonb NOT NULL CHECK(jsonb_typeof(media_manifest)='array' AND jsonb_array_length(media_manifest)=1),
 body_sha256 text NOT NULL CHECK(body_sha256 ~ '^[a-f0-9]{64}$'),
 manifest_sha256 text NOT NULL CHECK(manifest_sha256 ~ '^[a-f0-9]{64}$'),
 snapshot_ticket_sha256 text NOT NULL CHECK(snapshot_ticket_sha256 ~ '^[a-f0-9]{64}$'),
 claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 admitted_at timestamptz,
 public_url text UNIQUE CHECK(public_url ~ '^https://www[.]patreon[.]com/posts/[0-9]+$'),
 published_at timestamptz,
 verified_at timestamptz,
 last_status text NOT NULL DEFAULT 'claimed',
 CHECK((state='verified')=(public_url IS NOT NULL AND published_at IS NOT NULL AND verified_at IS NOT NULL))
);
REVOKE ALL ON patreon_native_pick_runs FROM PUBLIC;
CREATE OR REPLACE FUNCTION pack1_patreon_pick_native_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $body$
BEGIN
 IF NEW.publication_day IS DISTINCT FROM OLD.publication_day OR NEW.edition_sha256 IS DISTINCT FROM OLD.edition_sha256
  OR NEW.feed IS DISTINCT FROM OLD.feed OR NEW.title IS DISTINCT FROM OLD.title
  OR NEW.text_manifest IS DISTINCT FROM OLD.text_manifest OR NEW.media_manifest IS DISTINCT FROM OLD.media_manifest
  OR NEW.body_sha256 IS DISTINCT FROM OLD.body_sha256 OR NEW.manifest_sha256 IS DISTINCT FROM OLD.manifest_sha256
  OR NEW.snapshot_ticket_sha256 IS DISTINCT FROM OLD.snapshot_ticket_sha256 OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at
  OR (OLD.state='verified' AND NEW IS DISTINCT FROM OLD) THEN RAISE EXCEPTION 'PICK_NATIVE_RECEIPT_IMMUTABLE'; END IF;
 RETURN NEW;
END $body$;
DROP TRIGGER IF EXISTS pack1_patreon_pick_native_immutable ON patreon_native_pick_runs;
CREATE TRIGGER pack1_patreon_pick_native_immutable BEFORE UPDATE ON patreon_native_pick_runs
 FOR EACH ROW EXECUTE FUNCTION pack1_patreon_pick_native_immutable();
REVOKE ALL ON FUNCTION pack1_patreon_pick_native_immutable() FROM PUBLIC;
