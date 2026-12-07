-- #2018 private Practice prediction cache. Independent of Daily and legacy
-- rating tables. Only a complete per-set/environment batch is serveable.
CREATE TABLE IF NOT EXISTS public.draft_run_player_practice_batches (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 snapshot_id bigint NOT NULL REFERENCES public.draft_run_serving_snapshots(id) ON DELETE CASCADE,
 serving_revision bigint NOT NULL,
 environment text NOT NULL CHECK(environment IN ('mixed','latest','powered-cube')),
 set_id text NOT NULL,
 difficulty_version text NOT NULL,
 model_hash text NOT NULL CHECK(model_hash ~ '^[a-f0-9]{64}$'),
 feature_hash text NOT NULL CHECK(feature_hash ~ '^[a-f0-9]{64}$'),
 created_for_day date NOT NULL,
 calendar_hash text NOT NULL CHECK(calendar_hash ~ '^[a-f0-9]{64}$'),
 row_count integer NOT NULL DEFAULT 0 CHECK(row_count>=0),
 completed_at timestamptz,
 CHECK((completed_at IS NULL AND row_count=0) OR (completed_at IS NOT NULL AND row_count>0)),
 CHECK((environment='powered-cube')=(set_id='powered-cube')),
 UNIQUE(snapshot_id,environment,set_id,difficulty_version,model_hash,feature_hash)
);
CREATE TABLE IF NOT EXISTS public.draft_run_player_practice_predictions (
 batch_id bigint NOT NULL REFERENCES public.draft_run_player_practice_batches(id) ON DELETE CASCADE,
 puzzle_id text COLLATE "C" NOT NULL,
 round smallint NOT NULL CHECK(round BETWEEN 1 AND 10),
 slot text NOT NULL CHECK(slot IN ('easy','medium-normal','medium-split','hard')),
 band text GENERATED ALWAYS AS (CASE WHEN slot IN ('medium-normal','medium-split') THEN 'medium' ELSE slot END) STORED,
 trophy double precision NOT NULL CHECK(trophy BETWEEN 0 AND 1),
 score double precision NOT NULL CHECK(score BETWEEN trophy AND 1),
 PRIMARY KEY(batch_id,puzzle_id)
);
CREATE INDEX IF NOT EXISTS player_practice_rating_match_idx
 ON public.draft_run_player_practice_predictions(batch_id,band,trophy,score,puzzle_id)
 INCLUDE(slot,round);
REVOKE ALL ON public.draft_run_player_practice_batches,public.draft_run_player_practice_predictions FROM PUBLIC;
-- Prevent silent loss or alteration of completed predictions. Insert batches
-- before publication; cascaded retention deletes see the removed parent.
CREATE OR REPLACE FUNCTION public.pack1_guard_player_practice_prediction() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') AND EXISTS(SELECT 1 FROM draft_run_player_practice_batches WHERE id=OLD.batch_id AND completed_at IS NOT NULL) THEN
  RAISE EXCEPTION 'Published Practice prediction is immutable';
 END IF;
 IF TG_OP IN ('INSERT','UPDATE') AND EXISTS(SELECT 1 FROM draft_run_player_practice_batches WHERE id=NEW.batch_id AND completed_at IS NOT NULL) THEN
  RAISE EXCEPTION 'Published Practice prediction is immutable';
 END IF;
 RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
END;
$$;
DROP TRIGGER IF EXISTS player_practice_prediction_immutable ON public.draft_run_player_practice_predictions;
CREATE TRIGGER player_practice_prediction_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.draft_run_player_practice_predictions
FOR EACH ROW EXECUTE FUNCTION public.pack1_guard_player_practice_prediction();
-- Session receipts reuse the existing private difficulty_anchors JSON field.
-- No historical rows are changed. Do not install in ordinary secure releases.
