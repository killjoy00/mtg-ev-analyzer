-- Custom Practice runs record their normalized filters (#1992). NULL for every
-- other run. Stats exclude non-NULL rows; admin usage reads them separately.
-- Adding a nullable column without a default is a metadata-only change.
ALTER TABLE draft_run_sessions ADD COLUMN IF NOT EXISTS practice_filters jsonb;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='draft_run_sessions_practice_filters_check') THEN
    ALTER TABLE draft_run_sessions ADD CONSTRAINT draft_run_sessions_practice_filters_check
      CHECK (practice_filters IS NULL OR (jsonb_typeof(practice_filters)='object' AND practice_filters<>'{}'::jsonb)) NOT VALID;
  END IF;
END $$;
