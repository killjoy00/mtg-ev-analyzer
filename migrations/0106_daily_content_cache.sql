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
REVOKE ALL ON public.draft_run_daily_content_cache FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.pack1_daily_content_cache_is_current()
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM draft_run_daily_content_cache c
    JOIN draft_run_player_daily_batches b ON b.id=c.batch_id
    JOIN draft_run_serving_revision s ON s.singleton AND s.revision=b.serving_revision
  );
$$;

-- The existing rating trigger can leave a V7 findability-only update under
-- the same serving revision. The content cap uses that raw value directly.
CREATE OR REPLACE FUNCTION public.pack1_invalidate_daily_content_findability()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pack1_daily_content_cache_is_current() AND EXISTS (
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

-- The existing stakes trigger only tracks serving eligibility. These cached
-- features also affect answer rotation, Easy weighting and D24's preference.
CREATE OR REPLACE FUNCTION public.pack1_invalidate_daily_content_features()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changed boolean;
BEGIN
  IF NOT pack1_daily_content_cache_is_current() THEN RETURN NULL; END IF;
  IF TG_OP='INSERT' THEN
    SELECT EXISTS (SELECT 1 FROM new_content_features n WHERE n.feature_version='stakes-v1'
      AND pack1_rating_can_affect_serving(n.puzzle_id)) INTO changed;
  ELSIF TG_OP='DELETE' THEN
    SELECT EXISTS (SELECT 1 FROM old_content_features o WHERE o.feature_version='stakes-v1'
      AND pack1_rating_can_affect_serving(o.puzzle_id)) INTO changed;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM old_content_features o FULL JOIN new_content_features n USING (puzzle_id,feature_version)
      WHERE coalesce(n.feature_version,o.feature_version)='stakes-v1'
        AND ROW(n.trophy_card_id,round(n.trophy_strength_margin*100),n.trophy_off_colour,n.credible_count)
          IS DISTINCT FROM ROW(o.trophy_card_id,round(o.trophy_strength_margin*100),o.trophy_off_colour,o.credible_count)
        AND pack1_rating_can_affect_serving(coalesce(n.puzzle_id,o.puzzle_id))
    ) INTO changed;
  END IF;
  IF changed THEN PERFORM pack1_bump_serving_revision(); END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER daily_content_features_insert
AFTER INSERT ON public.draft_run_puzzle_selection_features
REFERENCING NEW TABLE AS new_content_features
FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_invalidate_daily_content_features();

CREATE OR REPLACE TRIGGER daily_content_features_update
AFTER UPDATE ON public.draft_run_puzzle_selection_features
REFERENCING OLD TABLE AS old_content_features NEW TABLE AS new_content_features
FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_invalidate_daily_content_features();

CREATE OR REPLACE TRIGGER daily_content_features_delete
AFTER DELETE ON public.draft_run_puzzle_selection_features
REFERENCING OLD TABLE AS old_content_features
FOR EACH STATEMENT EXECUTE FUNCTION public.pack1_invalidate_daily_content_features();
