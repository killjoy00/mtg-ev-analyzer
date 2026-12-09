-- Recent published slates contain no player activity. Replay IDs stay private.
SELECT json_agg(rows) FROM (
SELECT to_char(s.day,'YYYY-MM-DD') AS day,s.environment,x.ord AS round,p.set_id,p.pick_number,
left(md5(p.source_draft_hash),12) AS src,left(md5(f.trophy_card_id),8) AS card,
CASE WHEN s.player_selection->>'strategy'='player' THEN s.player_selection->'rounds'->(x.ord::int-1)->>'served_slot'
 ELSE r.band END AS slot
 FROM draft_run_schedules s
 CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) WITH ORDINALITY x(id,ord)
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=x.id
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1'
 LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=CASE WHEN s.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s.difficulty_version END
 WHERE s.day BETWEEN :'history_start'::date AND :'history_end'::date ORDER BY s.day,s.environment,x.ord
) rows;
