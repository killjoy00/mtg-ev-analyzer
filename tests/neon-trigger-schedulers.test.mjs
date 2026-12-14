import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {neonTriggerInvocationHeader,verifyNeonScheduleTrigger,zonedDateTime} from '../worker/neon-trigger.mjs';
import {NEON_PROJECT_ID,PRODUCTION_BRANCH,NEON_SCHEDULERS,GOOGLE_PLAY_SCHEDULERS,reconcileNeonSchedulers} from '../scripts/reconcile-neon-schedulers.mjs';
import {DAILY_REMINDER_CRON} from '../worker/daily-reminders.mjs';

function triggerRequest(invocationId='trigger-invocation') {
  return new Request('https://origin.test/internal',{
    method:'POST',
    headers:{'content-type':'application/json','x-neon-trigger-invocation-id':invocationId},
  });
}

function triggerBody({invocationId='trigger-invocation',name='pack1-daily-primary',scheduledAt='2041-06-15T07:07:00Z'}={}) {
  return {
    version:1,
    invocation_id:invocationId,
    trigger:{type:'schedule',id:'trigger-11111111-1111-4111-8111-111111111111',name},
    data:{scheduled_at:scheduledAt},
  };
}

test('Neon schedule trigger identity requires the edge-attested header and exact envelope',()=>{
  const request=triggerRequest();
  assert.equal(neonTriggerInvocationHeader(request),'trigger-invocation');
  const parsed=verifyNeonScheduleTrigger(request,triggerBody(),{names:new Set(['pack1-daily-primary'])});
  assert.equal(parsed.name,'pack1-daily-primary');
  assert.equal(parsed.scheduledAt,'2041-06-15T07:07:00Z');
  assert.equal(verifyNeonScheduleTrigger(new Request('https://origin.test/internal',{method:'POST'}),triggerBody()),null);
  assert.throws(
    ()=>verifyNeonScheduleTrigger(triggerRequest('different'),triggerBody(),{names:new Set(['pack1-daily-primary'])}),
    error=>error?.status===403,
  );
  assert.throws(
    ()=>verifyNeonScheduleTrigger(request,triggerBody({name:'unexpected'}),{names:new Set(['pack1-daily-primary'])}),
    error=>error?.status===403,
  );
});

test('paired UTC Daily trigger hours resolve exactly once at Pacific midnight across DST',()=>{
  assert.deepEqual(zonedDateTime('2041-06-15T07:07:00Z','America/Los_Angeles'),{date:'2041-06-15',hour:0,minute:7});
  assert.deepEqual(zonedDateTime('2041-06-15T08:07:00Z','America/Los_Angeles'),{date:'2041-06-15',hour:1,minute:7});
  assert.deepEqual(zonedDateTime('2041-01-15T08:07:00Z','America/Los_Angeles'),{date:'2041-01-15',hour:0,minute:7});
  assert.deepEqual(zonedDateTime('2041-01-15T07:07:00Z','America/Los_Angeles'),{date:'2041-01-14',hour:23,minute:7});
});

