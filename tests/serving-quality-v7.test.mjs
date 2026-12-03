// v7 serving policy (issue #1863, step 5): findability floor and four-card
// minimum as settings. Synthetic puzzles only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SERVING_POLICIES,SERVING_POLICY_VERSION,CURRENT_SERVING_POLICY,SERVING_QUALITY_SQL,
  IMPLIED_SCORE_SERVING_POLICY_VERSION,FINDABILITY_SERVING_POLICY_VERSION,MINIMUM_TROPHY_SUPPORT_RATIO,
  MINIMUM_IMPLIED_TROPHY_SCORE,RATING_FINDABILITY_COLUMN,
  servingPolicy,meetsServingQuality,servingQualitySql,servingPolicyRow,trophyFindability,
} from '../serving-quality.mjs';
import {DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_MAP_B_CORPORA} from '../draft-run.mjs';
import {V7_DECLARED} from './support/v7-rollout-fixture.mjs';

const v6=IMPLIED_SCORE_SERVING_POLICY_VERSION;

const v7=FINDABILITY_SERVING_POLICY_VERSION;
const pack=(trophy,count=5)=>({historical_pick_id:'t',candidates:[
  {id:'t',name:'T',model_probability:trophy},
  ...Array.from({length:count-1},(_,i)=>({id:'c'+i,name:'C'+i,model_probability:(1-trophy)/(count-1)})),
]});

test('the current policy is the v6 implied-score policy until the v7 corpus is current',()=>{
  // The serving policy follows the corpus: the generated v7 rollout commit
  // changes both, and nothing else may change one without the other.
  assert.equal(SERVING_POLICY_VERSION===v7,DRAFT_RUN_MAP_B_CORPORA.includes(DRAFT_RUN_CORPUS_VERSION));
  // The v6 boundary ratio is a constant of the v6 rule in both states.
  assert.equal(MINIMUM_TROPHY_SUPPORT_RATIO,19.5/95);
  if(V7_DECLARED) {
    // The declared rollout state: findability serving, no implied-score floor.
    assert.equal(SERVING_POLICY_VERSION,v7);
    assert.equal(CURRENT_SERVING_POLICY,SERVING_POLICIES[v7]);
    assert.equal(SERVING_QUALITY_SQL,'r.findability >= 0.12::float8 AND p.candidate_count >= 4');
    assert.equal(MINIMUM_IMPLIED_TROPHY_SCORE,null);
    assert.equal(RATING_FINDABILITY_COLUMN,',r.findability');
    return;
  }
  assert.equal(SERVING_POLICY_VERSION,IMPLIED_SCORE_SERVING_POLICY_VERSION);
  assert.equal(CURRENT_SERVING_POLICY,SERVING_POLICIES[IMPLIED_SCORE_SERVING_POLICY_VERSION]);
  // v6 SQL, score and selected columns are byte-for-byte what they were.
  assert.equal(SERVING_QUALITY_SQL,`r.target_support_ratio >= ${(20-.5)/95}::float8`);
  assert.equal(MINIMUM_IMPLIED_TROPHY_SCORE,20);
  assert.equal(RATING_FINDABILITY_COLUMN,'');
});

test('policies are frozen settings records with the owner\'s provisional v7 values',()=>{
  for(const policy of Object.values(SERVING_POLICIES))assert.ok(Object.isFrozen(policy));
  assert.ok(Object.isFrozen(SERVING_POLICIES));
  const policy=servingPolicy(v7);
  assert.equal(policy.minimum_findability,.12);
  assert.equal(policy.minimum_candidates,4);
  assert.equal(policy.minimum_implied_trophy_score,null,'findability replaces the implied-score floor');
  assert.equal(policy.provisional,true);
  assert.throws(()=>servingPolicy('unknown-v1'),/Unknown serving policy/);
  assert.throws(()=>servingPolicy({...policy}),/Unknown serving policy/,'a copy is not a recorded policy');
});

