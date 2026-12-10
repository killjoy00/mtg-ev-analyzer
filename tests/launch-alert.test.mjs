import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GATEWAY_MAX_PAGES,GATEWAY_PAGE_SIZE,MAX_CONTINUATION_DEPTH,evaluate,inspectGatewayCoverage,parseGatewayEvent,parseNeonUsage,probeGateway,queryEvents,routeAlert,scheduleCoverageContinuation,
} from '../scripts/launch-alert.mjs';
import {
  WINDOW_MS,coverageTarget,mergeCoverageState,parseCoverageState,renderCoverageState,
} from '../launch-monitoring.mjs';

const baseEvent=(overrides={})=>({id:crypto.randomUUID(),status:200,sample_rate:.1,duration_ms:100,quota_ms:5,release:'a'.repeat(40),...overrides});
const state=({floor,through,alerts={}}={})=>({version:1,coverage_floor:floor?new Date(floor).toISOString():null,covered_through:through?new Date(through).toISOString():null,alerted_windows:alerts,updated_at:null});

test('sample weights prevent treating fully retained errors as a raw error percentage',()=>{
 const success={status:200,sample_rate:.1,duration_ms:100,quota_ms:5,release:'a'.repeat(40)};
 const bad={...success,status:503,sample_rate:1};
 assert.equal(evaluate([...Array(100).fill(success),...Array(5).fill(bad)],{}).alerts.length,0);
 assert.ok(evaluate([...Array(10).fill(success),...Array(5).fill(bad)],{}).alerts.includes('gateway_5xx'));
 assert.ok(evaluate(Array(10).fill({...bad,status:429}),{}).alerts.includes('network_or_application_429'));
});

test('event parser drops identity and arbitrary strings',()=>{
 const e=parseGatewayEvent({$metadata:{id:'event'},source:{event:'gateway_request',status:200,sample_rate:.1,duration_ms:20,route:'/profile/secret',cookie:'secret',release:'a'.repeat(40)}});
 assert.equal(e.route,'other');assert.equal(e.cookie,undefined);
 assert.equal(parseGatewayEvent({source:{event:'different'}}),null);
});

test('usage aggregates billing periods with explicit units',()=>{
 const p={consumption:[{metrics:[{metric_name:'compute_unit_seconds',value:3600},{metric_name:'public_network_transfer_bytes',value:42}]}]};
 assert.deepEqual(parseNeonUsage({projects:[{project_id:'patient-shadow-91417882',periods:[p,p]}]}),{compute_cu_hours:2,egress_bytes:84});
 assert.throws(()=>parseNeonUsage({projects:[]}));
});

test('whole-project daily Neon usage is report-only while billing-period guards still alert',()=>{
 const summary=evaluate([],{compute_cu_hours:999,egress_bytes:999*1024**3,billing_period_compute_cu_hours:450,billing_period_egress_bytes:200_000_000_000});
 assert.equal(summary.alerts.includes('neon_compute_daily_usage'),false);
 assert.equal(summary.alerts.includes('neon_egress_daily_usage'),false);
 assert.ok(summary.alerts.includes('neon_compute_billing_period_usage'));
 assert.ok(summary.alerts.includes('neon_egress_billing_period_usage'));
 assert.equal(summary.usage.compute_cu_hours,999);
 assert.equal(summary.usage.egress_bytes,999*1024**3);
 const below=evaluate([],{billing_period_compute_cu_hours:199,billing_period_egress_bytes:199_999_999_999});
 assert.equal(below.alerts.includes('neon_egress_billing_period_usage'),false);
 const atLimit=evaluate([],{billing_period_compute_cu_hours:199,billing_period_egress_bytes:200_000_000_000});
 assert.ok(atLimit.alerts.includes('neon_egress_billing_period_usage'));
 const aboveOld=evaluate([],{billing_period_compute_cu_hours:199,billing_period_egress_bytes:51*1024**3});
 assert.equal(aboveOld.alerts.includes('neon_egress_billing_period_usage'),false);
});

test('compute billing warning uses the inclusive 450 CU-hour threshold only',()=>{
  for(const [cu,expected] of [[199,false],[200,false],[449.99,false],[450,true],[451,true]]) {
    const r=evaluate([],{compute_cu_hours:999,billing_period_compute_cu_hours:cu,billing_period_egress_bytes:0});
    assert.equal(r.alerts.includes('neon_compute_billing_period_usage'),expected);
  }
});