test('production scheduler definitions are narrow, UTC and point only at reviewed internal routes',()=>{
  assert.equal(NEON_PROJECT_ID,'patient-shadow-91417882');
  assert.equal(PRODUCTION_BRANCH,'br-orange-feather-ayps8kep');
  assert.deepEqual(NEON_SCHEDULERS.map(row=>({
    name:row.name,
    slug:row.function_slug,
    path:row.function_path,
    cron:row.schedule.cron,
  })),[
    {name:'pack1-daily-prebuild',slug:'draftrunapi',path:'/internal/daily-generation',cron:'7 6,7 * * *'},
    {name:'pack1-daily-prebuild-retry',slug:'draftrunapi',path:'/internal/daily-generation',cron:'37 6,7 * * *'},
    {name:'pack1-daily-primary',slug:'draftrunapi',path:'/internal/daily-generation',cron:'7 7,8 * * *'},
    {name:'pack1-daily-retry',slug:'draftrunapi',path:'/internal/daily-generation',cron:'37 7,8 * * *'},
    {name:'pack1-account-deletion-maintenance',slug:'pack1growth',path:'/internal/account-deletion-maintenance',cron:'9,19,29,39,49,59 * * * *'},
    {name:'pack1-daily-social-dispatch',slug:'pack1growth',path:'/internal/daily-social-dispatch',cron:'10,20,40 14,15 * * *'},
    {name:'pack1-daily-reminders',slug:'pack1growth',path:'/internal/daily-reminders',cron:DAILY_REMINDER_CRON},
    {name:'pack1-results-email',slug:'pack1growth',path:'/internal/results-email',cron:'*/10 * * * *'},
    {name:'pack1-site-monitor',slug:'pack1growth',path:'/internal/site-monitor',cron:'1,6,11,16,21,26,31,36,41,46,51,56 * * * *'},
  ]);
});

test('scheduler reconciliation prepares every definition disabled before enabling and preserves unrelated triggers',async()=>{
  const calls=[];
  const existing={
    type:'schedule',
    trigger_id:'trigger-existing',
    function_slug:'draftrunapi',
    name:'pack1-daily-primary',
    function_path:'/old',
    schedule:{cron:'0 0 * * *'},
    enabled:false,
    inherited:false,
  };
  const fetcher=async(url,options={})=>{
    calls.push({url:String(url),method:options.method||'GET',body:options.body?JSON.parse(options.body):null});
    if((options.method||'GET')==='GET')return Response.json({triggers:[existing,{name:'unrelated-trigger',type:'schedule'}]});
    const body=JSON.parse(options.body);
    const id=String(url).includes('/trigger-')?String(url).split('/').at(-1):body.name==='pack1-daily-primary'?'trigger-existing':'trigger-'+body.name;
    const trigger={...body,trigger_id:id,inherited:false,next_run_at:'2041-01-01T00:00:00.000000Z'};
    return Response.json({trigger},{status:(options.method||'GET')==='POST'?201:200});
  };
  const result=await reconcileNeonSchedulers({enabled:true,apiKey:'napi_'+'x'.repeat(40),fetcher});
  assert.equal(result.enabled,true);
  assert.equal(result.results.length,NEON_SCHEDULERS.length);
  assert.equal(calls.filter(call=>call.method==='POST').length,NEON_SCHEDULERS.length-1);
  assert.equal(calls.filter(call=>call.method==='PATCH').length,NEON_SCHEDULERS.length+1);
  const mutations=calls.filter(call=>call.method!=='GET');
  assert.deepEqual(mutations.slice(0,NEON_SCHEDULERS.length).map(call=>call.body.enabled),NEON_SCHEDULERS.map(()=>false));
  assert.deepEqual(mutations.slice(NEON_SCHEDULERS.length).map(call=>call.body.enabled),NEON_SCHEDULERS.map(()=>true));
  assert.equal(calls.some(call=>JSON.stringify(call.body||{}).includes('unrelated-trigger')),false);
});

test('scheduler activation rolls every prepared trigger back to disabled when an enable fails',async()=>{
  const calls=[];let enableCount=0;
  const fetcher=async(url,options={})=>{
    const method=options.method||'GET',body=options.body?JSON.parse(options.body):null;
    calls.push({url:String(url),method,body});
    if(method==='GET')return Response.json({triggers:[]});
    if(body.enabled===true&&++enableCount===2)return Response.json({error:'fixture'},{status:500});
    const id=String(url).includes('/trigger-')?String(url).split('/').at(-1):'trigger-'+body.name;
    return Response.json({trigger:{...body,trigger_id:id,inherited:false}},{status:method==='POST'?201:200});
  };
  await assert.rejects(
    reconcileNeonSchedulers({enabled:true,apiKey:'napi_'+'x'.repeat(40),fetcher}),
    /Neon trigger control failed/,
  );
  const afterFailure=calls.slice(calls.findIndex(call=>call.body?.enabled===true)+2);
  assert.equal(afterFailure.length,NEON_SCHEDULERS.length);
  assert.ok(afterFailure.every(call=>call.method==='PATCH'&&call.body.enabled===false));
});

