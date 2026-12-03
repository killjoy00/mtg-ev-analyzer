// Issue #1863 step 5: migration 0089 copies four live serving functions. The
// copies must equal their current definitions with only the reviewed edits in
// scripts/v7-serving-migration.mjs, and keep every v6 threshold as a settings row.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {derivedFunctions,functionText,DERIVED} from '../scripts/v7-serving-migration.mjs';
import {servingPolicyRow,IMPLIED_SCORE_SERVING_POLICY_VERSION} from '../serving-quality.mjs';

const sql=fs.readFileSync('migrations/0089_v7_findability_serving_policies.sql','utf8');

test('0089 holds exactly the derived serving functions',()=>{
  const derived=derivedFunctions();
  assert.deepEqual(derived.map(f=>f.name),['pack1_register_readiness_key','pack1_build_serving_snapshot',
    'pack1_serving_snapshot_matches_current','pack1_select_serving_run_v1']);
  for(const f of derived)assert.equal(functionText(sql,f.name),f.text,f.name+' drifted from its generated copy');
});

test('the sources are the latest definitions of each function',()=>{
  const files=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8')).ordered.filter(n=>n<'0089');
  for(const [name,source] of DERIVED) {
    const defining=files.filter(file=>{
      const text=fs.readFileSync('migrations/'+file,'utf8');
      return text.includes(`FUNCTION ${name}(`)||text.includes(`FUNCTION public.${name}(`);
    });
    assert.equal(defining.at(-1),source,name);
  }
});

test('no serving literal remains outside the v6 settings row',()=>{
  const literal=String(servingPolicyRow(IMPLIED_SCORE_SERVING_POLICY_VERSION).minimum_target_support_ratio);
  assert.equal(sql.split(literal).length-1,1,'the ratio appears once, in the v6 settings row');
  assert.match(sql,new RegExp(`VALUES\\('${IMPLIED_SCORE_SERVING_POLICY_VERSION}',${literal.replace('.','\\.')}::float8\\)`));
  assert.doesNotMatch(sql,/trophy-findability/,'the v7 row is written by the approved release stage, not the migration');
});

test('0089 is additive: no data rewrite, drop of data, or backfill',()=>{
  assert.doesNotMatch(sql,/\bDELETE FROM draft_run_(verified_puzzles|puzzle_ratings|sessions|schedules)\b/i);
  assert.doesNotMatch(sql,/\bUPDATE draft_run_(verified_puzzles|puzzle_ratings|sessions|schedules)\b/i);
  assert.doesNotMatch(sql,/\bDROP (TABLE|COLUMN)\b/i);
  assert.match(sql,/ADD COLUMN IF NOT EXISTS findability double precision/);
});
