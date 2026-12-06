-- #1986 Selection-only cache. Historical schedules and V7 awards are immutable.
-- Batch and prediction rows become visible together in one precompute transaction.
CREATE TABLE IF NOT EXISTS public.draft_run_player_daily_batches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  day date NOT NULL,
  environment text NOT NULL CHECK(environment IN ('mixed','latest','powered-cube')),
  set_id text NOT NULL,
  corpus_version text NOT NULL,
  model_version text NOT NULL,
  policy_version text NOT NULL,
  model_hash text NOT NULL CHECK(model_hash ~ '^[a-f0-9]{64}$'),
  calendar_hash text NOT NULL CHECK(calendar_hash ~ '^[a-f0-9]{64}$'),
  snapshot_id bigint NOT NULL,
  serving_revision bigint NOT NULL,
  row_count integer NOT NULL DEFAULT 0 CHECK(row_count>=0),
  completed_at timestamptz,
  UNIQUE(day,environment,set_id,corpus_version,model_hash,calendar_hash,snapshot_id,serving_revision)
);
CREATE TABLE IF NOT EXISTS public.draft_run_player_daily_predictions (
  batch_id bigint NOT NULL REFERENCES public.draft_run_player_daily_batches(id) ON DELETE CASCADE,
  puzzle_id text NOT NULL,
  round smallint NOT NULL CHECK(round BETWEEN 1 AND 8),
  slot text NOT NULL CHECK(slot IN ('easy','normal','split','hard','out')),
  trophy double precision NOT NULL CHECK(trophy BETWEEN 0 AND 1),
  score double precision NOT NULL CHECK(score BETWEEN trophy AND 1),
  PRIMARY KEY(batch_id,puzzle_id)
);
CREATE INDEX IF NOT EXISTS player_daily_prediction_draw_idx
  ON public.draft_run_player_daily_predictions(batch_id,round,slot,puzzle_id COLLATE "C")
  INCLUDE(trophy,score);
ALTER TABLE public.draft_run_schedules
  ADD COLUMN IF NOT EXISTS player_selection jsonb;
-- NULL is intentional for historical and legacy schedules. New selection
-- persists a single atomic receipt alongside the puzzle IDs (same INSERT).
DO $player_daily$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.draft_run_schedules'::regclass AND conname='draft_run_schedules_player_selection_check') THEN
 ALTER TABLE public.draft_run_schedules
  ADD CONSTRAINT draft_run_schedules_player_selection_check
  CHECK(player_selection IS NULL OR
    (jsonb_typeof(player_selection)='object'
     AND player_selection ? 'rounds'
     AND jsonb_typeof(player_selection->'rounds')='array'
     AND jsonb_array_length(player_selection->'rounds')=jsonb_array_length(puzzle_ids)));
 END IF;
END
$player_daily$;
-- Cache and receipts are internal server data, not direct public API tables.
REVOKE ALL ON public.draft_run_player_daily_batches, public.draft_run_player_daily_predictions FROM PUBLIC;

-- Keep exact Daily eligibility and model inputs covered by the same serving
-- revision lock. Clear-Easy preference is evaluated live; timestamps, images
-- and other non-model metadata must not cause a cache rebuild.
CREATE OR REPLACE FUNCTION public.pack1_player_daily_stakes_pass(p_pick integer, p_deck boolean, p_land boolean)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
 SELECT (p_pick<4 OR p_deck IS TRUE) AND (p_pick<5 OR p_land IS FALSE);
$function$;