test('existing incident is deduplicated without comments',async()=>{
 let calls=0;const action=await routeAlert(async()=>{calls++;return Response.json([{title:'[launch alert] Production capacity needs attention (slow_requests)',number:9}]);},{GITHUB_REPOSITORY:'owner/repo',GITHUB_TOKEN:'token'},{alerts:['slow_requests']});
 assert.equal(action,'existing');assert.equal(calls,1);
});

test('an existing usage incident does not suppress a new service failure',async()=>{
 const writes=[];const fetcher=async(url,options)=>{
  if(options.method==='POST'){writes.push(JSON.parse(options.body));return Response.json({number:10});}
  return Response.json([{title:'[launch alert] Production capacity needs attention',body:'"neon_egress_billing_period_usage"',number:9}]);
 };
 assert.equal(await routeAlert(fetcher,{GITHUB_REPOSITORY:'owner/repo',GITHUB_TOKEN:'token'},{alerts:['neon_egress_billing_period_usage','gateway_5xx']}),'created');
 assert.equal(writes.length,1);assert.match(writes[0].title,/gateway_5xx/);
});

test('two-hour scheduling gap is caught up as short windows and finds a middle 5xx/429 burst',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),covered=target-2*60*60_000;
 const burstAt=covered+60*60_000,calls=[];
 const burst=[...Array.from({length:5},(_,i)=>baseEvent({id:'five-'+i,status:503,sample_rate:1})),...Array.from({length:10},(_,i)=>baseEvent({id:'limit-'+i,status:429,sample_rate:1}))];
 const result=await inspectGatewayCoverage({
  state:state({floor:covered-60*60_000,through:covered}),now,
  loadWindow:async(from,to)=>{calls.push([from,to]);return from<=burstAt&&burstAt<=to?burst:[];},
 });
 assert.equal(result.failed,null);
 assert.equal(result.unrecoverable,false);
 assert.equal(result.state.covered_through,new Date(target).toISOString());
 assert.ok(result.alerts.includes('gateway_5xx'));
 assert.ok(result.alerts.includes('network_or_application_429'));
 assert.ok(calls.length>=24);
 assert.ok(calls.every(([from,to])=>to-from===WINDOW_MS),'catch-up must preserve 15-minute alert windows');
});

test('partial catch-up failure advances only through the last completely inspected new window',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),covered=target-60*60_000,failEnd=covered+15*60_000;
 const calls=[];
 const result=await inspectGatewayCoverage({
  state:state({floor:covered-60*60_000,through:covered}),now,
  loadWindow:async(from,to)=>{calls.push(to);if(to===failEnd)throw Error('fixture interval unavailable');return [];},
 });
 assert.equal(result.failed.to,new Date(failEnd).toISOString());
 assert.equal(result.state.covered_through,new Date(covered+10*60_000).toISOString());
 assert.equal(calls.some(end=>end>failEnd),false,'no interval after the failure may be inspected or marked covered');
});

test('late-arriving events are detected by replay without moving an already-current watermark',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),burstAt=target-20*60_000;
 const burst=Array.from({length:10},(_,i)=>baseEvent({id:'late-'+i,status:429,sample_rate:1}));
 const result=await inspectGatewayCoverage({
  state:state({floor:target-2*60*60_000,through:target}),now,
  loadWindow:async(from,to)=>from<=burstAt&&burstAt<=to?burst:[],
 });
 assert.equal(result.plan.newEnds.length,0);
 assert.ok(result.plan.replayEnds.length>0);
 assert.ok(result.alerts.includes('network_or_application_429'));
 assert.equal(result.state.covered_through,new Date(target).toISOString());
});

test('recorded replay evidence never suppresses re-routing after a prior route failure',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),end=new Date(target).toISOString();
 const burst=Array.from({length:10},(_,i)=>baseEvent({id:'retry-'+i,status:429,sample_rate:1}));
 const result=await inspectGatewayCoverage({
  state:state({floor:target-2*60*60_000,through:target,alerts:{[end]:['network_or_application_429']}}),now,
  loadWindow:async(from,to)=>to===target?burst:[],
 });
 assert.ok(result.alerts.includes('network_or_application_429'));
});

