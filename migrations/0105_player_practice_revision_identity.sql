-- A verified serving snapshot can carry forward under a newer serving
-- revision without changing its ID or recency features. Preserve the prior
-- immutable batches and receipts; allow the producer to publish a separate
-- complete batch for the new revision. Only the owner-gated Practice release
-- applies this migration. The new producer uses untargeted ON CONFLICT so it
-- can run safely on either side of this atomic migration.
DO $migration$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint
    WHERE conrelid='public.draft_run_player_practice_batches'::regclass
      AND conname='player_practice_batch_revision_key') THEN
  ALTER TABLE public.draft_run_player_practice_batches
   DROP CONSTRAINT draft_run_player_practice_bat_snapshot_id_environment_set_i_key,
   ADD CONSTRAINT player_practice_batch_revision_key
    UNIQUE(snapshot_id,serving_revision,environment,set_id,difficulty_version,model_hash,feature_hash);
 END IF;
END;
$migration$;
