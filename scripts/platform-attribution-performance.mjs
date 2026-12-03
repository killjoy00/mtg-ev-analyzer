// Feature-specific, paired backend regression rehearsal for #1897.
// No changes to the independent launch capacity policy, gateway, or production.
// Same fresh production clone, same seeded score histories, two disjoint
// synthetic cohorts per arm, baseline before the reviewed additive migration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomBytes,randomUUID} from 'node:crypto';
import {verifyPreviewDatabase} from './edge-control.mjs';
import {metadata} from './launch-distributed-control.mjs';
import {quantiles} from './launch-distributed-core.mjs';
import {gameDateKey} from '../game-date.mjs';

export const POLICY=Object.freeze({
  waves:2,players:25,warmup_players:5,maximum_application_requests:2400,maximum_sql_requests:20000,
  maximum_response_bytes:96*1024*1024,maximum_elapsed_ms:10*60*1000,
  // Predeclared material-regression tolerances, not capacity/SLA certification.
  p50_relative:.15,p50_floor_ms:50,p95_relative:.20,p95_floor_ms:100,
});
const ROUTES=['daily_status','daily_start','practice_start','view','pick','finish','leaderboard','practice_sets','event'];
const SHA=/^[0-9a-f]{40}$/;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function compareArms(baseline,candidate) {
  const reasons=[],routes={};
  if(baseline?.arm!=='baseline'||candidate?.arm!=='candidate'||!SHA.test(baseline?.sha||'')||
    !SHA.test(candidate?.sha||'')||baseline.sha===candidate.sha||baseline.branch!==candidate.branch||
    baseline.game_day!==candidate.game_day||!baseline.passed||!candidate.passed||
    baseline.fixture_sha!==candidate.fixture_sha||baseline.fixture_sha!==candidate.sha||
    baseline.compute?.max_cu!==2||candidate.compute?.max_cu!==2||
    baseline.waves!==POLICY.waves||candidate.waves!==POLICY.waves)reasons.push('incomparable_or_failed_arms');
  for(const route of ROUTES) {
    const b=baseline?.routes?.[route],c=candidate?.routes?.[route];
    if(!b||!c||!Number.isInteger(b.samples)||b.samples<25||b.samples!==c.samples||
       !['p50_ms','p95_ms','p99_ms'].every(k=>Number.isFinite(b[k])&&b[k]>=0&&Number.isFinite(c[k])&&c[k]>=0)){
      reasons.push(route+'_sample_or_metric_mismatch');continue;
    }
    const p50_limit=b.p50_ms+Math.max(POLICY.p50_floor_ms,b.p50_ms*POLICY.p50_relative);
    const p95_limit=b.p95_ms+Math.max(POLICY.p95_floor_ms,b.p95_ms*POLICY.p95_relative);
    const passed=c.p50_ms<=p50_limit&&c.p95_ms<=p95_limit;
    routes[route]={baseline:b,candidate:c,delta_p50_ms:c.p50_ms-b.p50_ms,delta_p95_ms:c.p95_ms-b.p95_ms,p50_limit,p95_limit,passed};
    if(!passed)reasons.push(route+'_material_regression');
  }
  return {schema:1,baseline_sha:baseline?.sha,candidate_sha:candidate?.sha,policy:POLICY,routes,reasons,
    passed:reasons.length===0,scope:'paired backend handler + real isolated Neon SQL transport, not gateway, browser or distributed capacity certification'};
}

export function restrictedSqlFetch(connection,{fetcher=fetch,onRequest=()=>{}}={}) {
  const url=new URL(connection),parts=url.hostname.split('.');parts[0]='api';
  const endpoint='https://'+parts.join('.')+'/sql';
  return async(input,options={})=>{
    const headers=new Headers(options.headers);
    if(input!==endpoint||options.method!=='POST'||headers.get('Neon-Connection-String')!==connection)
      throw Error('non_isolated_network_call');
    onRequest();
    return fetcher(input,{...options,redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(30000),...(options.signal?[options.signal]:[])])});
  };
}