test('gateway telemetry uses bounded cursor pages for dense same-timestamp events',async()=>{
 const row=id=>({$metadata:{id},timestamp:'2026-10-02T05:10:00.000Z',source:{event:'gateway_request',status:200,sample_rate:.1,duration_ms:20,route:'draft',release:'a'.repeat(40)}});
 const first=Array.from({length:GATEWAY_PAGE_SIZE},(_,i)=>row('dense-'+i)),calls=[];
 const fetcher=async(url,options)=>{
  const body=JSON.parse(options.body);calls.push(body);
  assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/'+('a'.repeat(32))+'/workers/observability/telemetry/query');
  assert.equal(body.limit,GATEWAY_PAGE_SIZE);assert.deepEqual(body.timeframe,{from:0,to:1000});
  assert.equal(body.parameters.filters[0].value,'pack1-gateway');assert.equal(body.parameters.filters[1].value,'gateway_request');
  return Response.json({result:{events:{events:calls.length===1?first:[row('dense-'+(GATEWAY_PAGE_SIZE-1)),row('dense-'+GATEWAY_PAGE_SIZE)]},statistics:{abr_level:1}}});
 };
 const events=await queryEvents(fetcher,'token','a'.repeat(32),0,1000);
 assert.equal(calls.length,2);assert.equal(calls[0].offset,undefined);
 assert.equal(calls[1].offset,'dense-'+(GATEWAY_PAGE_SIZE-1));assert.equal(calls[1].offsetDirection,'next');
 assert.equal(events.length,GATEWAY_PAGE_SIZE+1);
 assert.equal(new Set(events.map(event=>event.id)).size,GATEWAY_PAGE_SIZE+1);
});

test('duplicate telemetry IDs are counted once',async()=>{
 const row={$metadata:{id:'same'},source:{event:'gateway_request',status:503,sample_rate:1,duration_ms:20,route:'draft',release:'a'.repeat(40)}};
 const events=await queryEvents(async()=>Response.json({result:{events:{events:[row,row]},statistics:{abr_level:1}}}),'token','a'.repeat(32),0,1000);
 assert.equal(events.length,1);
 assert.equal(events[0].id,'same');
});

test('gateway telemetry pagination fails closed on stuck cursors and the page bound',async()=>{
 const row=id=>({$metadata:{id},source:{event:'gateway_request',status:200,sample_rate:.1,duration_ms:20,route:'draft',release:'a'.repeat(40)}});
 const stuck=Array.from({length:GATEWAY_PAGE_SIZE},(_,i)=>row('stuck-'+i));
 await assert.rejects(()=>queryEvents(async()=>Response.json({result:{events:{events:stuck},statistics:{abr_level:1}}}),'token','a'.repeat(32),0,1000),/Telemetry pagination stalled/);
 let calls=0;
 await assert.rejects(()=>queryEvents(async()=>{
  const page=calls++;
  return Response.json({result:{events:{events:Array.from({length:GATEWAY_PAGE_SIZE},(_,i)=>row('page-'+page+'-'+i))},statistics:{abr_level:1}}});
 },'token','a'.repeat(32),0,1000),/Telemetry query exceeded bounded page count/);
 assert.equal(calls,GATEWAY_MAX_PAGES);
});

test('overlapping stale state writers cannot regress coverage or erase alert-window dedupe',()=>{
 const newer=state({floor:Date.parse('2026-09-26T10:00:00Z'),through:Date.parse('2026-09-26T12:00:00Z'),alerts:{'2026-09-26T11:55:00.000Z':['gateway_5xx']}});
 const stale=state({floor:Date.parse('2026-09-26T10:00:00Z'),through:Date.parse('2026-09-26T11:30:00Z'),alerts:{'2026-09-26T11:25:00.000Z':['network_or_application_429']}});
 const merged=mergeCoverageState(newer,stale,{now:Date.parse('2026-09-26T12:01:00Z')});
 assert.equal(merged.covered_through,'2026-09-26T12:00:00.000Z');
 assert.deepEqual(merged.alerted_windows['2026-09-26T11:55:00.000Z'],['gateway_5xx']);
 assert.deepEqual(merged.alerted_windows['2026-09-26T11:25:00.000Z'],['network_or_application_429']);
});

