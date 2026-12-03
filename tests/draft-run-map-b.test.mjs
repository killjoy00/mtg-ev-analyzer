import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  DRAFT_RUN_SCORING_VERSION,
  DRAFT_RUN_REPLAY_SCORING_VERSIONS,
  DRAFT_RUN_SCORING_V3_LINEAR_PROFILE,
  DRAFT_RUN_SCORING_V4_PROFILE,
  DRAFT_RUN_MAP_B_TAU,
  DRAFT_RUN_MAP_B_CORPORA,
  gradeDraftRunPickForVersion,
  mapBAward,
  V6_CORPUS_VERSION,
  replayScoringProfilesForVersion,
} from '../draft-run.mjs';
import {V7_DECLARED} from './support/v7-rollout-fixture.mjs';

test('Map B exponents are the frozen v7 config values',()=>{
  const config=JSON.parse(readFileSync('research/POOL-AWARE-V7-JOINT-CONFIG.json','utf8'));
  assert.equal(DRAFT_RUN_MAP_B_TAU.regular,config.map_b.tau_regular);
  assert.equal(DRAFT_RUN_MAP_B_TAU['powered-cube'],config.map_b.tau_powered_cube);
});

test('v4 is a replayable profile and is not current before the v7 corpus switch',()=>{
  // v4 is current exactly when the current corpus is listed for Map B: the
  // generated v7 rollout commit switches both together.
  assert.equal(DRAFT_RUN_SCORING_VERSION===DRAFT_RUN_SCORING_V4_PROFILE,V7_DECLARED);
  if(!V7_DECLARED)assert.deepEqual([...DRAFT_RUN_MAP_B_CORPORA],[]);
  assert.ok(DRAFT_RUN_REPLAY_SCORING_VERSIONS.includes(DRAFT_RUN_SCORING_V4_PROFILE));
  assert.deepEqual(replayScoringProfilesForVersion(DRAFT_RUN_SCORING_V4_PROFILE),[DRAFT_RUN_SCORING_V4_PROFILE]);
  assert.ok(Object.isFrozen(DRAFT_RUN_MAP_B_CORPORA));
});

test('v4 awards exactly the v3 linear grade on corpora outside Map B',()=>{
  const puzzle={historical_pick_id:'d',corpus_version:V6_CORPUS_VERSION,set_id:'ktk',candidates:[
    {id:'a',name:'A',model_probability:.41},{id:'b',name:'B',model_probability:.27},
    {id:'c',name:'C',model_probability:.013},{id:'d',name:'D',model_probability:.0042},
  ]};
  assert.ok(!DRAFT_RUN_MAP_B_CORPORA.includes(puzzle.corpus_version));
  for(const card of puzzle.candidates) {
    const v3=gradeDraftRunPickForVersion(puzzle,card.id,DRAFT_RUN_SCORING_V3_LINEAR_PROFILE);
    const v4=gradeDraftRunPickForVersion(puzzle,card.id,DRAFT_RUN_SCORING_V4_PROFILE);
    assert.deepEqual(v4,v3);
  }
});

test('Map B award: 95 for the leader, 0 for no support, rising with support, Cube awards at least the regular grade',()=>{
  assert.equal(mapBAward(.3,.3,'ktk'),95);
  assert.equal(mapBAward(0,.3,'ktk'),0);
  assert.equal(mapBAward(.6,.3,'ktk'),95,'ratio is capped at one');
  let last=-1;
  for(let r=0;r<=1;r+=.001) {
    const g=mapBAward(r,1,'ktk');
    assert.ok(g>=last&&g<=95);
    last=g;
    assert.ok(mapBAward(r,1,'powered-cube')>=g,'Cube tau is larger, so its curve sits above the regular one');
  }
  // 1% of the leader's support: 1 point under v3 linear, about 6 under Map B.
  assert.equal(Math.round(95*.01),1);
  assert.equal(mapBAward(.01,1,'ktk'),6);
});
