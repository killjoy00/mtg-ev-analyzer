-- Covering lookup for v7 (gameplay-risk-v1) ratings, the v7 counterpart of
-- 0024's support-ratio-v1 index. Daily generation and the stakes rounds join
-- every eligible puzzle to its rating; without this index each lookup reads
-- the rating row from the table, which made the first v7 Daily generation
-- about ten times slower than v6 on a cold cache. Ratings, payloads and
-- serving rules are unchanged; ordinary gameplay reads continue during the
-- build (rating writes happen only in corpus operations).
--
-- findability arrives with the owner-gated v7 migration 0089. A database
-- without it holds no v7 ratings and needs no index, so the build is skipped
-- there; the release runner records this migration either way.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='draft_run_puzzle_ratings' AND column_name='findability'
  ) THEN
    CREATE INDEX IF NOT EXISTS draft_run_rating_v7_serving_lookup_idx
      ON public.draft_run_puzzle_ratings(puzzle_id)
      INCLUDE (band,rating,top_two_ratio,target_support_ratio,findability)
      WHERE difficulty_version='gameplay-risk-v1';
  END IF;
END
$$;