test('retention expiry reports unrecoverable coverage and never advances or queries the missing interval',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),covered=target-4*24*60*60_000;let calls=0;
 const result=await inspectGatewayCoverage({
  state:state({floor:covered-60*60_000,through:covered}),now,
  loadWindow:async()=>{calls++;return [];},
 });
 assert.equal(result.unrecoverable,true);
 assert.equal(calls,0);
 assert.equal(result.state.covered_through,new Date(covered).toISOString());
});

test('first-run bootstrap inspects two hours of 15-minute windows and persists a stable floor',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),calls=[];
 const blank={version:1,coverage_floor:null,covered_through:null,alerted_windows:{},updated_at:null};
 const result=await inspectGatewayCoverage({state:blank,now,loadWindow:async(from,to)=>{calls.push([from,to]);return [];}});
 assert.equal(result.plan.bootstrap,true);
 assert.equal(result.plan.newEnds.length,22);
 assert.equal(result.state.covered_through,new Date(target).toISOString());
 assert.equal(result.state.coverage_floor,new Date(target-2*60*60_000).toISOString());
 assert.ok(calls.every(([from,to])=>to-from===WINDOW_MS));
});

test('coverage state round-trips only the sanitized machine marker',()=>{
 const original=state({floor:Date.parse('2026-09-26T10:00:00Z'),through:Date.parse('2026-09-26T12:00:00Z'),alerts:{'2026-09-26T11:55:00.000Z':['gateway_5xx']}});
 const body=renderCoverageState(original),parsed=parseCoverageState(body);
 assert.deepEqual(parsed.alerted_windows,original.alerted_windows);
 assert.equal(parsed.covered_through,original.covered_through);
 assert.doesNotMatch(body,/token|cookie|ip_address/i);
});

test('gap longer than 150 minutes drains in bounded passes without skipping windows',async()=>{
 const now=Date.parse('2026-09-26T14:02:00Z'),target=coverageTarget(now),covered=target-4*60*60_000;
 const calls=[];
 const first=await inspectGatewayCoverage({
  state:state({floor:covered-60*60_000,through:covered}),now,
  loadWindow:async(from,to)=>{calls.push([from,to]);return [];},
 });
 assert.equal(first.plan.newEnds.length,30);
 assert.equal(first.state.covered_through,new Date(covered+150*60_000).toISOString());
 assert.equal(first.remainingNewWindows,18);
 assert.ok(calls.every(([from,to])=>to-from===WINDOW_MS));
 const second=await inspectGatewayCoverage({
  state:first.state,now,loadWindow:async(from,to)=>{calls.push([from,to]);return [];},
 });
 assert.equal(second.failed,null);
 assert.equal(second.remainingNewWindows,0);
 assert.equal(second.state.covered_through,new Date(target).toISOString());
});

test('interrupted catch-up retries from the durable watermark and completes contiguously',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),covered=target-90*60_000;
 const failEnd=covered+20*60_000;let failedOnce=false;
 const first=await inspectGatewayCoverage({
  state:state({floor:covered-60*60_000,through:covered}),now,
  loadWindow:async(from,to)=>{
   if(to===failEnd&&!failedOnce){failedOnce=true;throw Error('transient retained-log failure');}
   return [];
  },
 });
 assert.equal(first.failed.to,new Date(failEnd).toISOString());
 assert.equal(first.state.covered_through,new Date(failEnd-5*60_000).toISOString());
 assert.ok(first.remainingNewWindows>0);
 const second=await inspectGatewayCoverage({
  state:first.state,now,loadWindow:async()=>[],
 });
 assert.equal(second.failed,null);
 assert.equal(second.remainingNewWindows,0);
 assert.equal(second.state.covered_through,new Date(target).toISOString());
});

test('bounded continuation dispatch increments depth and preserves the root run',async()=>{
 let request;
 const result=await scheduleCoverageContinuation(async(url,options)=>{
  request={url,options};
  return new Response(null,{status:204});
 },{
  GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer',GITHUB_TOKEN:'token',
  GITHUB_RUN_ID:'36271472063',PACK1_LAUNCH_CONTINUATION_DEPTH:'2',
  PACK1_LAUNCH_CONTINUATION_ROOT_RUN_ID:'36270000000',
 },{pending_windows:18,unrecoverable:false});
 assert.equal(result.status,'queued');
 assert.equal(result.depth,3);
 assert.equal(result.root_run_id,'36270000000');
 assert.match(request.url,/actions\/workflows\/launch-alert\.yml\/dispatches$/);
 assert.deepEqual(JSON.parse(request.options.body),{
  ref:'main',inputs:{continuation_depth:'3',continuation_root_run_id:'36270000000'},
 });
});

