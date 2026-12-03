import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {POLICY,compareArms,restrictedSqlFetch} from '../scripts/platform-attribution-performance.mjs';
const routes=['daily_status','daily_start','practice_start','view','pick','finish','leaderboard','practice_sets','event'];
function arms({p50=100,p95=2200}={}){
  const baseline={arm:'baseline',sha:'a'.repeat(40),fixture_sha:'b'.repeat(40),branch:'br-fixture',game_day:'2026-11-30',compute:{max_cu:2},waves:2,passed:true,routes:Object.fromEntries(routes.map(r=>[r,{samples:50,p50_ms:p50,p95_ms:p95,p99_ms:p95+100,max_ms:p95+100}]))};
  return [baseline,{...structuredClone(baseline),arm:'candidate',sha:'b'.repeat(40)}];
}
test('unchanged pre-existing slow reads do not fail feature regression or certify capacity',()=>{
  const [b,c]=arms();
  const result=compareArms(b,c);assert.equal(result.passed,true);
  assert.match(result.scope,/not gateway, browser or distributed capacity certification/);
  assert.equal(result.routes.daily_status.p95_limit,2640);
});
test('predeclared per-route median and tail thresholds reject material regression',()=>{
  const [b,c]=arms({p95:200});
  c.routes.finish.p95_ms=301;c.routes.view.p50_ms=151;
  const r=compareArms(b,c);assert.equal(r.passed,false);
  assert.ok(r.reasons.includes('finish_material_regression'));assert.ok(r.reasons.includes('view_material_regression'));
  c.routes.finish.p95_ms=300;c.routes.view.p50_ms=150;
  assert.equal(compareArms(b,c).passed,true);
});
test('different samples, sources, fixture provenance, date, missing routes and failed runs cannot pass',()=>{
  for(const mutate of [
    c=>{c.routes.pick.samples=49;},c=>{delete c.routes.daily_status;},c=>{c.routes.event.p95_ms=null;},
    c=>{c.passed=false;},c=>{c.game_day='2026-12-01';},c=>{c.branch='br-other';},c=>{c.fixture_sha='c'.repeat(40);},
    c=>{c.sha='a'.repeat(40);},c=>{c.waves=1;},c=>{c.compute.max_cu=8;}
  ]){const [b,c]=arms();mutate(c);assert.equal(compareArms(b,c).passed,false);}
});
test('runtime can reach only the exact independently verified Neon child SQL transport',async()=>{
  const connection='postgresql://pack1_owner:fixture@ep-child.c-5.us-east-2.aws.neon.tech/pack1?sslmode=require';
  const endpoint='https://api.c-5.us-east-2.aws.neon.tech/sql';
  let calls=0;
  const guarded=restrictedSqlFetch(connection,{fetcher:async(url,options)=>{calls++;assert.equal(url,endpoint);assert.equal(options.redirect,'error');assert.ok(options.signal);return Response.json({rows:[]});}});
  await guarded(endpoint,{method:'POST',headers:{'Neon-Connection-String':connection}});
  await assert.rejects(()=>guarded('https://api.packone.pro/draft/v1/runs',{method:'POST'}),/non_isolated_network_call/);
  await assert.rejects(()=>guarded(endpoint,{method:'POST',headers:{'Neon-Connection-String':connection.replace('ep-child','ep-parent')}}),/non_isolated_network_call/);
  await assert.rejects(()=>guarded(endpoint,{method:'GET',headers:{'Neon-Connection-String':connection}}),/non_isolated_network_call/);
  assert.equal(calls,1);
});
test('comparison uses owner-only exact request, bounded clone, and separate unconditional cleanup',()=>{
  const w=fs.readFileSync('.github/workflows/platform-attribution-performance.yml','utf8');
  assert.match(w,/github.event.pull_request.number == 1898/);
  assert.match(w,/github.actor == github.repository_owner/);
  assert.match(w,/CI_BRANCH_MAX_CU: '2'/);
  assert.match(w,/git merge-base --is-ancestor/);
  assert.match(w,/verifyPreviewDatabase/);
  assert.ok(w.indexOf('Measure exact deployed production backend')<w.indexOf('Apply reviewed additive release migration'));
  assert.ok(w.indexOf('Apply reviewed additive release migration')<w.indexOf('Measure exact integrated candidate'));
  assert.match(w,/if: always\(\) && steps.neon.outputs.created == 'true'/);
  assert.match(w,/disposable_branch_still_exists/);
  assert.equal(POLICY.players,25);assert.equal(POLICY.waves,2);
});
