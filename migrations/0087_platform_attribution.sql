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
