-- Select all completed candidate pools for the pinned inventory snapshot.
WITH batches AS (
  SELECT b.environment,b.set_id,b.id,b.row_count,e.release_date::text,e.status
  FROM draft_run_player_daily_batches b
  JOIN draft_run_environment_policy e USING(set_id)
  WHERE b.day=:'prediction_month'::date AND b.snapshot_id=:'snapshot_id'::bigint
    AND b.corpus_version=:'corpus_version' AND b.completed_at IS NOT NULL
    AND b.policy_version='combined-2-8' AND b.model_version='rank-age-env-43-clamped'
    AND e.status='Live'
  ORDER BY b.environment,b.id
)
SELECT json_agg(batches) FROM batches;
