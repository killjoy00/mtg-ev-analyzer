-- Additive only. No historical inference, rewriting, or identifier collection.
-- Older gateways and writers retain default unknown. completion_accepted_at is
-- deliberately NULL for historical completions and is independent of repair time.
ALTER TABLE draft_run_sessions
  ADD COLUMN IF NOT EXISTS start_platform text NOT NULL DEFAULT 'unknown' CHECK (start_platform IN ('web','ios','android','unknown')),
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
