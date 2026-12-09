-- Version-pinned, read-only replay export. Direct each batch to a private text file.
WITH x AS MATERIALIZED (
 SELECT c.puzzle_id,c.round,c.slot,c.trophy,c.score,i.source_draft_hash,r.findability,
 f.trophy_card_id,f.trophy_strength_margin as margin,f.trophy_off_colour as off,
 f.credible_count, r.target_support_ratio
 FROM draft_run_player_daily_batches b
 JOIN draft_run_player_daily_predictions c ON c.batch_id=b.id
 JOIN draft_run_serving_inventory i ON i.snapshot_id=b.snapshot_id AND i.puzzle_id=c.puzzle_id COLLATE "C" AND i.set_id=b.set_id
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=c.puzzle_id AND r.difficulty_version='gameplay-risk-v1'
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=c.puzzle_id AND f.feature_version='stakes-v1'
 WHERE b.id = :'batch_id'::bigint AND b.snapshot_id=:'snapshot_id'::bigint AND b.completed_at IS NOT NULL
 AND i.pick_number=c.round+CASE WHEN b.set_id='powered-cube' THEN 1 ELSE 0 END
 AND (b.set_id='powered-cube' OR ((i.pick_number<4 OR f.trophy_in_main_deck IS TRUE) AND (i.pick_number<5 OR f.trophy_is_land IS FALSE)))
 AND (c.slot IN ('easy','hard','split','normal') OR c.trophy>=.64 AND c.score>=.8)
), encoded AS (
 SELECT puzzle_id,
        concat(left(md5(source_draft_hash),12),coalesce(left(md5(trophy_card_id),8),'--------'),
          round::text,left(slot,1),encode(float8send(trophy),'hex'),encode(float8send(score),'hex'),
          encode(float8send(findability),'hex'),coalesce(encode(int2send(round(margin*100)::int2),'hex'),'----'),
          CASE WHEN off IS NULL THEN 'u' WHEN off THEN '1' ELSE '0' END,
          coalesce(credible_count::text,'u'),
          CASE WHEN target_support_ratio>=1 AND margin>=0 AND (round<3 OR off IS FALSE) THEN '1' ELSE '0' END) line
 FROM x
)
SELECT line FROM encoded ORDER BY puzzle_id COLLATE "C";
