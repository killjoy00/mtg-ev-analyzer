// Read-only inventory snapshot for issue #1975. Encrypt before leaving the runner.
import {corpusMembership} from '../worker/corpus-components.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_QUALITY_SQL} from '../serving-quality.mjs';
import {SELECTION_FEATURE_VERSION} from '../puzzle-selection.mjs';

const parent=DRAFT_RUN_CORPUS_VERSION;
const sets=`SELECT p.set_id,p.release_date::text,p.set_name,p.status,p.regular_run
  FROM draft_run_environment_policy p JOIN corpus_set_versions v ON v.set_id=p.set_id
  WHERE v.corpus_version=%s AND p.status='Live' AND p.regular_run
  AND p.release_date IS NOT NULL ORDER BY p.set_id`;
const rows=`SELECT p.puzzle_id,p.corpus_version,p.source_draft_hash,p.pick_number,
  coalesce(p.payload->>'source_event_type','PremierDraft') AS event,
  p.payload->>'model_version' AS model,p.payload->>'historical_pick_id' AS answer,
  (SELECT jsonb_agg(jsonb_build_array(c->>'id',c->>'name',c->'model_probability') ORDER BY ord)
    FROM jsonb_array_elements(p.payload->'candidates') WITH ORDINALITY AS t(c,ord)) AS candidates,
  r.band,r.rating,r.findability,f.puzzle_id IS NOT NULL AS feature,
  f.trophy_in_main_deck AS deck,f.trophy_is_land AS land,
  f.trophy_strength_margin AS margin,f.trophy_off_colour AS off_colour,
  f.strength_version IS NOT NULL AS strength_version,f.trophy_card_id,
  r.target_support_ratio AS ratio
  FROM draft_run_verified_puzzles p
  JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='${V7_DIFFICULTY_VERSION}'
  LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='${SELECTION_FEATURE_VERSION}'
  WHERE (${corpusMembership({serving:true}).replaceAll('$1', "'"+parent+"'")})
  AND p.set_id=%s AND p.pack_number=1 AND p.pick_number BETWEEN 1 AND 10
  AND p.interesting AND ${SERVING_QUALITY_SQL}
  AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
    WHERE m.puzzle_id=p.puzzle_id AND q.removed)
  AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id
    AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
  ORDER BY p.puzzle_id COLLATE "C"`;
const history=`SELECT s.day::text,s.environment,p.set_id,p.source_draft_hash,p.pick_number,
  r.band,f.trophy_card_id,s.selection_rule,s.difficulty_version
  FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) AS z(puzzle_id)
  JOIN draft_run_verified_puzzles p ON p.puzzle_id=z.puzzle_id
  LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id
    AND r.difficulty_version=CASE WHEN s.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s.difficulty_version END
  LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='${SELECTION_FEATURE_VERSION}'
  WHERE s.day BETWEEN %s::date-28 AND %s::date ORDER BY s.day,s.environment`;

process.stdout.write(JSON.stringify({parent,sets,rows,history}));
