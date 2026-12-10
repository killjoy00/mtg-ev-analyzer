-- First catalog preparation also needs a stable serving revision. A writer
-- cannot decide whether to invalidate from the catalogs visible in its snapshot.
CREATE OR REPLACE FUNCTION public.pack1_invalidate_daily_content_findability()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM old_content_ratings o JOIN new_content_ratings n USING (puzzle_id,difficulty_version)
    WHERE n.difficulty_version='gameplay-risk-v1' AND o.findability IS DISTINCT FROM n.findability
      AND pack1_rating_can_affect_serving(n.puzzle_id)
  ) THEN
    PERFORM pack1_bump_serving_revision();
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.pack1_invalidate_daily_content_features()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changed boolean;
BEGIN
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
