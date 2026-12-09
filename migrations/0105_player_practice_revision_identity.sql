-- A verified serving snapshot can carry forward under a newer serving
-- revision without changing its ID or recency features. Preserve the prior
-- immutable batches and receipts; allow the producer to publish a separate
-- complete batch for the new revision. Only the owner-gated Practice release
-- applies this migration. The new producer uses untargeted ON CONFLICT so it
-- can run safely on either side of this atomic migration.
DO $migration$
BEGIN
 -- Serialize the schema transition with the existing preparation lock; the
 -- protected release's lock timeout remains in force and no job is killed.
 PERFORM pg_advisory_xact_lock(2018,71207);
 IF NOT EXISTS(SELECT 1 FROM pg_constraint
    WHERE conrelid='public.draft_run_player_practice_batches'::regclass
      AND conname='player_practice_batch_revision_key') THEN
  ALTER TABLE public.draft_run_player_practice_batches
   DROP CONSTRAINT draft_run_player_practice_bat_snapshot_id_environment_set_i_key,
   ADD CONSTRAINT player_practice_batch_revision_key
    UNIQUE(snapshot_id,serving_revision,environment,set_id,difficulty_version,model_hash,feature_hash);
 END IF;
 IF EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.draft_run_player_practice_batches'::regclass
     AND conname='draft_run_player_practice_bat_snapshot_id_environment_set_i_key') OR NOT EXISTS(
    SELECT 1 FROM pg_constraint WHERE conrelid='public.draft_run_player_practice_batches'::regclass
     AND conname='player_practice_batch_revision_key' AND contype='u'
     AND pg_get_constraintdef(oid)='UNIQUE (snapshot_id, serving_revision, environment, set_id, difficulty_version, model_hash, feature_hash)') THEN
  RAISE EXCEPTION 'Practice revision identity migration mismatch';
 END IF;
END;
$migration$;
