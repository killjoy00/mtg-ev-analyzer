-- Keep the existing measurement/review view contract; exclude filtered runs from the measured population, not prior exposure.
CREATE OR REPLACE VIEW draft_run_measurements AS
SELECT o.*,s.player_id,s.environment,s.day,s.corpus_version,s.scoring_version,s.difficulty_version,s.selection_version,
  CASE WHEN s.day IS NOT NULL THEN 'daily' WHEN s.challenge_id IS NOT NULL THEN 'challenge' ELSE 'practice' END run_type,
  jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) run_complete,
  s.measurement_qa OR p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)' is_qa,
  v.set_id,v.pick_number,r.rating,r.band,r.target_support_ratio<0.2 model_disagreement,
  o.outcome IS NULL AND jsonb_array_length(s.answers)<jsonb_array_length(s.puzzle_ids) AND greatest(o.last_seen_at,s.updated_at)<now()-interval '24 hours' likely_abandoned,
  NOT EXISTS (
    SELECT 1 FROM draft_run_decision_observations prior JOIN draft_run_sessions ps ON ps.id=prior.session_id
    WHERE prior.observed AND prior.puzzle_id=o.puzzle_id AND ps.player_id=s.player_id
      AND (prior.first_seen_at,prior.session_id,prior.revision)<(o.first_seen_at,o.session_id,o.revision)
  ) AND NOT EXISTS (
    SELECT 1 FROM draft_run_sessions old WHERE old.player_id=s.player_id AND old.id<>s.id AND old.created_at<s.created_at
      AND old.answers @> jsonb_build_array(jsonb_build_object('puzzle',jsonb_build_object('puzzle_id',o.puzzle_id)))
  ) first_encounter
FROM draft_run_decision_observations o
JOIN draft_run_sessions s ON s.id=o.session_id
JOIN players p ON p.id=s.player_id
JOIN draft_run_verified_puzzles v ON v.puzzle_id=o.puzzle_id
LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=o.puzzle_id AND r.difficulty_version=s.difficulty_version
WHERE s.practice_filters IS NULL;

-- statement
-- The legacy career funnel consumes saved results. Preserve its shape and dates.
-- Additive reporting views. Identity merges keep the player key continuous.
CREATE OR REPLACE VIEW analytics_player_career_funnel AS
WITH visits AS (
  SELECT player_id,min(created_at) FILTER(WHERE event_name='page_view') first_visit_at,
    min(created_at) FILTER(WHERE event_name IN('game_start','game_started','daily_started','cube_started')) first_start_at,
    min(created_at) FILTER(WHERE event_name='public_profile_enabled') public_enabled_at
  FROM analytics_events WHERE player_id IS NOT NULL
    AND event_name NOT IN ('custom_practice_started','custom_practice_completed') GROUP BY player_id
), ordered_games AS (
  SELECT player_id,played_at,row_number() OVER(PARTITION BY player_id ORDER BY played_at,id) ordinal
  FROM game_results g
  WHERE NOT EXISTS (SELECT 1 FROM draft_run_sessions s WHERE s.practice_filters IS NOT NULL
    AND s.player_id=g.player_id AND s.id=CASE WHEN g.client_result_id ~ '^draft-run:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}
), games AS (
  SELECT player_id,min(played_at) FILTER(WHERE ordinal=1) first_result_at,
    min(played_at) FILTER(WHERE ordinal=2) second_result_at,count(*) games
  FROM ordered_games GROUP BY player_id
)
SELECT v.player_id,v.first_visit_at,v.first_start_at,g.first_result_at,g.second_result_at,
  a.claimed_at,v.public_enabled_at,coalesce(g.games,0) games
FROM visits v LEFT JOIN games g USING(player_id) LEFT JOIN account_links a USING(player_id);
 THEN substring(g.client_result_id FROM 11)::uuid END)
), games AS (
  SELECT player_id,min(played_at) FILTER(WHERE ordinal=1) first_result_at,
    min(played_at) FILTER(WHERE ordinal=2) second_result_at,count(*) games
  FROM ordered_games GROUP BY player_id
)
SELECT v.player_id,v.first_visit_at,v.first_start_at,g.first_result_at,g.second_result_at,
  a.claimed_at,v.public_enabled_at,coalesce(g.games,0) games
FROM visits v LEFT JOIN games g USING(player_id) LEFT JOIN account_links a USING(player_id);
