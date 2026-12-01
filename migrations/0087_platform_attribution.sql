-- Additive only. No historical inference, rewriting, or identifier collection.
-- Older gateways and writers retain default unknown. completion_accepted_at is
-- deliberately NULL for historical completions and is independent of repair time.
ALTER TABLE draft_run_sessions
  ADD COLUMN IF NOT EXISTS start_platform text NOT NULL DEFAULT 'unknown' CHECK (start_platform IN ('web','ios','android','unknown')),
  ADD COLUMN IF NOT EXISTS start_attribution_recorded_at timestamptz,
  ADD COLUMN IF NOT EXISTS start_native_transport boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_platform text NOT NULL DEFAULT 'unknown' CHECK (completion_platform IN ('web','ios','android','unknown')),
  ADD COLUMN IF NOT EXISTS completion_native_transport boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_accepted_at timestamptz;

ALTER TABLE game_results
  ADD COLUMN IF NOT EXISTS completion_platform text NOT NULL DEFAULT 'unknown' CHECK (completion_platform IN ('web','ios','android','unknown')),
  ADD COLUMN IF NOT EXISTS completion_native_transport boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS completion_accepted_at timestamptz;

-- statement
-- At most one observation per existing run, platform and Pacific date. No
-- device or additional player identifier. Account/run deletion cascades.
CREATE TABLE IF NOT EXISTS draft_run_resume_observations (
  session_id uuid NOT NULL REFERENCES draft_run_sessions(id) ON DELETE CASCADE,
  resume_day date NOT NULL,
  platform text NOT NULL CHECK(platform IN ('web','ios','android','native_unknown','unknown')),
  first_resumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(session_id,resume_day,platform)
);
-- statement
CREATE INDEX IF NOT EXISTS draft_run_resume_day_idx ON draft_run_resume_observations(resume_day,session_id);

-- No membership lookup or eligibility stamp in gameplay. Placement checks use existing sponsorship serving and analytics events.

-- statement
-- The existing merge_pack1_player copies a guest result to its target and
-- deletes the source before moving the run. Its older result INSERT does not
-- include attribution columns. Copy the authoritative, already-recorded stamp
-- to the matching target result in the same identity-move transaction.
-- This works with the existing creator merge guard and does not change scoring,
-- deduplication, or the merge routine's concurrency/locking contract.
CREATE OR REPLACE FUNCTION pack1_preserve_merged_result_attribution()
RETURNS trigger LANGUAGE plpgsql AS $platform_merge$
BEGIN
  UPDATE game_results
  SET completion_platform=NEW.completion_platform,
      completion_native_transport=NEW.completion_native_transport,
      completion_accepted_at=NEW.completion_accepted_at
  WHERE player_id=NEW.player_id
    AND mode='draft_run'
    AND client_result_id='draft-run:'||NEW.id::text
    AND completion_accepted_at IS NULL;
  RETURN NEW;
END;
$platform_merge$;
-- statement
DROP TRIGGER IF EXISTS draft_run_merged_result_attribution ON draft_run_sessions;
-- statement
CREATE TRIGGER draft_run_merged_result_attribution
AFTER UPDATE OF player_id ON draft_run_sessions
FOR EACH ROW
WHEN (OLD.player_id IS DISTINCT FROM NEW.player_id AND NEW.completion_accepted_at IS NOT NULL)
EXECUTE FUNCTION pack1_preserve_merged_result_attribution();