test('continuation failure is surfaced and depth cap prevents an unbounded retry chain',async()=>{
 await assert.rejects(()=>scheduleCoverageContinuation(async()=>new Response('{}',{status:503}),{
  GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer',GITHUB_TOKEN:'token',
  GITHUB_RUN_ID:'36271472063',PACK1_LAUNCH_CONTINUATION_DEPTH:'0',
 },{pending_windows:18,unrecoverable:false}),/telemetry HTTP 503/);
 let calls=0;
 const capped=await scheduleCoverageContinuation(async()=>{calls++;return new Response(null,{status:204});},{
  GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer',GITHUB_TOKEN:'token',
  GITHUB_RUN_ID:'36271472063',PACK1_LAUNCH_CONTINUATION_DEPTH:String(MAX_CONTINUATION_DEPTH),
 },{pending_windows:1,unrecoverable:false});
 assert.equal(capped.status,'limit_reached');
 assert.equal(calls,0);
});

test('delayed logs are detected by replay after a previously empty inspection',async()=>{
 const now=Date.parse('2026-09-26T12:32:00Z'),target=coverageTarget(now),burstAt=target-15*60_000;
 const current=state({floor:target-2*60*60_000,through:target});
 const empty=await inspectGatewayCoverage({state:current,now,loadWindow:async()=>[]});
 assert.equal(empty.alerts.length,0);
 const burst=Array.from({length:10},(_,i)=>baseEvent({id:'delayed-'+i,status:429,sample_rate:1}));
 const replay=await inspectGatewayCoverage({
  state:empty.state,now,loadWindow:async(from,to)=>from<=burstAt&&burstAt<=to?burst:[],
 });
 assert.ok(replay.alerts.includes('network_or_application_429'));
 assert.equal(replay.state.covered_through,new Date(target).toISOString());
});

test('recoverable coverage issue closes after catch-up recovery',async()=>{
 const calls=[];
 const fetcher=async(url,options={})=>{
  calls.push({url,options});
  if((options.method||'GET')==='GET')return Response.json([{
   title:'[launch alert] Production capacity needs attention (coverage_pending)',number:77,
  }]);
  assert.equal(options.method,'PATCH');
  assert.match(url,/\/issues\/77$/);
  assert.deepEqual(JSON.parse(options.body),{state:'closed',state_reason:'completed'});
  return Response.json({number:77,state:'closed'});
 };
 const action=await routeAlert(fetcher,{GITHUB_REPOSITORY:'owner/repo',GITHUB_TOKEN:'token'},{alerts:[],coverage:{state_persisted:true,pending_windows:0,continuation:{status:'not_needed'}}});
 assert.equal(action,'recovered');
 assert.equal(calls.length,2);
});

test('telemetry incident closes only after a clean fully caught-up run',async()=>{
 const calls=[];
 const fetcher=async(url,options={})=>{
  calls.push({url,options});
  if((options.method||'GET')==='GET')return Response.json([{
   title:'[launch alert] Production capacity needs attention (telemetry_unavailable)',number:88,
  }]);
  assert.equal(options.method,'PATCH');
  assert.match(url,/\/issues\/88$/);
  assert.deepEqual(JSON.parse(options.body),{state:'closed',state_reason:'completed'});
  return Response.json({number:88,state:'closed'});
 };
 const action=await routeAlert(fetcher,{GITHUB_REPOSITORY:'owner/repo',GITHUB_TOKEN:'token'},{
  alerts:[],errors:[],coverage:{
   state_persisted:true,pending_windows:0,failed_window:null,unrecoverable:false,
   continuation:{status:'not_needed'},
  },
 });
 assert.equal(action,'recovered');
 assert.equal(calls.length,2);
});

