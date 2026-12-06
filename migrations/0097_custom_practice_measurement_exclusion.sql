-- Keep the existing measurement/review view contract; exclude filtered runs and their earlier encounters.
CREATE OR REPLACE VIEW draft_run_measurements AS
SELECT o.*,s.player_id,s.environment,s.day,s.corpus_version,s.scoring_version,s.difficulty_version,s.selection_version,
  CASE WHEN s.day IS NOT NULL THEN 'daily' WHEN s.challenge_id IS NOT NULL THEN 'challenge' ELSE 'practice' END run_type,
  jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) run_complete,
  s.measurement_qa OR p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)' is_qa,
  v.set_id,v.pick_number,r.rating,r.band,r.target_support_ratio<0.2 model_disagreement,
  o.outcome IS NULL AND jsonb_array_length(s.answers)<jsonb_array_length(s.puzzle_ids) AND greatest(o.last_seen_at,s.updated_at)<now()-interval '24 hours' likely_abandoned,
  NOT EXISTS (
    SELECT 1 FROM draft_run_decision_observations prior JOIN draft_run_sessions ps ON ps.id=prior.session_id
    WHERE ps.practice_filters IS NULL AND prior.observed AND prior.puzzle_id=o.puzzle_id AND ps.player_id=s.player_id
      AND (prior.first_seen_at,prior.session_id,prior.revision)<(o.first_seen_at,o.session_id,o.revision)
  ) AND NOT EXISTS (
    SELECT 1 FROM draft_run_sessions old WHERE old.practice_filters IS NULL AND old.player_id=s.player_id AND old.id<>s.id AND old.created_at<s.created_at
      AND old.answers @> jsonb_build_array(jsonb_build_object('puzzle',jsonb_build_object('puzzle_id',o.puzzle_id)))
  ) first_encounter
FROM draft_run_decision_observations o
JOIN draft_run_sessions s ON s.id=o.session_id
JOIN players p ON p.id=s.player_id
JOIN draft_run_verified_puzzles v ON v.puzzle_id=o.puzzle_id
LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=o.puzzle_id AND r.difficulty_version=s.difficulty_version
WHERE s.practice_filters IS NULL;
