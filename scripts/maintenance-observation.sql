-- Run privately on the same writer, in a read-only transaction.
-- Every relation has an entry even if it has no indexes. No player-level output.
WITH usage AS (
  SELECT t.relname AS relation, t.relid AS table_oid, t.seq_scan,
         t.last_seq_scan, t.idx_scan AS table_index_scans, t.last_idx_scan,
         t.n_tup_ins, t.n_tup_upd, t.n_tup_del,
         coalesce((
           SELECT jsonb_agg(jsonb_build_object(
             'name', i.indexrelname, 'oid', i.indexrelid,
             'definition', md5(pg_get_indexdef(i.indexrelid)),
             'unique', x.indisunique, 'primary', x.indisprimary,
             'valid', x.indisvalid, 'scans', i.idx_scan,
             'last_scan', i.last_idx_scan, 'bytes', pg_relation_size(i.indexrelid)
           ) ORDER BY i.indexrelname)
           FROM pg_stat_user_indexes i
           JOIN pg_index x ON x.indexrelid = i.indexrelid
           WHERE i.relid = t.relid
         ), '[]'::jsonb) AS indexes
  FROM pg_stat_user_tables t WHERE t.schemaname = 'public'
), dependencies AS (
  SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent,
         c.conname AS constraint_name, c.confdeltype = 'c' AS cascades
  FROM pg_constraint c
  WHERE c.contype = 'f' AND c.confrelid IN (
    'public.account_sessions'::regclass, to_regclass('public.draft_run_daily_runs'),
    'public.draft_run_player_practice_batches'::regclass,
    'public.draft_run_player_daily_batches'::regclass,
    'public.draft_run_daily_content_cache'::regclass
  )
), sessions AS (
  SELECT count(*) AS total,
         count(*) FILTER (WHERE expires_at <= now()) AS expired,
         count(*) FILTER (WHERE expires_at < now() - interval '30 days') AS expired_30d,
         count(*) FILTER (WHERE revoked_at IS NOT NULL) AS revoked,
         count(*) FILTER (WHERE expires_at <= now() AND revoked_at IS NOT NULL) AS both,
         count(*) FILTER (WHERE (expires_at <= now() OR revoked_at IS NOT NULL)
            AND EXISTS (SELECT 1 FROM public.daily_reminder_devices d
                        WHERE d.session_hash = s.session_hash)) AS inactive_with_devices
  FROM public.account_sessions s
), practice AS (
  SELECT count(*) AS total,
         count(*) FILTER (WHERE b.created_for_day < (now() AT TIME ZONE 'America/Los_Angeles')::date - 7) AS older,
         count(*) FILTER (WHERE b.created_for_day < (now() AT TIME ZONE 'America/Los_Angeles')::date - 7
           AND b.serving_revision = (SELECT revision FROM public.draft_run_serving_revision WHERE singleton)) AS older_current_revision,
         count(*) FILTER (WHERE b.completed_at IS NULL) AS unfinished
  FROM public.draft_run_player_practice_batches b
), daily AS (
  SELECT count(*) AS total, count(*) FILTER (WHERE b.id IS NULL) AS missing_parent,
         count(*) FILTER (WHERE b.day >= (now() AT TIME ZONE 'America/Los_Angeles')::date) AS current_or_future
  FROM public.draft_run_daily_content_cache d
  LEFT JOIN public.draft_run_player_daily_batches b ON b.id = d.batch_id
)
SELECT statement_timestamp() AS observed_at, pg_postmaster_start_time() AS started,
       stats_reset, datid AS database_oid, pg_is_in_recovery() AS replica,
       (SELECT jsonb_agg(u ORDER BY relation) FROM usage u) AS relations,
       (SELECT jsonb_agg(d ORDER BY parent, child, constraint_name) FROM dependencies d) AS dependencies,
       (SELECT to_jsonb(s) FROM sessions s) AS sessions,
       (SELECT to_jsonb(p) FROM practice p) AS practice,
       (SELECT to_jsonb(d) FROM daily d) AS daily
FROM pg_stat_database WHERE datname = current_database();