CREATE OR REPLACE FUNCTION public.pack1_player_daily_invalidate_stakes()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE changed boolean;
BEGIN
 IF TG_OP='INSERT' THEN
  SELECT EXISTS(SELECT 1 FROM new_inputs n JOIN draft_run_verified_puzzles p USING(puzzle_id)
   WHERE n.feature_version='stakes-v1' AND p.set_id<>'powered-cube' AND p.pick_number BETWEEN 4 AND 8
   AND pack1_player_daily_stakes_pass(p.pick_number,n.trophy_in_main_deck,n.trophy_is_land)
   AND pack1_rating_can_affect_serving(p.puzzle_id)) INTO changed;
 ELSIF TG_OP='DELETE' THEN
  SELECT EXISTS(SELECT 1 FROM old_inputs o JOIN draft_run_verified_puzzles p USING(puzzle_id)
   WHERE o.feature_version='stakes-v1' AND p.set_id<>'powered-cube' AND p.pick_number BETWEEN 4 AND 8
   AND pack1_player_daily_stakes_pass(p.pick_number,o.trophy_in_main_deck,o.trophy_is_land)
   AND pack1_rating_can_affect_serving(p.puzzle_id)) INTO changed;
 ELSE
  SELECT EXISTS(SELECT 1 FROM old_inputs o FULL JOIN new_inputs n USING(puzzle_id,feature_version)
   JOIN draft_run_verified_puzzles p ON p.puzzle_id=coalesce(o.puzzle_id,n.puzzle_id)
   WHERE coalesce(o.feature_version,n.feature_version)='stakes-v1' AND p.set_id<>'powered-cube' AND p.pick_number BETWEEN 4 AND 8
   AND pack1_player_daily_stakes_pass(p.pick_number,o.trophy_in_main_deck,o.trophy_is_land)
     IS DISTINCT FROM pack1_player_daily_stakes_pass(p.pick_number,n.trophy_in_main_deck,n.trophy_is_land)
   AND pack1_rating_can_affect_serving(p.puzzle_id)) INTO changed;
 END IF;
 IF changed THEN PERFORM pack1_bump_serving_revision(); END IF;
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pack1_player_daily_invalidate_findability()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
 -- The legacy bootstrap does not yet have the findability column. Read
 -- the row as JSON so this migration can precede the V7 schema safely.
 IF coalesce((to_jsonb(OLD)->>'findability')::float8>=.12,false)
       IS DISTINCT FROM coalesce((to_jsonb(NEW)->>'findability')::float8>=.12,false)
    AND pack1_rating_can_affect_serving(NEW.puzzle_id) THEN
  PERFORM pack1_bump_serving_revision();
 END IF;
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.pack1_player_daily_model_inputs(p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
AS $function$
 SELECT jsonb_build_array(p->'historical_pick_id',
   (SELECT jsonb_agg(jsonb_build_array(c->'id',c->'model_probability',c->'rarity',c->'type_line',c->'mana_cost') ORDER BY ord)
    FROM jsonb_array_elements(p->'candidates') WITH ORDINALITY x(c,ord)),
   (SELECT jsonb_agg(c->'mana_cost' ORDER BY ord) FROM jsonb_array_elements(coalesce(p->'prior_picks','[]'::jsonb)) WITH ORDINALITY x(c,ord)));
$function$;

CREATE OR REPLACE FUNCTION public.pack1_player_daily_invalidate_payload()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
 IF pack1_rating_can_affect_serving(NEW.puzzle_id)
    AND pack1_player_daily_model_inputs(OLD.payload) IS DISTINCT FROM pack1_player_daily_model_inputs(NEW.payload) THEN
  PERFORM pack1_bump_serving_revision();
 END IF;
 RETURN NULL;
END;
$function$;

CREATE OR REPLACE TRIGGER player_daily_findability_update AFTER UPDATE ON public.draft_run_puzzle_ratings FOR EACH ROW WHEN ((new.difficulty_version = 'gameplay-risk-v1'::text)) EXECUTE FUNCTION pack1_player_daily_invalidate_findability();
CREATE OR REPLACE TRIGGER player_daily_stakes_delete AFTER DELETE ON public.draft_run_puzzle_selection_features REFERENCING OLD TABLE AS old_inputs FOR EACH STATEMENT EXECUTE FUNCTION pack1_player_daily_invalidate_stakes();
CREATE OR REPLACE TRIGGER player_daily_stakes_insert AFTER INSERT ON public.draft_run_puzzle_selection_features REFERENCING NEW TABLE AS new_inputs FOR EACH STATEMENT EXECUTE FUNCTION pack1_player_daily_invalidate_stakes();
CREATE OR REPLACE TRIGGER player_daily_stakes_truncate AFTER TRUNCATE ON public.draft_run_puzzle_selection_features FOR EACH STATEMENT EXECUTE FUNCTION pack1_invalidate_serving_inputs();
CREATE OR REPLACE TRIGGER player_daily_stakes_update AFTER UPDATE ON public.draft_run_puzzle_selection_features REFERENCING OLD TABLE AS old_inputs NEW TABLE AS new_inputs FOR EACH STATEMENT EXECUTE FUNCTION pack1_player_daily_invalidate_stakes();
CREATE OR REPLACE TRIGGER player_daily_payload_update AFTER UPDATE OF payload ON public.draft_run_verified_puzzles FOR EACH ROW WHEN ((old.payload IS DISTINCT FROM new.payload)) EXECUTE FUNCTION pack1_player_daily_invalidate_payload();
