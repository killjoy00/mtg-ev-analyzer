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
-- Lock each affected parent batch once per statement. Finalization and
-- mutation serialize on the same parent row, including concurrent inserts
-- and the final UPDATE. Statement-level transition tables avoid a parent
-- index lookup for every scored puzzle in a million-row cold preparation.
CREATE OR REPLACE FUNCTION public.pack1_guard_player_practice_prediction() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE published boolean;
BEGIN
 IF TG_OP='INSERT' THEN
  FOR published IN SELECT b.completed_at IS NOT NULL FROM draft_run_player_practice_batches b
    WHERE b.id IN (SELECT DISTINCT batch_id FROM new_rows) ORDER BY b.id FOR SHARE OF b
  LOOP IF published THEN RAISE EXCEPTION 'Published Practice prediction is immutable'; END IF; END LOOP;
 ELSIF TG_OP='DELETE' THEN
  -- Parent-driven retention cascades see the removed parent, so they remain
  -- valid. Direct mutation of a still-published batch fails closed.
  FOR published IN SELECT b.completed_at IS NOT NULL FROM draft_run_player_practice_batches b
    WHERE b.id IN (SELECT DISTINCT batch_id FROM old_rows) ORDER BY b.id FOR SHARE OF b
  LOOP IF published THEN RAISE EXCEPTION 'Published Practice prediction is immutable'; END IF; END LOOP;
 ELSE
  FOR published IN SELECT b.completed_at IS NOT NULL FROM draft_run_player_practice_batches b
    WHERE b.id IN (SELECT batch_id FROM old_rows UNION SELECT batch_id FROM new_rows) ORDER BY b.id FOR SHARE OF b
  LOOP IF published THEN RAISE EXCEPTION 'Published Practice prediction is immutable'; END IF; END LOOP;
 END IF;
 RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS player_practice_prediction_immutable ON public.draft_run_player_practice_predictions;
DROP TRIGGER IF EXISTS player_practice_prediction_insert_guard ON public.draft_run_player_practice_predictions;
DROP TRIGGER IF EXISTS player_practice_prediction_update_guard ON public.draft_run_player_practice_predictions;
DROP TRIGGER IF EXISTS player_practice_prediction_delete_guard ON public.draft_run_player_practice_predictions;
CREATE TRIGGER player_practice_prediction_insert_guard AFTER INSERT ON public.draft_run_player_practice_predictions
REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_guard_player_practice_prediction();
CREATE TRIGGER player_practice_prediction_update_guard AFTER UPDATE ON public.draft_run_player_practice_predictions
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_guard_player_practice_prediction();
CREATE TRIGGER player_practice_prediction_delete_guard AFTER DELETE ON public.draft_run_player_practice_predictions
REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_guard_player_practice_prediction();
-- Finalization is a one-way transition and independently proves coverage
-- against the exact immutable serving inventory, including its pick depth.
CREATE OR REPLACE FUNCTION public.pack1_finalize_player_practice_batch() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.completed_at IS NOT NULL THEN
  RAISE EXCEPTION 'Published Practice batch is immutable';
 END IF;
 IF NEW.completed_at IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN RAISE EXCEPTION 'Practice batches must be built before finalization'; END IF;
 IF NOT EXISTS(SELECT 1 FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision WHERE s.id=NEW.snapshot_id AND s.revision=NEW.serving_revision FOR SHARE OF v) THEN
  RAISE EXCEPTION 'Practice serving revision changed';
 END IF;
 IF NEW.row_count<>(SELECT count(*) FROM draft_run_serving_inventory i WHERE i.snapshot_id=NEW.snapshot_id AND i.set_id=NEW.set_id AND i.pick_number BETWEEN CASE WHEN NEW.environment='powered-cube' THEN 2 ELSE 1 END AND CASE WHEN NEW.environment='powered-cube' THEN 11 ELSE 10 END)
 OR NEW.row_count<>(SELECT count(*) FROM draft_run_player_practice_predictions p WHERE p.batch_id=NEW.id)
 OR EXISTS(
  SELECT 1 FROM draft_run_player_practice_predictions p
  LEFT JOIN draft_run_serving_inventory i ON i.snapshot_id=NEW.snapshot_id AND i.set_id=NEW.set_id AND i.puzzle_id=p.puzzle_id
  WHERE p.batch_id=NEW.id AND (i.puzzle_id IS NULL OR p.round<>i.pick_number-CASE WHEN NEW.environment='powered-cube' THEN 1 ELSE 0 END)
 ) THEN RAISE EXCEPTION 'Practice batch coverage mismatch'; END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS player_practice_batch_finalize ON public.draft_run_player_practice_batches;
CREATE TRIGGER player_practice_batch_finalize BEFORE INSERT OR UPDATE ON public.draft_run_player_practice_batches
FOR EACH ROW EXECUTE FUNCTION public.pack1_finalize_player_practice_batch();
-- Session receipts reuse the existing private difficulty_anchors JSON field.
-- No historical rows are changed. Do not install in ordinary secure releases.