test('telemetry incident stays open until clean catch-up evidence exists',async()=>{
 const unsafeCoverage=[
  {state_persisted:false,pending_windows:0,failed_window:null,unrecoverable:false},
  {state_persisted:true,pending_windows:1,failed_window:null,unrecoverable:false},
  {state_persisted:true,pending_windows:0,failed_window:{error:'502'},unrecoverable:false},
  {state_persisted:true,pending_windows:0,failed_window:null,unrecoverable:true},
 ];
 for(const coverage of unsafeCoverage){
  let patches=0;
  const fetcher=async(_url,options={})=>{
   if((options.method||'GET')==='GET')return Response.json([{
    title:'[launch alert] Production capacity needs attention (telemetry_unavailable)',number:88,
   }]);
   if(options.method==='PATCH')patches++;
   return Response.json({number:88});
  };
  const action=await routeAlert(fetcher,{GITHUB_REPOSITORY:'owner/repo',GITHUB_TOKEN:'token'},{
   alerts:[],errors:[],coverage,
  });
  assert.equal(action,'none');
  assert.equal(patches,0);
 }
});

test('recoverable coverage issue stays open when coverage persistence is unavailable',async()=>{
 let patches=0;
 const fetcher=async(url,options={})=>{
  if((options.method||'GET')==='GET')return Response.json([{
   title:'[launch alert] Production capacity needs attention (coverage_pending)',number:77,
  }]);
  if(options.method==='PATCH')patches++;
  return Response.json({number:78});
 };
 const action=await routeAlert(fetcher,{GITHUB_REPOSITORY:'owner/repo',GITHUB_TOKEN:'token'},{
  alerts:['telemetry_unavailable'],coverage:{state_persisted:false,pending_windows:0},
 });
 assert.equal(action,'created');
 assert.equal(patches,0,'missing coverage evidence must not auto-close the pending incident');
});


const probeFetcher=responses=>{
 const calls=[];
 return {calls,fetcher:async url=>{
  calls.push(url);
  const next=responses.shift()??{status:200,body:{ok:true}};
  if(next instanceof Error)throw next;
  return new Response(JSON.stringify(next.body),{status:next.status});
 }};
};
test('gateway probe sends one request when production is healthy',async()=>{
 const {calls,fetcher}=probeFetcher([]),sleeps=[];
 assert.deepEqual(await probeGateway(fetcher,{sleep:async ms=>sleeps.push(ms)}),{status:200,ok:true,attempts:1});
 assert.deepEqual(calls,['https://api.packone.pro/draft/health?quick=1']);assert.deepEqual(sleeps,[]);
});
test('a single failed probe is retried once and does not alert',async()=>{
 const {fetcher}=probeFetcher([{status:503,body:{error:'Gateway unavailable.'}}]),sleeps=[];
 assert.deepEqual(await probeGateway(fetcher,{retryMs:5000,sleep:async ms=>sleeps.push(ms)}),{status:200,ok:true,attempts:2});
 assert.deepEqual(sleeps,[5000]);
});
test('a persistent outage fails the probe after two attempts',async()=>{
 const down={status:503,body:{error:'Gateway unavailable.'}};
 assert.deepEqual(await probeGateway(probeFetcher([down,down]).fetcher,{sleep:async()=>{}}),{status:503,ok:false,attempts:2});
 assert.deepEqual(await probeGateway(probeFetcher([new TypeError('fetch failed'),new TypeError('fetch failed')]).fetcher,{sleep:async()=>{}}),{status:0,ok:false,attempts:2,error:'network'});
 assert.deepEqual(await probeGateway(probeFetcher([{status:200,body:{ok:false}},{status:200,body:{ok:false}}]).fetcher,{sleep:async()=>{}}),{status:200,ok:false,attempts:2});
});

test('failed telemetry windows and unsaved watermarks defer immediate continuation to independent recovery',async()=>{
  let calls=0;
  const fetcher=async()=>{calls++;return new Response(null,{status:204});};
  const env={GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer',GITHUB_TOKEN:'fixture',GITHUB_RUN_ID:'123'};
  assert.equal((await scheduleCoverageContinuation(fetcher,env,{pending_windows:16,failed_window:{error:'schema'},state_persisted:true})).status,'blocked_window');
  assert.equal((await scheduleCoverageContinuation(fetcher,env,{pending_windows:16,state_persisted:false})).status,'blocked_state');
  assert.equal(calls,0);
});
