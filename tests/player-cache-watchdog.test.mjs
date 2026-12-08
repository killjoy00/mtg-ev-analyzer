import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {reconcilePlayerCacheWatchdog,expectedPlayerDailyBatches,parseDispatchState,PLAYER_CACHE_TRIGGER,PLAYER_CACHE_DISPATCH_KEY,PLAYER_CACHE_WORKFLOWS,PLAYER_CACHE_MAX_ATTEMPTS} from '../worker/player-cache-watchdog.mjs';
import {validatePlayerDailyArtifact} from '../worker/player-daily-model.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';

const {modelHash}=validatePlayerDailyArtifact();
const env={PACK1_LAUNCH_WATCHER_GITHUB_TOKEN:'github_pat_'+'x'.repeat(32),PACK1_PLAYER_DAILY_SELECTION:'on'};
// 05:09 Pacific on December 8: today is Dec 8 (published), tomorrow Dec 9.
const start=Date.parse('2026-12-08T13:09:00Z');
const metadata=[
 {set_id:'aaa',release_date:'2026-01-10',status:'Live',regular_run:true},
 {set_id:'bbb',release_date:'2026-11-14',status:'Live',regular_run:true},
 {set_id:'ccc',release_date:'2026-12-20',status:'Live',regular_run:true},
 {set_id:'powered-cube',release_date:null,status:'Live',regular_run:false},
];
const full=['mixed:bbb','mixed:aaa','latest:bbb','powered-cube:powered-cube'];

function harness({batches=full,published={'2026-12-08':['mixed','latest','powered-cube']},revision='362'}={}){
 const settings=new Map(),calls=[],queries=[],state={batches,published,revision};
 const query=async(sql,params=[])=>{
  queries.push({sql,params});
  if(sql.includes('FROM draft_run_schedules')){
   const days=params[0].slice(1,-1).split(',');
   return {rows:Object.entries(state.published).filter(([d])=>days.includes(d)).flatMap(([day,envs])=>envs.map(environment=>({day,environment})))};
  }
  if(sql.includes('FROM draft_run_serving_revision'))return {rows:[{revision:state.revision}]};
  if(sql.includes('FROM draft_run_environment_policy')){assert.deepEqual(params,[DRAFT_RUN_CORPUS_VERSION]);return {rows:metadata};}
  if(sql.includes('FROM draft_run_player_daily_batches')){
   assert.deepEqual(params,['2026-12-01',DRAFT_RUN_CORPUS_VERSION,modelHash,state.revision]);
   return {rows:state.batches.map(k=>({k}))};
  }
  if(sql.startsWith('SELECT value FROM settings'))return {rows:settings.has(params[0])?[{value:settings.get(params[0])}]:[]};
  const [key,a,b]=params;
  if(sql.startsWith('INSERT INTO settings')){if(settings.has(key))return {rows:[]};settings.set(key,a);return {rows:[{value:a}]};}
  if(sql.startsWith('UPDATE settings')){if(settings.get(key)!==a)return {rows:[]};settings.set(key,b);return {rows:[{value:b}]};}
  throw Error('Unexpected query: '+sql.slice(0,60));
 };
 const run=(now=start,options={})=>reconcilePlayerCacheWatchdog({
  trigger:{name:PLAYER_CACHE_TRIGGER,scheduledAt:new Date(now).toISOString()},now,query,env,
  fetcher:async(url,opts)=>{calls.push({url,opts});return new Response(null,{status:204});},...options});
 return {settings,calls,queries,state,run};
}

test('expected batches match the precompute job: Live released sets, newest for Latest, Cube alone',()=>{
 assert.deepEqual(expectedPlayerDailyBatches(metadata,'2026-12-09'),full);
 assert.deepEqual(expectedPlayerDailyBatches(metadata,'2026-12-20'),['mixed:ccc','mixed:bbb','mixed:aaa','latest:ccc','powered-cube:powered-cube']);
 assert.deepEqual(expectedPlayerDailyBatches(metadata,'2026-12-09',['powered-cube']),['powered-cube:powered-cube']);
 // Guard against drift from the materializer's own drawable-set rule.
 const materializer=fs.readFileSync('scripts/packone-materialize-player-daily.mjs','utf8');
 assert.ok(materializer.includes("environment==='powered-cube'?['powered-cube']:environment==='latest'?[latestSet]:liveRegularSets(metadata,day).map(s=>s.set_id)"));
 const selection=fs.readFileSync('worker/draft-run-selection.mjs','utf8');
 assert.ok(selection.includes("WHERE v.corpus_version=$1 AND p.status='Live' ORDER BY p.set_id"),'Live set rows match loadLiveSetMetadata');
});