test('scheduler release is manual-only and verifies a deployed reviewed main ancestor before enable',()=>{
  const flow=fs.readFileSync('.github/workflows/neon-scheduler-release.yml','utf8');
  assert.match(flow,/workflow_dispatch:/);
  assert.doesNotMatch(flow,/^\s*schedule:/m);
  assert.match(flow,/NEON_API_KEY/);
  assert.match(flow,/RELEASE_COMMIT/);
  assert.match(flow,/git merge-base --is-ancestor "\$RELEASE_COMMIT" origin\/main/);
  assert.match(flow,/git cat-file -e "\$RELEASE_COMMIT\^\{commit\}"/);
  assert.match(flow,/grep -F "pack1-daily-prebuild" worker\/daily-generation-trigger\.mjs/);
  assert.match(flow,/grep -F "pack1-daily-primary" worker\/daily-generation-trigger\.mjs/);
  assert.match(flow,/grep -F "pack1-account-deletion-maintenance"/);
  assert.match(flow,/br-orange-feather-ayps8kep-draftrunapi/);
  assert.match(flow,/br-orange-feather-ayps8kep-pack1growth/);
  assert.match(flow,/release_commit/);
  assert.match(flow,/reconcile-neon-schedulers\.mjs "\$ACTION"/);
});

test('billing scheduler inventory is explicit, minute-level and independent of core triggers',async()=>{
  assert.deepEqual(GOOGLE_PLAY_SCHEDULERS.map(s=>[s.name,s.function_slug,s.function_path,s.schedule.cron]),[
    ['pack1-google-play-fast','pack1growth','/internal/google-play-maintenance','* * * * *'],
    ['pack1-google-play-discovery','pack1growth','/internal/google-play-maintenance','2,7,12,17,22,27,32,37,42,47,52,57 * * * *'],
  ]);
  const calls=[];
  const fetcher=async(url,opts)=>{
    const method=opts.method,body=opts.body?JSON.parse(opts.body):null;calls.push({method,body});
    if(method==='GET')return Response.json({triggers:[{...NEON_SCHEDULERS[0],type:'schedule',trigger_id:'core',enabled:true}]});
    return Response.json({trigger:{...body,trigger_id:'fixture-'+body.name,inherited:false}});
  };
  const result=await reconcileNeonSchedulers({scope:'google-play',enabled:false,apiKey:'napi_'+'x'.repeat(40),fetcher});
  assert.equal(result.enabled,false);
  assert.equal(result.results.length,2);
  assert.deepEqual(calls.slice(1).map(c=>c.body.name),GOOGLE_PLAY_SCHEDULERS.map(s=>s.name));
  assert.ok(calls.slice(1).every(c=>c.body.enabled===false));
  await assert.rejects(reconcileNeonSchedulers({scope:'unexpected',enabled:true,fetcher:()=>assert.fail('No external request')}),/Unknown scheduler scope/);
});
test('billing enable is manual, main-only, exact-deployed-revision gated and does not enable checkout',()=>{
  const flow=fs.readFileSync('.github/workflows/google-play-scheduler-release.yml','utf8');
  assert.match(flow,/workflow_dispatch:/);
  assert.doesNotMatch(flow,/^\s*schedule:/m);
  assert.match(flow,/github\.ref == 'refs\/heads\/main'/);
  assert.match(flow,/git merge-base --is-ancestor/);
  assert.match(flow,/release_commit/);
  assert.match(flow,/google_play_maintenance_configured/);
  assert.match(flow,/reconcile-neon-schedulers\.mjs "\$ACTION" google-play/);
  assert.doesNotMatch(flow,/PACK1_GOOGLE_PLAY_CHECKOUT_ACTIVE/);
});
