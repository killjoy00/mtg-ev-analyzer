-- Derived serving data only. The reviewed selector is gated independently of
-- the current Daily mode. Published schedules never depend on retained caches.
CREATE TABLE IF NOT EXISTS public.draft_run_daily_content_cache (
  batch_id bigint NOT NULL REFERENCES public.draft_run_player_daily_batches(id) ON DELETE CASCADE,
  policy_version text NOT NULL,
  catalog_key text NOT NULL CHECK (catalog_key ~ '^[a-f0-9]{64}$'),
  reference jsonb NOT NULL,
  candidate_count integer NOT NULL CHECK (candidate_count >= 0),
  candidates bytea NOT NULL,
  PRIMARY KEY (batch_id,policy_version)
);

-- The existing rating trigger can leave a V7 findability-only update under
-- the same serving revision. The content cap uses that raw value directly.
CREATE OR REPLACE FUNCTION public.pack1_invalidate_daily_content_findability()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM draft_run_daily_content_cache c
    JOIN draft_run_player_daily_batches b ON b.id=c.batch_id
    JOIN draft_run_serving_revision s ON s.singleton AND s.revision=b.serving_revision
  ) AND EXISTS (
    SELECT 1 FROM old_content_ratings o JOIN new_content_ratings n USING (puzzle_id,difficulty_version)
    WHERE n.difficulty_version='gameplay-risk-v1' AND o.findability IS DISTINCT FROM n.findability
      AND pack1_rating_can_affect_serving(n.puzzle_id)
  ) THEN
    PERFORM pack1_bump_serving_revision();
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER daily_content_invalidate_findability
AFTER UPDATE ON public.draft_run_puzzle_ratings
REFERENCING OLD TABLE AS old_content_ratings NEW TABLE AS new_content_ratings
FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_invalidate_daily_content_findability();
