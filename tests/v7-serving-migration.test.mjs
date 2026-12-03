// Issue #1863: migration 0089 copies four live serving functions and four
// corpus constraints. The copies must equal their current definitions with only
// the reviewed edits in scripts/v7-serving-migration.mjs, keep every v6
// threshold as a settings row, and admit exactly the v7 identities.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {derivedFunctions,functionText,DERIVED,derivedConstraints,constraintText,DERIVED_CONSTRAINTS,generatedSql} from '../scripts/v7-serving-migration.mjs';
import modelVersions from '../model-versions.json' with {type:'json'};
import {V7_COMPONENT_CARRY} from '../corpus-components.mjs';
import {servingPolicyRow,IMPLIED_SCORE_SERVING_POLICY_VERSION} from '../serving-quality.mjs';

const sql=fs.readFileSync('migrations/0089_v7_findability_serving_policies.sql','utf8');

test('0089 holds exactly the derived serving functions',()=>{
  const derived=derivedFunctions();
  assert.deepEqual(derived.map(f=>f.name),['pack1_register_readiness_key','pack1_build_serving_snapshot',
    'pack1_serving_snapshot_matches_current','pack1_select_serving_run_v1']);
  for(const f of derived)assert.equal(functionText(sql,f.name),f.text,f.name+' drifted from its generated copy');
});

test('0089 ends with exactly the generated SQL',()=>{
  assert.ok(sql.endsWith(generatedSql()+'\n'),'regenerate with node scripts/v7-serving-migration.mjs');
});

test('0089 holds exactly the derived v7 constraints, 0069 pattern',()=>{
  const derived=derivedConstraints();
  assert.deepEqual(derived.map(c=>c.name),['corpus_components_model_version_check','corpus_components_version_model_check',
    'draft_run_source_evidence_required','draft_run_v7_model_identity']);
  for(const c of derived) {
    assert.equal(constraintText(sql,c.name),c.text,c.name+' drifted from its generated copy');
    assert.match(c.text,/NOT VALID;$/,'retained rows are not rescanned');
  }
  const v7=modelVersions.v7,[,components,evidence,identity]=derived.map(c=>c.text);
  for(const component of Object.values(V7_COMPONENT_CARRY)) {
    assert.ok(components.includes(`'${component}'`),component);
    assert.ok(evidence.includes(`corpus_version='${component}'`),component);
  }
  assert.ok(components.includes(`AND model_version='${v7.model_version}'\n  AND parent_version='${v7.corpus_version}')`));
  assert.ok(evidence.includes(`AND payload->>'parent_corpus_version'='${v7.corpus_version}'`));
  assert.ok(identity.includes(`corpus_version <> '${v7.corpus_version}' OR\n (payload->>'model_version'='${v7.model_version}') IS TRUE`));
  // Earlier clauses are kept byte for byte: the derived text only adds.
  const source=fs.readFileSync('migrations/0069_v6_colour_components.sql','utf8');
  for(const [name] of DERIVED_CONSTRAINTS.slice(0,3)) {
    const before=constraintText(source,name).split('\n'),after=constraintText(sql,name).split('\n');
    assert.ok(before.every(line=>after.includes(line)||/strong-player-colour-stage-v6'\)\) NOT VALID;$/.test(line)),name);
  }
});

test('the sources are the latest definitions of each function and constraint',()=>{
  const ordered=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8')).ordered.filter(n=>n<'0089');
  for(const [name,source] of DERIVED_CONSTRAINTS)
    assert.equal(ordered.filter(file=>fs.readFileSync('migrations/'+file,'utf8').includes(`ADD CONSTRAINT ${name}`)).at(-1),source,name);
  for(const [name,source] of DERIVED) {
    const defining=ordered.filter(file=>{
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
