import {DRAFT_RUN_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION,SUPPORT_RATIO_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
// Issue #1863: the suite must pass both in the committed state and in the
// declared v7 rollout state (`node scripts/v7-corpus.mjs declare`). This file
// checks the v7 fixtures and runs the rollout-bound suites a second time with
// the declared modules (tests/support/v7-declared-state.mjs), so CI covers the
// declared state without a generated commit. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import * as draftRun from '../draft-run.mjs';
import {trophyFindability,meetsServingQuality,FINDABILITY_SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {v7PuzzleId} from '../scripts/v7-corpus.mjs';
import {V7_DECLARED,V7_PARENT_CORPUS_VERSION,v7FixtureCorpus,v7FixtureRecord,currentCorpusPuzzle,currentCorpusPuzzles,servingMetadata} from './support/v7-rollout-fixture.mjs';
import {DEFAULT_DECLARED_VERSION} from './support/v7-declared-state.mjs';
import {V7_COMPONENT_CARRY} from '../corpus-components.mjs';

// Suites that read the current corpus, scoring or serving policy. Each must pass
// in both states. v7-corpus-build.test.mjs is not listed: it reads
// draft-run.mjs as text, and builds its own declared modules.
export const ROLLOUT_BOUND_SUITES=Object.freeze([
  'corpus-components.test.mjs','corpus-health-evidence.test.mjs','custom-opening.test.mjs','draft-run-corpus.test.mjs',
  'draft-run-difficulty.test.mjs','draft-run-map-b.test.mjs','eight-pick-policy.test.mjs','serving-quality-v7.test.mjs',
  'serving-quality.test.mjs','trophy-import-auth.test.mjs','v5-leaderboard.test.mjs',
]);
const parents=JSON.parse(gunzipSync(fs.readFileSync(new URL('./fixtures/draft-run/ktk.json.gz',import.meta.url)))).slice(0,40);

test('the declaration switches the difficulty version together with the v7 serving policy',()=>{
  assert.equal(V7_DECLARED,draftRun.DRAFT_RUN_MAP_B_CORPORA.includes(draftRun.DRAFT_RUN_CORPUS_VERSION));
  assert.equal(DRAFT_RUN_DIFFICULTY_VERSION,V7_DECLARED?V7_DIFFICULTY_VERSION:SUPPORT_RATIO_DIFFICULTY_VERSION);
  if(V7_DECLARED) {
    assert.equal(draftRun.DRAFT_RUN_SCORING_VERSION,draftRun.DRAFT_RUN_SCORING_V4_PROFILE);
    assert.notEqual(draftRun.DRAFT_RUN_CORPUS_VERSION,V7_PARENT_CORPUS_VERSION);
  } else {
    assert.deepEqual([...draftRun.DRAFT_RUN_MAP_B_CORPORA],[]);
    assert.equal(draftRun.DRAFT_RUN_CORPUS_VERSION,V7_PARENT_CORPUS_VERSION);
  }
});

test('v7 displays plain J probabilities (exponent 1.0) in either state',()=>{
  // Owner decision 2026-12-04 (serving rules, section 4): v7 must not inherit
  // 1.75 from its "-colour-stage-" name. v6 and earlier keep their exponents.
  for(const version of draftRun.V7_DISPLAY_CORPORA)assert.equal(draftRun.supportSharpening(version),1,version);
  assert.deepEqual([...draftRun.V7_DISPLAY_CORPORA],[draftRun.V7_CORPUS_VERSION,...Object.values(V7_COMPONENT_CARRY)]);
  assert.equal(draftRun.supportSharpening(draftRun.V6_CORPUS_VERSION),1.75);
  for(const v6 of Object.keys(V7_COMPONENT_CARRY))assert.equal(draftRun.supportSharpening(v6),1.75,v6);
  assert.equal(draftRun.SUPPORT_SHARPENING,V7_DECLARED?1:1.75);
  // The preload declares the release name, which the v7 rule matches.
  assert.equal(DEFAULT_DECLARED_VERSION,draftRun.V7_CORPUS_VERSION);
});

test('v7 fixtures are the release builder\'s output for synthetic score records',()=>{
  const version=draftRun.V7_CORPUS_VERSION;
  const built=v7FixtureCorpus(parents,{version});
  assert.equal(built.length,parents.length);
  for(const [i,p] of built.entries()) {
    const parent=parents[i],record=v7FixtureRecord(parent,version);
    assert.equal(p.puzzle_id,v7PuzzleId(version,parent.puzzle_id));
    assert.notEqual(p.puzzle_id,parent.puzzle_id);
    assert.equal(p.corpus_version,version);
    assert.equal(p.model_version,draftRun.V7_CONTEXT_MODEL_VERSION);
    assert.equal(p.source_puzzle_id,parent.puzzle_id);
    assert.equal(p.source_corpus_version,V7_PARENT_CORPUS_VERSION);
    assert.ok(Math.abs(p.candidates.reduce((n,c)=>n+c.model_probability,0)-1)<=1e-9);
    assert.deepEqual(p.candidates.map(c=>c.model_probability),record.probability);
    assert.equal(trophyFindability(p),record.findability);
    // Everything except the probabilities is the parent's.
    assert.deepEqual(p.candidates.map(({model_probability,...c})=>c),parent.candidates.map(({model_probability,...c})=>c));
    assert.deepEqual(p.prior_picks,parent.prior_picks);
  }
});

test('current puzzles are the checked-in ones until the declaration, then their v7 builds',()=>{
  const current=currentCorpusPuzzles(parents);
  for(const [i,p] of current.entries()) {
    assert.equal(p.corpus_version,draftRun.DRAFT_RUN_CORPUS_VERSION);
    assert.equal(draftRun.validateDraftRunPuzzle(p),true);
    assert.deepEqual(currentCorpusPuzzle(parents[i]),p);
    if(!V7_DECLARED)assert.equal(p,parents[i]);
  }
  // Synthetic serving rows carry both policies' inputs.
  const row=servingMetadata({target_support_ratio:1,candidate_count:5});
  assert.equal(meetsServingQuality(row),true);
  assert.equal(meetsServingQuality(row,FINDABILITY_SERVING_POLICY_VERSION),true);
});

test('the rollout-bound suites pass with the declared v7 modules',()=>{
  for(const suite of ROLLOUT_BOUND_SUITES)assert.ok(fs.existsSync(new URL(suite,import.meta.url)),suite);
  // The test runner starts one process per file; NODE_OPTIONS reaches each of them.
  // Without NODE_TEST_CONTEXT the child is a fresh run, not a nested one that skips its files.
  const {NODE_TEST_CONTEXT,...childEnvironment}=process.env;
  const preload=['./offline-network-guard.mjs','./support/v7-declared-state.mjs'].map(file=>`--import=${fileURLToPath(new URL(file,import.meta.url))}`);
  const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...ROLLOUT_BOUND_SUITES.map(name=>fileURLToPath(new URL(name,import.meta.url)))],
    {encoding:'utf8',timeout:120000,env:{...childEnvironment,NODE_OPTIONS:[process.env.NODE_OPTIONS||'',...preload].join(' ').trim(),PACK1_V7_DECLARED_VERSION:'',PACK1_V7_DECLARED_MARK:'1'}});
  const output=result.stdout+result.stderr;
  assert.equal(result.status,0,`declared-state run failed:\n${output.slice(-4000)}`);
  // The run really was declared: the preload marks each process it loads in.
  assert.match(output,/^# fail 0$/m);
  // (The runner reports each file process's own output line as an escaped diagnostic.)
  const marks=[...output.matchAll(/^# \\# v7 declared state: (.+)$/gm)].map(m=>m[1]);
  assert.deepEqual(marks,ROLLOUT_BOUND_SUITES.map(()=>DEFAULT_DECLARED_VERSION),output.slice(-2000));
});
