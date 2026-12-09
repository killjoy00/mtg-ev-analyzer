-- Read-only lexical and card-strength evidence. Bind an inventory batch ID
-- and the cards object from that set's matching card-strength table.
WITH strengths AS MATERIALIZED (
  SELECT key AS name,(value->>0)::double precision AS points
  FROM jsonb_each(:'strength_cards'::jsonb)
), relevant AS MATERIALIZED (
  SELECT i.source_draft_hash,i.pick_number,p.payload
  FROM draft_run_player_daily_batches b
  JOIN draft_run_player_daily_predictions c ON c.batch_id=b.id
  JOIN draft_run_serving_inventory i
    ON i.snapshot_id=b.snapshot_id AND i.set_id=b.set_id AND i.puzzle_id=c.puzzle_id COLLATE "C"
  JOIN draft_run_verified_puzzles p ON p.puzzle_id=c.puzzle_id
  JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=c.puzzle_id AND f.feature_version='stakes-v1'
  WHERE b.id=:'batch_id'::bigint AND b.completed_at IS NOT NULL AND c.round>=4
    AND i.pick_number=c.round+CASE WHEN b.set_id='powered-cube' THEN 1 ELSE 0 END
    AND (b.set_id='powered-cube' OR (f.trophy_in_main_deck IS TRUE AND
      (p.pick_number<5 OR f.trophy_is_land IS FALSE)))
    AND f.credible_count>=2 AND (c.slot IN ('normal','split','hard') OR c.trophy>=.65 AND c.score>=.80)
    AND p.payload->'prior_picks' IS NOT NULL
), tagged AS (
  SELECT DISTINCT left(md5(p.source_draft_hash),12)||':'||p.pick_number AS decision
  FROM relevant p
  CROSS JOIN LATERAL (
    SELECT colour,n FROM (
      SELECT left(pips,1) colour,count(*) n,
        lead(count(*),1,0) OVER(ORDER BY count(*) DESC,left(pips,1)) AS rival,
        row_number() OVER(ORDER BY count(*) DESC,left(pips,1)) AS rank
      FROM jsonb_array_elements(p.payload->'prior_picks') pool(card)
      CROSS JOIN LATERAL (
        SELECT regexp_replace(pool.card->>'mana_cost','[^WUBRG]','','g') AS pips
      ) mana
      WHERE (pool.card->>'mana_cost') !~ '[/]'
        AND mana.pips ~ '^(W+|U+|B+|R+|G+)$'
      GROUP BY left(pips,1)
    ) ranked WHERE rank=1 AND n>=3 AND n-rival>=2 OFFSET 0
  ) lane
  CROSS JOIN LATERAL (
    WITH choices AS (
      SELECT card->>'name' AS name,card->>'id' AS id,card->>'mana_cost' AS cost,
        (card->>'model_probability')::double precision AS support
      FROM jsonb_array_elements(p.payload->'candidates') pack(card)
    ), mono AS (
      SELECT c.*,left(m.pips,1) AS colour,st.points,
        max(c.support) OVER() AS leader
      FROM choices c LEFT JOIN strengths st USING(name)
      CROSS JOIN LATERAL(
        SELECT regexp_replace(c.cost,'[^WUBRG]','','g') AS pips
      ) m
    )
    SELECT 1 AS evidence
    FROM mono a JOIN mono z ON z.id<>a.id
    WHERE a.id=p.payload->>'historical_pick_id'
      AND a.support>=.35*a.leader AND z.support>=.35*z.leader
      AND a.cost !~ '[/]' AND z.cost !~ '[/]'
      AND regexp_replace(a.cost,'[^WUBRG]','','g') ~ '^(W+|U+|B+|R+|G+)$'
      AND regexp_replace(z.cost,'[^WUBRG]','','g') ~ '^(W+|U+|B+|R+|G+)$'
      AND ((a.colour=lane.colour AND z.colour<>lane.colour AND z.points-a.points>=.75)
        OR (z.colour=lane.colour AND a.colour<>lane.colour AND a.points-z.points>=.75))
    LIMIT 1
  ) evidence
)
SELECT COALESCE(jsonb_object_agg(decision,'power-versus-fit'),'{}'::jsonb) AS tags
FROM tagged;
