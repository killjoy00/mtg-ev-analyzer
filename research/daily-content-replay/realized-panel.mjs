import {DAY_CHOICE_SQL} from '../../scripts/packone-player-difficulty-day-choice-panel.mjs';

// Reuse the #1986 canonical puzzle matching, QA/admin exclusions, first
// encounters and frozen Map B grading. Return puzzle/day aggregates only.
export function realizedDifficultyPanelSQL(end='2026-12-09'){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(end))throw Error('Expected an ISO date');
  const marker='), outcomes AS (';
  const i=DAY_CHOICE_SQL.indexOf(marker);
  if(i===-1)throw Error('Could not locate the graded answer cells');
  const prefix=DAY_CHOICE_SQL.slice(0,i+1)
    .replace("s.day BETWEEN '2026-09-16' AND '2026-12-05'","s.day BETWEEN '2026-09-16' AND $1::date")
    .replace("day >= '2026-09-16' AND day < '2026-12-06'","day >= '2026-09-16' AND day <= $1::date");
  return {values:[end],text:prefix+`
, profiles AS MATERIALIZED (
 SELECT u.vid,u.set_id,u.pick_number,u.eligible,
   dense_rank() OVER(ORDER BY u.set_id,u.source_draft_hash)::int source,
   (SELECT jsonb_agg(jsonb_build_array((a.c->>'model_probability')::float8,a.c->>'rarity',
     a.c->>'mana_cost',a.c->>'type_line',a.c->>'id'=u.payload->>'historical_pick_id') ORDER BY a.ord)
    FROM jsonb_array_elements(u.payload->'candidates') WITH ORDINALITY a(c,ord)) cards,
   (SELECT jsonb_agg(a.c->>'id' ORDER BY a.ord)
    FROM jsonb_array_elements(u.payload->'candidates') WITH ORDINALITY a(c,ord)) card_ids,
   (SELECT jsonb_agg(x->>'mana_cost' ORDER BY o)
    FROM jsonb_array_elements(coalesce(u.payload->'prior_picks','[]'::jsonb)) WITH ORDINALITY y(x,o)) pool,
   f.trophy_in_main_deck,f.trophy_is_land,
   EXISTS(SELECT 1 FROM draft_run_serving_inventory p WHERE p.snapshot_id=(SELECT max(id) FROM draft_run_serving_snapshots) AND p.puzzle_id=u.vid COLLATE "C") AS current_inventory
 FROM uniq u
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=u.vid AND f.feature_version='stakes-v1'
), choice_totals AS MATERIALIZED (
 SELECT vid,environment,day,jsonb_object_agg(selected_id,n) AS choices
 FROM counts GROUP BY vid,environment,day
), numbered AS (
 SELECT row_number() OVER(ORDER BY z.day,z.environment,p.vid) AS ordinal,
   jsonb_build_array(p.set_id,p.pick_number,p.source,p.eligible,p.cards,p.pool,
     p.trophy_in_main_deck,p.trophy_is_land,p.current_inventory,z.environment,z.day::text,z.n,z.tm,z.earned,z.bad,
     (SELECT jsonb_agg(coalesce((totals.choices->>c.id)::int,0) ORDER BY c.ord)
      FROM jsonb_array_elements_text(p.card_ids) WITH ORDINALITY c(id,ord))) AS cell
 FROM profiles p JOIN cells z USING(vid)
 JOIN choice_totals totals USING(vid,environment,day)
 WHERE p.pick_number BETWEEN (CASE WHEN p.set_id='powered-cube' THEN 2 ELSE 1 END)
   AND (CASE WHEN p.set_id='powered-cube' THEN 9 ELSE 8 END)
)
SELECT (ordinal-1)/40 AS bin,jsonb_agg(cell ORDER BY ordinal) AS cells
FROM numbered GROUP BY 1 ORDER BY 1`};
}
