-- #2018 preserve the measurement view shape and first-encounter history;
-- use private, immutable served receipts for all new-version exposures.
-- Keep the existing measurement/review view contract; exclude filtered runs from the measured population, not prior exposure.
CREATE OR REPLACE VIEW draft_run_measurements AS
SELECT o.*,s.player_id,s.environment,s.day,s.corpus_version,s.scoring_version,s.difficulty_version,s.selection_version,
  CASE WHEN s.day IS NOT NULL THEN 'daily' WHEN s.challenge_id IS NOT NULL THEN 'challenge' ELSE 'practice' END run_type,
  jsonb_array_length(s.answers)=jsonb_array_length(s.puzzle_ids) run_complete,
  s.measurement_qa OR p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)' is_qa,
  v.set_id,v.pick_number,CASE WHEN s.difficulty_version='player-practice-v1' THEN pr.rating ELSE r.rating END rating,
  CASE WHEN s.difficulty_version='player-practice-v1' THEN pr.band ELSE r.band END band,r.target_support_ratio<0.2 model_disagreement,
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
LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=o.puzzle_id AND r.difficulty_version=CASE WHEN s.difficulty_version='player-practice-v1' THEN 'gameplay-risk-v1' ELSE s.difficulty_version END
LEFT JOIN LATERAL (
  SELECT item.receipt->>'band' band,
    floor((CASE item.receipt->>'band' WHEN 'easy' THEN 0 WHEN 'medium' THEN 50 WHEN 'hard' THEN 80 END)
      +(CASE item.receipt->>'band' WHEN 'easy' THEN 49 WHEN 'medium' THEN 29 WHEN 'hard' THEN 20 END)
       *(1-((item.receipt->>'t')::float8+(item.receipt->>'s')::float8)/2)+0.5)::smallint rating
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.difficulty_anchors->(o.round-1)->'history')='array'
    THEN s.difficulty_anchors->(o.round-1)->'history' ELSE '[]'::jsonb END) item(receipt)
  WHERE s.difficulty_version='player-practice-v1' AND item.receipt->>'version'=s.difficulty_version
    AND item.receipt->>'puzzleId'=o.puzzle_id AND item.receipt->>'band' IN ('easy','medium','hard')
  LIMIT 1
) pr ON true
WHERE s.practice_filters IS NULL;