async function arm(mode,source,sha,out) {
  assert.ok(['baseline','candidate'].includes(mode)&&SHA.test(sha||''),'invalid_arm');
  const connection=process.env.DATABASE_URL,branch=process.env.PREVIEW_BRANCH;
  await verifyPreviewDatabase({branch,created:process.env.PREVIEW_CREATED,connection,apiKey:process.env.NEON_API_KEY});
  const {endpoints}=await metadata('/branches/'+branch+'/endpoints');
  const endpoint=endpoints.find(e=>e.branch_id===branch&&e.type==='read_write'&&e.host===new URL(connection).hostname);
  assert.equal(Number(endpoint?.autoscaling_limit_max_cu),2,'fixed_compute_ceiling');
  assert.equal(Number(endpoint?.suspend_timeout_seconds??endpoint?.suspend_timeout),300,'bounded_suspend');
  const fixture=JSON.parse(fs.readFileSync(process.env.LOAD_FIXTURE_FILE,'utf8'));
  assert.equal(fixture.branch,branch,'fixture_branch');assert.equal(fixture.sha,process.env.GITHUB_SHA,'fixture_revision');
  assert.ok(fixture.users.length>=175&&fixture.sets.length>=1,'fixture_population');
  assert.equal(mode==='candidate',sha===process.env.GITHUB_SHA,'exact_runtime_revision');
  const day=gameDateKey(),begin=Date.now(),secret=randomBytes(32).toString('hex');
  const productionProof=process.env.PLATFORM_COMPARE_PRODUCTION_PROOF==='true';
  const proofHeader=productionProof?'x-pack1-attribution-proof':'x-pack1-ingress-secret';
  const report={arm:mode,sha,fixture_sha:fixture.sha,branch,game_day:day,compute:{max_cu:2},waves:0,routes:{},passed:false,requests:0,sql_requests:0,response_bytes:0,failures:[]};
  const samples=Object.fromEntries(ROUTES.map(r=>[r,[]])),save=()=>fs.writeFileSync(out,JSON.stringify(report,null,2));
  const originalFetch=globalThis.fetch,log=console.log,errorLog=console.error;
  let stopped=false;
  const checkBudget=()=>{assert.ok(!stopped,'arm_stopped');assert.ok(Date.now()-begin<=POLICY.maximum_elapsed_ms,'elapsed_ceiling');};
  // Drain outstanding synthetic requests before restoring the restricted
  // transport. Stop scheduling new operations after the first failed actor.
  async function group(values,action){
    const settled=await Promise.allSettled(values.map(async value=>{
      try{return await action(value);}catch(e){stopped=true;throw e;}
    }));
    const failed=settled.find(r=>r.status==='rejected');
    if(failed)throw failed.reason;
    return settled.map(r=>r.value);
  }
  try {
    // Remove control-plane credentials before importing either application.
    delete process.env.NEON_API_KEY;
    if(productionProof){
      delete process.env.PACK1_REQUIRE_INGRESS;
      delete process.env.PACK1_INGRESS_SECRET;
      process.env.PACK1_ATTRIBUTION_SECRET=secret;
    } else {
      process.env.PACK1_REQUIRE_INGRESS='1';
      process.env.PACK1_INGRESS_SECRET=secret;
    }
    process.env.PACK1_RELEASE_COMMIT=sha;process.env.PACK1_CAPACITY_DIAGNOSTICS='1';
    globalThis.fetch=restrictedSqlFetch(connection,{fetcher:originalFetch,onRequest:()=>{
      checkBudget();assert.ok(++report.sql_requests<=POLICY.maximum_sql_requests,'sql_request_ceiling');
    }});
    // Never emit application logs, private fixture identities, headers or SQL.
    console.log=()=>{};console.error=()=>{};
    const load=file=>import(pathToFileURL(path.resolve(source,file)).href);
    const [draft,growth,runtime,current]=await Promise.all([
      load('worker/draft-run-function.mjs'),load('worker/growth-function.js'),load('draft-run.mjs'),import('../draft-run.mjs')]);
    assert.equal(runtime.DRAFT_RUN_CORPUS_VERSION,current.DRAFT_RUN_CORPUS_VERSION,'corpus_revision_differs');
    assert.equal(runtime.DRAFT_RUN_SCORING_VERSION,current.DRAFT_RUN_SCORING_VERSION,'scoring_revision_differs');
    for(const app of [draft.default,growth.default]) {
      const response=await app.fetch(new Request('https://packone.pro/health?quick=1',{headers:{[proofHeader]:secret}}));
      assert.equal(response.status,200,'runtime_health');assert.equal((await response.json()).release_commit,sha,'runtime_release_marker');
    }
    async function call(actor,app,label,route,body,record) {
      checkBudget();assert.ok(++report.requests<=POLICY.maximum_application_requests,'request_ceiling');
      const headers={'content-type':'application/json','origin':'https://packone.pro',[proofHeader]:secret,'x-pack1-attribution-platform':'web'};
      if(actor.token)headers.authorization='Bearer '+actor.token;
      if(actor.cookies)headers.cookie=actor.cookies;
      if(actor.csrf)headers['x-pack1-csrf']=actor.csrf;
      if(route==='/v1/runs'&&body?.daily!==true)headers['x-idempotency-key']=randomUUID();
      const request=new Request('https://packone.pro'+route,{method:body===undefined?'GET':'POST',headers,
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
      const started=performance.now(),response=await app.fetch(request),text=await response.text(),ms=performance.now()-started;
      report.response_bytes+=Buffer.byteLength(text);assert.ok(report.response_bytes<=POLICY.maximum_response_bytes,'byte_ceiling');
      if(!response.ok){report.failures.push({route:label,status:response.status});throw Error('application_response_failure');}
      if(record&&samples[label])samples[label].push(Math.round(ms*100)/100);
      return JSON.parse(text);
    }
    const d=(actor,label,route,body,record)=>call(actor,draft.default,label,route,body,record);
    const g=(actor,label,route,body,record)=>call(actor,growth.default,label,route,body,record);
    async function wave(n,offset,record) {
      const actors=await group(Array.from({length:n},(_,i)=>i),async i=>{
        const user=fixture.users[offset+i],signed=i%2===0,actor={i,signed};
        if(signed){actor.token=user.token;actor.csrf=user.csrf;actor.cookies='__Host-pack1_player='+user.token+'; __Host-pack1_account='+user.account+'; __Secure-pack1_csrf='+user.csrf;}
        else {
          const guest=await g(actor,'guest_session','/v1/session',{displayName:'QA Attribution comparison'},false);
          assert.match(guest.token||'',/^p1_[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/,'guest_token');
          actor.token=guest.token;actor.cookies='__Host-pack1_player='+guest.token;
        }
        return actor;
      });
      async function status(actor){const data=await d(actor,'daily_status','/v1/daily-status',undefined,record);assert.equal(data.day,day,'daily_status_date');assert.equal(data.player.claimed,actor.signed,'daily_status_identity');}
      async function play(actor,body) {
        let run=await d(actor,body.daily?'daily_start':'practice_start','/v1/runs',body,record);
        assert.equal(run.run_length,8,'run_length');assert.equal(Boolean(run.day),Boolean(body.daily),'daily_identity');
        if(body.daily)assert.equal(run.leaderboard_eligible,actor.signed,'ranking_eligibility');
        for(let round=0;round<8;round++){
          const puzzleId=run.current.puzzle_id,viewId=randomUUID(),think=3000+((actor.i*719+round*313)%5000);
          assert.equal((await d(actor,'view','/v1/runs/'+run.id+'/view',{revision:run.revision,puzzleId,viewId},record)).ok,true,'view_acknowledgement');
          await sleep(think);
          run=await d(actor,round===7?'finish':'pick','/v1/runs/'+run.id+'/pick',{revision:run.revision,round,puzzleId,cardId:run.current.candidates[0].id,viewId,activeMs:think},record);
          assert.equal(run.complete,round===7,'completion_flag');
        }
        assert.equal(run.score,Math.round(run.answers.reduce((sum,a)=>sum+a.score,0)/8),'score_parity');
      }
      // Fixed mixed lifecycle; two identical bursts per wave, no rolling
      // absolute threshold, no time-dependent hold iteration counts.
      await group(actors,status);
      await group(actors,async actor=>{
        await sleep(actor.i*100);
        const environment=['mixed','powered-cube','latest'][actor.i%3];
        await play(actor,{daily:true,environment,qa:true});
        const board=await d(actor,'leaderboard','/v1/leaderboard?environment='+environment+'&period=daily',undefined,record);
        assert.ok(Array.isArray(board.rows),'leaderboard_rows');
        const event=await g(actor,'event','/v1/events',{events:[{name:'page_view',props:{}}]},record);
        assert.equal(event.accepted,1,'existing_event_accepted');
      });
      await group(actors,status);
      await group(actors.filter(a=>a.signed),async actor=>{
        const sets=await d(actor,'practice_sets','/v1/practice-sets',undefined,record);assert.ok(Array.isArray(sets.sets),'practice_sets');
        await play(actor,{environment:actor.i%4===0?'mixed':'powered-cube',qa:true});
      });
      await group(actors,status);
    }
    const offset=mode==='baseline'?0:100;
    await wave(POLICY.warmup_players,offset,false);
    for(let w=0;w<POLICY.waves;w++){await wave(POLICY.players,offset+10+w*POLICY.players,true);report.waves++;}
    assert.equal(gameDateKey(),day,'crossed_daily_boundary');
    report.passed=true;
  } catch(e) {
    report.failure=e?.code==='ERR_ASSERTION'?'correctness_or_resource_gate':'application_or_transport';
    // Only a reviewed fixed label, never an assertion value, ID or response.
    if(/^[a-z_]{1,64}$/.test(e?.message||''))report.reason=e.message;
  } finally {
    globalThis.fetch=originalFetch;console.log=log;console.error=errorLog;
    report.routes=Object.fromEntries(ROUTES.map(route=>[route,quantiles(samples[route])]));
    report.elapsed_ms=Date.now()-begin;save();log(JSON.stringify(report));
  }
  if(!report.passed)process.exitCode=1;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,source,sha,out]=process.argv.slice(2);
  try{
    if(mode==='compare'){
      const result=compareArms(JSON.parse(fs.readFileSync(source,'utf8')),JSON.parse(fs.readFileSync(sha,'utf8')));
      fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(!result.passed)process.exitCode=1;
    }else await arm(mode,source,sha,out);
  }catch{console.error('Paired feature regression preflight failed; no production mutation allowed.');process.exitCode=1;}
}
