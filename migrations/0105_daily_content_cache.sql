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
