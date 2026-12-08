-- The season-results lane now uses the verified native editor. Keep the
-- original stable post_key, receipts, deletion trigger and pending names.
-- Historical composite receipts and the approved midseason guide remain valid.
ALTER TABLE patreon_season_runs ADD COLUMN IF NOT EXISTS transport text NOT NULL DEFAULT 'legacy';
ALTER TABLE patreon_season_runs ADD COLUMN IF NOT EXISTS native_text_manifest jsonb;
ALTER TABLE patreon_season_runs ADD COLUMN IF NOT EXISTS native_body_sha256 text;
ALTER TABLE patreon_season_runs ADD COLUMN IF NOT EXISTS native_media_manifest jsonb;
ALTER TABLE patreon_season_runs ADD COLUMN IF NOT EXISTS native_manifest_sha256 text;
ALTER TABLE patreon_season_runs ALTER COLUMN image_sha256 DROP NOT NULL;
ALTER TABLE patreon_season_runs ALTER COLUMN image_width DROP NOT NULL;
ALTER TABLE patreon_season_runs ALTER COLUMN image_height DROP NOT NULL;
DO $body$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='patreon_season_runs'::regclass AND conname='patreon_season_transport_shape') THEN
  ALTER TABLE patreon_season_runs ADD CONSTRAINT patreon_season_transport_shape CHECK(
   (transport='legacy' AND image_sha256 IS NOT NULL AND image_width IS NOT NULL AND image_height IS NOT NULL
    AND native_text_manifest IS NULL AND native_body_sha256 IS NULL AND native_media_manifest IS NULL AND native_manifest_sha256 IS NULL)
   OR (transport='native' AND kind='season-results' AND image_sha256 IS NULL AND image_width IS NULL AND image_height IS NULL
    AND native_body_sha256 IS NOT NULL AND native_body_sha256 ~ '^[a-f0-9]{64}$'
    AND native_manifest_sha256 IS NOT NULL AND native_manifest_sha256 ~ '^[a-f0-9]{64}$'
    AND native_text_manifest IS NOT NULL AND jsonb_typeof(native_text_manifest)='array' AND jsonb_array_length(native_text_manifest) BETWEEN 1 AND 4000
    AND native_media_manifest IS NOT NULL AND jsonb_typeof(native_media_manifest)='array' AND jsonb_array_length(native_media_manifest)=4)
  );
 END IF;
END $body$;
-- The migration itself fences obsolete clients during backend deployment;
-- existing legacy rows may still be reconciled but never rewritten to native.
CREATE OR REPLACE FUNCTION pack1_patreon_season_transport_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $body$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.kind='season-results' AND NEW.transport<>'native' THEN
   RAISE EXCEPTION 'SEASON_NATIVE_REQUIRED';
  END IF;
 ELSIF NEW.transport IS DISTINCT FROM OLD.transport OR NEW.kind IS DISTINCT FROM OLD.kind
  OR NEW.post_key IS DISTINCT FROM OLD.post_key OR NEW.native_body_sha256 IS DISTINCT FROM OLD.native_body_sha256
  OR NEW.native_manifest_sha256 IS DISTINCT FROM OLD.native_manifest_sha256
  OR NEW.native_text_manifest IS DISTINCT FROM OLD.native_text_manifest OR NEW.native_media_manifest IS DISTINCT FROM OLD.native_media_manifest THEN
  RAISE EXCEPTION 'SEASON_TRANSPORT_IMMUTABLE';
 END IF;
 RETURN NEW;
END $body$;
DROP TRIGGER IF EXISTS pack1_patreon_season_transport_guard ON patreon_season_runs;
CREATE TRIGGER pack1_patreon_season_transport_guard BEFORE INSERT OR UPDATE ON patreon_season_runs
 FOR EACH ROW EXECUTE FUNCTION pack1_patreon_season_transport_guard();
REVOKE ALL ON FUNCTION pack1_patreon_season_transport_guard() FROM PUBLIC;

-- A native draft transfers names to the provider at creation, so admission
-- must precede creation. Confirm those same names again immediately before
-- the only Publish click, using the original per-account lock order.
CREATE OR REPLACE FUNCTION pack1_patreon_season_native_confirm(p_key text,p_placements jsonb)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $body$
DECLARE rec record; current_state text;
BEGIN
 IF jsonb_typeof(p_placements) IS DISTINCT FROM 'array' OR jsonb_array_length(p_placements)>2000
  OR NOT pack1_patreon_season_due(p_key)
  OR NOT EXISTS(SELECT 1 FROM results_launch WHERE singleton AND launch_at+interval '14 days'<=clock_timestamp())
  OR clock_timestamp()<'2026-11-30T15:33:00Z'::timestamptz THEN RETURN false; END IF;
 FOR rec IN SELECT DISTINCT auth_id,name FROM jsonb_to_recordset(p_placements) AS x(auth_id uuid,name text) ORDER BY auth_id LOOP
  IF rec.auth_id IS NULL OR NOT pack1_identity_attachment_allowed(rec.auth_id)
   OR pack1_results_publishable_name(rec.auth_id) IS DISTINCT FROM rec.name
   OR rec.name='Anonymous player' THEN RETURN false; END IF;
 END LOOP;
 SELECT state INTO current_state FROM patreon_season_runs WHERE post_key=p_key AND kind='season-results' AND transport='native' FOR UPDATE;
 IF current_state IS DISTINCT FROM 'handoff' OR NOT pack1_patreon_season_due(p_key) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM patreon_season_pending_names p WHERE p.post_key=p_key AND
  (p.auth_user_id IS NULL OR p.deletion_requested_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(p_placements) AS x(auth_id uuid,name text)
   WHERE x.auth_id=p.auth_user_id AND x.name=p.name_to_remove))) OR
  (SELECT count(*) FROM patreon_season_pending_names WHERE post_key=p_key)<>jsonb_array_length(p_placements)
 THEN RETURN false; END IF;
 UPDATE patreon_season_runs SET last_status='publish-confirmed' WHERE post_key=p_key AND transport='native' AND last_status='admitted';
 RETURN FOUND;
END $body$;
REVOKE ALL ON FUNCTION pack1_patreon_season_native_confirm(text,jsonb) FROM PUBLIC;
