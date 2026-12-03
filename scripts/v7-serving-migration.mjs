// Issue #1863, v7 serving (step 5). Derives migration 0089's function bodies
// from their current definitions with an explicit, reviewable list of edits:
// every serving-quality literal becomes a lookup of draft_run_serving_policies,
// so thresholds are settings rows and the current v6 policy keeps exactly its
// literal (0.20526315789473684). tests/v7-serving-migration.test.mjs regenerates
// the functions and requires 0089 to equal them, so the copies cannot drift.
//   node scripts/v7-serving-migration.mjs           print the derived functions
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const V6_FLOOR="r.target_support_ratio>=0.20526315789473684::float8";
const predicate=row=>`(${row}.minimum_target_support_ratio IS NULL OR r.target_support_ratio>=${row}.minimum_target_support_ratio)
        AND (${row}.minimum_findability IS NULL OR r.findability>=${row}.minimum_findability)
        AND (${row}.minimum_candidates IS NULL OR p.candidate_count>=${row}.minimum_candidates)`;

// [function name, source migration, [[old, new, expected count], ...]]
export const DERIVED=[
  ['pack1_register_readiness_key','0043_corpus_activation_readiness.sql',[
    ["IF p_schema<>'serving-cache-v1' OR p_difficulty<>'support-ratio-v1' OR p_policy<>'trophy-implied-score-20-v1' THEN",
     "IF p_schema<>'serving-cache-v1' OR p_difficulty<>'support-ratio-v1'\n  OR NOT EXISTS(SELECT 1 FROM draft_run_serving_policies WHERE policy_version=p_policy) THEN",1],
  ]],
  ['pack1_build_serving_snapshot','0070_v6_bridge_baseline_membership.sql',[
    ["DECLARE\n  input_revision bigint;","DECLARE\n  serving_policy draft_run_serving_policies%ROWTYPE;\n  input_revision bigint;",1],
    ["  IF p_difficulty<>'support-ratio-v1' OR p_policy_version<>'trophy-implied-score-20-v1' THEN",
     "  SELECT * INTO serving_policy FROM draft_run_serving_policies WHERE policy_version=p_policy_version;\n  IF p_difficulty<>'support-ratio-v1' OR serving_policy.policy_version IS NULL THEN",1],
    [V6_FLOOR,predicate('serving_policy'),1],
  ]],
  ['pack1_serving_snapshot_matches_current','0070_v6_bridge_baseline_membership.sql',[
    ["WITH active_parent_sets AS MATERIALIZED (",
     "WITH serving_policy AS MATERIALIZED (\n  SELECT * FROM draft_run_serving_policies WHERE policy_version=p_policy\n), active_parent_sets AS MATERIALIZED (",1],
    ["  FROM draft_run_verified_puzzles p\n  JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=p_difficulty\n",
     "  FROM draft_run_verified_puzzles p\n  JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=p_difficulty\n  CROSS JOIN serving_policy sp\n",1],
    [V6_FLOOR,predicate('sp'),1],
    ["SELECT EXISTS(SELECT 1 FROM stored)\n","SELECT EXISTS(SELECT 1 FROM stored) AND EXISTS(SELECT 1 FROM serving_policy)\n",1],
  ]],
  ['pack1_select_serving_run_v1','0051_exact_pick_draw_index.sql',[
    ["DECLARE\n  snapshot_row draft_run_serving_snapshots%ROWTYPE;",
     "DECLARE\n  serving_policy draft_run_serving_policies%ROWTYPE;\n  snapshot_row draft_run_serving_snapshots%ROWTYPE;",1],
    ["  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','snapshot_unavailable','draws_used',0); END IF;\n",
     "  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','snapshot_unavailable','draws_used',0); END IF;\n"+
     "  SELECT * INTO serving_policy FROM draft_run_serving_policies WHERE policy_version=p_policy_version;\n"+
     "  IF serving_policy.policy_version IS NULL THEN RETURN jsonb_build_object('ok',false,'error','snapshot_unavailable','draws_used',0); END IF;\n",1],
    ["r.target_support_ratio,r.band,\n        p.puzzle_id selected_id","r.target_support_ratio,r.band,r.findability,\n        p.puzzle_id selected_id",1],
    [V6_FLOOR,predicate('serving_policy'),2],
  ]],
];

export function functionText(sql,name) {
  const start=sql.lastIndexOf(`CREATE OR REPLACE FUNCTION ${name}(`)>=0?sql.lastIndexOf(`CREATE OR REPLACE FUNCTION ${name}(`):sql.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if(start<0)throw Error('Missing function '+name);
  const tag=sql.slice(start).match(/AS (\$[a-z]*\$)/)[1];
  const open=sql.indexOf(tag,start),close=sql.indexOf(tag+';',open+tag.length);
  if(open<0||close<0)throw Error('Unterminated function '+name);
  return sql.slice(start,close+tag.length+1);
}
export function derivedFunctions(root='.') {
  return DERIVED.map(([name,file,edits])=>{
    let text=functionText(fs.readFileSync(path.join(root,'migrations',file),'utf8'),name);
    for(const [from,to,count] of edits) {
      const found=text.split(from).length-1;
      if(found!==count)throw Error(`${name}: expected ${count} of ${JSON.stringify(from.slice(0,60))}, found ${found}`);
      text=text.split(from).join(to);
    }
    if(text.includes('0.20526315789473684')||text.includes("'trophy-implied-score-20-v1'"))throw Error(name+': a serving literal remains');
    return {name,source:file,text};
  });
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  console.log(derivedFunctions().map(f=>`-- Derived from ${f.source}.\n${f.text}`).join('\n\n'));
}