test('identity, window and disabled selection are checked before any database work',async()=>{
 const h=harness();
 await assert.rejects(reconcilePlayerCacheWatchdog({trigger:{name:'other',scheduledAt:new Date(start).toISOString()},now:start,query:async()=>{throw Error('no')}}),/identity denied/);
 assert.deepEqual(await h.run(start,{trigger:{name:PLAYER_CACHE_TRIGGER,scheduledAt:'2026-12-08T13:00:00Z'}}),{action:'skipped',reason:'off_window',ok:true});
 assert.deepEqual(await h.run(start,{env:{...env,PACK1_PLAYER_DAILY_SELECTION:'off'}}),{action:'skipped',reason:'player_daily_off',ok:true});
 assert.equal(h.queries.length,0);
});

test('current caches and fully published days never dispatch or write',async()=>{
 const h=harness();
 const current=await h.run();
 assert.equal(current.action,'current');assert.equal(current.missing,0);assert.deepEqual(current.pending,['2026-12-09']);
 assert.ok(h.queries.every(q=>!q.sql.includes('settings')));
 const published=harness({published:{'2026-12-08':['mixed','latest','powered-cube'],'2026-12-09':['mixed','latest','powered-cube']}});
 assert.equal((await published.run()).action,'current');
 assert.equal(published.queries.length,1,'both days published: one schedule read only');
 assert.equal(h.calls.length+published.calls.length,0);
});

test('a retired revision dispatches both reviewed workflows, then cooldown and a bounded attempt cap',async()=>{
 const h=harness({batches:[]});
 const first=await h.run();
 assert.equal(first.action,'dispatched');assert.equal(first.missing,4);assert.equal(first.attempts,1);
 assert.deepEqual(h.calls.map(c=>c.url),PLAYER_CACHE_WORKFLOWS.map(w=>'https://api.github.com/repos/killjoy00/mtg-ev-analyzer/actions/workflows/'+w+'/dispatches'));
 assert.deepEqual(PLAYER_CACHE_WORKFLOWS,['player-daily-precompute.yml','player-practice-precompute.yml']);
 for(const c of h.calls)assert.deepEqual(JSON.parse(c.opts.body),{ref:'main',inputs:{target:'production'}});
 assert.equal(parseDispatchState(h.settings.get(PLAYER_CACHE_DISPATCH_KEY)).identity,'362:2026-12-09');
 assert.equal((await h.run(start+10*60000)).action,'cooldown');
 assert.equal((await h.run(start+30*60000)).attempts,2);
 assert.equal((await h.run(start+60*60000)).attempts,PLAYER_CACHE_MAX_ATTEMPTS);
 const exhausted=await h.run(start+90*60000);
 assert.equal(exhausted.action,'exhausted');assert.equal(exhausted.ok,false);
 assert.equal(h.calls.length,2*PLAYER_CACHE_MAX_ATTEMPTS,'no fourth dispatch for the same revision and days');
 // A new serving revision is new work: attempts restart after the cooldown.
 h.state.revision='363';
 const next=await h.run(start+120*60000);
 assert.equal(next.action,'dispatched');assert.equal(next.attempts,1);
 // Once the job completes the cache is current and nothing more is started.
 h.state.batches=full;
 assert.equal((await h.run(start+130*60000)).action,'current');
 assert.equal(h.calls.length,2*PLAYER_CACHE_MAX_ATTEMPTS+2);
});

test('a single missing set is enough to dispatch; unconfigured or failed dispatch is reported',async()=>{
 const h=harness({batches:full.filter(k=>k!=='mixed:aaa')});
 assert.equal((await h.run(start,{env:{PACK1_PLAYER_DAILY_SELECTION:'on'}})).action,'unconfigured');
 assert.equal(h.settings.size,0,'no state without a configured token');
 const failed=await h.run(start,{fetcher:async url=>new Response(null,{status:url.includes('practice')?500:204})});
 assert.equal(failed.action,'failed');assert.equal(failed.ok,false);assert.equal(failed.missing,1);
 assert.throws(()=>parseDispatchState('garbage'),/Invalid player cache dispatch state/);
});

test('maintenance wiring keeps existing signals and never changes the invocation status',()=>{
 const source=fs.readFileSync('worker/growth-function.js','utf8');
 assert.ok(source.includes("reconcilePlayerCacheWatchdog({trigger,query}).catch(()=>({ok:false,action:'failed',reason:'cache_check_failed'}))"));
 assert.ok(source.includes("patreon.ok===false?503:launch.status);"));
 for(const workflow of PLAYER_CACHE_WORKFLOWS){
  const yml=fs.readFileSync('.github/workflows/'+workflow,'utf8');
  assert.match(yml,/workflow_dispatch:/);assert.match(yml,/options: \[development, production\]/);
 }
});
