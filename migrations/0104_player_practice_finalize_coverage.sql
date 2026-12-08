-- Check the exact two bounded batches with a set join. A correlated mismatch
-- probe can plan a lookup into serving inventory for every prediction.
CREATE OR REPLACE FUNCTION public.pack1_finalize_player_practice_batch() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
 round_offset smallint := CASE WHEN NEW.environment='powered-cube' THEN 1 ELSE 0 END;
 coverage_rows bigint;
 mismatched_rows bigint;
BEGIN
 IF TG_OP='UPDATE' AND OLD.completed_at IS NOT NULL THEN
  RAISE EXCEPTION 'Published Practice batch is immutable';
 END IF;
 IF NEW.completed_at IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN RAISE EXCEPTION 'Practice batches must be built before finalization'; END IF;
 IF NOT EXISTS(SELECT 1 FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision WHERE s.id=NEW.snapshot_id AND s.revision=NEW.serving_revision FOR SHARE OF v) THEN
  RAISE EXCEPTION 'Practice serving revision changed';
 END IF;

 -- Each input has at most one row per puzzle by its primary key. A full
 -- join on both keys exposes missing, extraneous and wrong-round rows.
 WITH inventory AS MATERIALIZED (
  SELECT i.puzzle_id,i.pick_number-round_offset AS round
  FROM draft_run_serving_inventory i
  WHERE i.snapshot_id=NEW.snapshot_id AND i.set_id=NEW.set_id
    AND i.pick_number BETWEEN 1+round_offset AND 10+round_offset
 ), predictions AS MATERIALIZED (
  SELECT p.puzzle_id,p.round::integer AS round
  FROM draft_run_player_practice_predictions p
  WHERE p.batch_id=NEW.id
 )
 SELECT count(*),count(*) FILTER(WHERE i.puzzle_id IS NULL OR p.puzzle_id IS NULL)
 INTO coverage_rows,mismatched_rows
 FROM inventory i FULL JOIN predictions p ON p.puzzle_id=i.puzzle_id AND p.round=i.round;

 IF NEW.row_count<>coverage_rows OR mismatched_rows<>0 THEN
  RAISE EXCEPTION 'Practice batch coverage mismatch';
 END IF;
 RETURN NEW;
END;
$$;