test('findability floor: J trophy probability at least 12%, from payload or stored column',()=>{
  for(const [p,accepted] of [[.05,false],[.1199,false],[.12,true],[.3,true],[1,true]]) {
    assert.equal(meetsServingQuality(pack(p),v7),accepted,String(p));
    assert.equal(meetsServingQuality({findability:p,candidate_count:5},v7),accepted,'metadata '+p);
  }
  assert.equal(trophyFindability(pack(.25)),.25);
  for(const bad of [{},{findability:null,candidate_count:9},{findability:NaN,candidate_count:9},{findability:1.5,candidate_count:9},
    {historical_pick_id:'missing',candidates:pack(.5).candidates}])
    assert.equal(meetsServingQuality(bad,v7),false);
});

test('four-card minimum applies under the v7 policy, not under v6',()=>{
  assert.equal(meetsServingQuality(pack(.5,3),v7),false);
  assert.equal(meetsServingQuality(pack(.5,4),v7),true);
  assert.equal(meetsServingQuality({findability:.5,candidate_count:3},v7),false);
  assert.equal(meetsServingQuality({findability:.5},v7),false,'unknown count is not eligible');
  assert.equal(meetsServingQuality(pack(.5,3),v6),true,'v6 rule is unchanged');
});

test('the implied-score floor no longer applies under v7: a low ratio with high findability serves',()=>{
  // Trophy has 15% while the leader has 70%: ratio about 0.21 still serves,
  // and a 13% trophy beside a 75% leader (ratio 0.17) serves under v7 only.
  const puzzle={historical_pick_id:'t',candidates:[{id:'l',model_probability:.75},{id:'t',model_probability:.13},
    {id:'a',model_probability:.07},{id:'b',model_probability:.05}]};
  assert.equal(meetsServingQuality(puzzle,v6),false);
  assert.equal(meetsServingQuality(puzzle,v7),true);
  // Without an argument, the current policy decides.
  assert.equal(meetsServingQuality(puzzle),meetsServingQuality(puzzle,SERVING_POLICY_VERSION));
});

test('array callbacks keep the default policy',()=>{
  // Exactly one row serves under the current policy (v6 or v7), so an index
  // argument read as anything else would change the count.
  const rows=[V7_DECLARED?pack(.5,4):pack(.5,3),pack(.01)];
  assert.equal(rows.filter(row=>meetsServingQuality(row,SERVING_POLICY_VERSION)).length,1);
  assert.deepEqual(rows.filter(meetsServingQuality).length,1,'index argument is not a policy');
});

test('SQL predicate matches the JavaScript rule on both sides of every threshold',()=>{
  assert.equal(servingQualitySql(v7),'r.findability >= 0.12::float8 AND p.candidate_count >= 4');
  assert.equal(servingQualitySql(v7,{puzzle:'q',rating:'k'}),'k.findability >= 0.12::float8 AND q.candidate_count >= 4');
  assert.throws(()=>servingQualitySql(v7,{puzzle:'p; DROP'}),/Unsafe/);
  // A tiny evaluator for the generated predicate, compared at adjacent floats.
  const evaluate=(sql,row)=>sql.split(' AND ').every(part=>{
    const [, column, value]=part.match(/^[a-z]\.([a-z_]+) >= ([0-9.e-]+)/);
    return row[column]!=null&&Number(row[column])>=Number(value);
  });
  const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,.12);const bits=view.getBigUint64(0);
  for(let offset=-3n;offset<=3n;offset++)for(const count of [3,4,14]) {
    view.setBigUint64(0,bits+offset);const findability=view.getFloat64(0),row={findability,candidate_count:count};
    assert.equal(evaluate(servingQualitySql(v7),row),meetsServingQuality(row,v7));
  }
});

test('database settings rows carry the same values as the JavaScript policies',()=>{
  assert.deepEqual(servingPolicyRow(IMPLIED_SCORE_SERVING_POLICY_VERSION),{policy_version:IMPLIED_SCORE_SERVING_POLICY_VERSION,
    minimum_target_support_ratio:0.20526315789473684,minimum_findability:null,minimum_candidates:null});
  assert.deepEqual(servingPolicyRow(v7),{policy_version:v7,minimum_target_support_ratio:null,minimum_findability:.12,minimum_candidates:4});
});
