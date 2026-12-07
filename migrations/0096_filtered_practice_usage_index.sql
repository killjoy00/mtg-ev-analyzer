-- Admin Custom Practice usage reads only filtered runs (#1992). The partial
-- index stays tiny and leaves every existing stats index untouched.
-- Run outside a transaction, as all existing concurrent-index migrations do.
CREATE INDEX CONCURRENTLY IF NOT EXISTS draft_run_sessions_custom_practice_idx
  ON draft_run_sessions(created_at,player_id)
  WHERE practice_filters IS NOT NULL;

-- A failed prior concurrent build may leave an invalid index with this name.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class c ON c.oid=i.indexrelid
    WHERE c.oid='draft_run_sessions_custom_practice_idx'::regclass
      AND i.indisvalid AND i.indisready
  ) THEN
    RAISE EXCEPTION 'Custom Practice usage index is not valid';
  END IF;
END $$;
