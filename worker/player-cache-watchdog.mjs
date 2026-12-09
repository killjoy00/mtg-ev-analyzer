import {gameDateKey,nextGameDateBoundary} from '../game-date.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {liveRegularSets} from '../daily-selection.mjs';
import {validatePlayerDailyArtifact,playerDailyCacheDay} from './player-daily-model.mjs';
import {launchWatcherRecoveryConfigured} from './launch-watcher-dispatch.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION} from './filtered-practice-filters.mjs';

// #2018/#1728: GitHub schedules are unreliable, and a set activation, pause or
// other serving change retires every prepared player Daily batch. Neon owns
// the clock: the existing 10-minute maintenance trigger checks that each
// unpublished Daily for today and tomorrow has a complete batch for every
// drawable set under the current serving revision and model. If not, it starts
// the two reviewed precompute workflows, which also refresh Practice. A healthy
// check is a few indexed reads and never starts a workflow.
export const PLAYER_CACHE_TRIGGER='pack1-account-deletion-maintenance';
export const PLAYER_CACHE_DISPATCH_KEY='player_cache_dispatch_v1';
export const FILTERED_PRACTICE_DISPATCH_KEY='filtered_practice_dispatch_v1';
export const FILTERED_PRACTICE_WORKFLOWS=Object.freeze(['filtered-practice-maintenance.yml']);
export const PLAYER_CACHE_WORKFLOWS=Object.freeze(['player-daily-precompute.yml','player-practice-precompute.yml']);
const DISPATCH_BASE='https://api.github.com/repos/killjoy00/mtg-ev-analyzer/actions/workflows/';
const ENVIRONMENTS=['mixed','latest','powered-cube'];
// A full production build takes about 20 minutes; never overlap dispatches.
// A build that keeps failing for the same revision and days stops after three
// attempts instead of spending database time every half hour.
const COOLDOWN_MS=30*60*1000;
export const PLAYER_CACHE_MAX_ATTEMPTS=3;
const MAX_LATENESS_MS=30*60*1000;
// Same rows as loadLiveSetMetadata, without bundling the selector here.
const LIVE_SET_SQL=`SELECT p.set_id,p.release_date::text,p.status,p.regular_run
  FROM draft_run_environment_policy p JOIN corpus_set_versions v ON v.set_id=p.set_id
  WHERE v.corpus_version=$1 AND p.status='Live' ORDER BY p.set_id`;

// Exactly the sets the precompute job prepares for each unpublished format.
export function expectedPlayerDailyBatches(metadata,day,environments=ENVIRONMENTS){
 const regular=liveRegularSets(metadata.map(s=>({...s,regular_run:s.regular_run===true||s.regular_run==='t'})),day).map(s=>s.set_id);
 const out=[];
 for(const environment of environments){
  const sets=environment==='powered-cube'?['powered-cube']:environment==='latest'?regular.slice(0,1):regular;
  if(!sets.length)throw Error('No released Live regular set');
  for(const setId of new Set(sets))out.push(environment+':'+setId);
 }
 return out;
}

export async function inspectPlayerDailyCache(query,now){
 const days=[gameDateKey(new Date(now)),gameDateKey(nextGameDateBoundary(new Date(now)))];
 const published=new Map();
 for(const r of (await query(`SELECT day::text,environment FROM draft_run_schedules WHERE day=ANY($1::date[])`,['{'+days.join(',')+'}'])).rows){
  if(!published.has(r.day))published.set(r.day,new Set);
  published.get(r.day).add(r.environment);
 }
 const pending=days.map(day=>({day,environments:ENVIRONMENTS.filter(e=>!published.get(day)?.has(e))})).filter(d=>d.environments.length);
 if(!pending.length)return {days,pending:[],missing:0,revision:null};
 const revision=(await query('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0]?.revision;
 if(!/^\d+$/.test(String(revision)))throw Error('Missing serving revision');
 const metadata=(await query(LIVE_SET_SQL,[DRAFT_RUN_CORPUS_VERSION])).rows;
 const {modelHash}=validatePlayerDailyArtifact();
 let missing=0;
 for(const {day,environments} of pending){
  const have=new Set((await query(`SELECT environment||':'||set_id k FROM draft_run_player_daily_batches
    WHERE day=$1::date AND corpus_version=$2 AND model_hash=$3 AND serving_revision=$4::bigint
      AND completed_at IS NOT NULL AND row_count>0`,[playerDailyCacheDay(day),DRAFT_RUN_CORPUS_VERSION,modelHash,revision])).rows.map(r=>r.k));
  missing+=expectedPlayerDailyBatches(metadata,day,environments).filter(k=>!have.has(k)).length;
 }
 return {days,pending:pending.map(d=>d.day),missing,revision};
}

// Settings value: "<revision>:<days or snapshot ID>|<attempts>|<ISO time of last dispatch>".
export function parseDispatchState(value){
 if(value===null||value===undefined)return null;
 const m=/^(\d+:[0-9,-]+)\|([1-9]\d*)\|(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)$/.exec(String(value));
 if(!m||!Number.isFinite(Date.parse(m[3])))throw Error('Invalid player cache dispatch state');
 return {identity:m[1],attempts:Number(m[2]),at:Date.parse(m[3])};
}

async function cas(query,key,old,value){
 const result=old===null
  ?await query('INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO NOTHING RETURNING value',[key,value])
  :await query('UPDATE settings SET value=$3 WHERE key=$1 AND value=$2 RETURNING value',[key,old,value]);
 return result?.rows?.[0]?.value===value;
}

async function dispatch({query,now,env,fetcher,identity,key=PLAYER_CACHE_DISPATCH_KEY,workflows=PLAYER_CACHE_WORKFLOWS}){
 if(!launchWatcherRecoveryConfigured(env))return {action:'unconfigured'};
 const old=(await query('SELECT value FROM settings WHERE key=$1',[key])).rows[0]?.value??null;
 const state=parseDispatchState(old);
 if(state&&state.at>now+30000)throw Error('Invalid player cache dispatch clock');
 if(state&&now-state.at<COOLDOWN_MS)return {action:'cooldown',attempts:state.attempts};
 const attempts=state?.identity===identity?state.attempts+1:1;
 if(attempts>PLAYER_CACHE_MAX_ATTEMPTS)return {action:'exhausted',attempts:state.attempts};
 // Record the attempt first: a timed-out request may still have been accepted.
 if(!await cas(query,key,old,`${identity}|${attempts}|${new Date(now).toISOString()}`))return {action:'contended'};
 const results=await Promise.all(workflows.map(async workflow=>{
  try{
   const response=await fetcher(DISPATCH_BASE+workflow+'/dispatches',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{authorization:'Bearer '+env.PACK1_LAUNCH_WATCHER_GITHUB_TOKEN,
     accept:'application/vnd.github+json','content-type':'application/json',
     'x-github-api-version':'2022-11-28','user-agent':'pack1-player-cache-watchdog'},
    body:JSON.stringify({ref:'main',inputs:{target:'production'}}),
   });
   return [200,204].includes(response.status);
  }catch{return false;}
 }));
 return {action:results.every(Boolean)?'dispatched':'failed',attempts};
}

function maintenanceClock(trigger,now){
 if(trigger?.name!==PLAYER_CACHE_TRIGGER)
  throw Object.assign(Error('Player cache trigger identity denied'),{status:403});
 const clock=new Date(now).getTime(),scheduled=Date.parse(trigger.scheduledAt);
 if(!Number.isFinite(clock)||!Number.isFinite(scheduled))throw Error('Invalid player cache scheduler clock');
 if(clock<scheduled-30000||clock-scheduled>MAX_LATENESS_MS||new Date(scheduled).getUTCMinutes()%10!==9)
  return null;
 return clock;
}

export async function reconcilePlayerCacheWatchdog({trigger,query,now=Date.now(),env=process.env,fetcher=fetch}={}){
 const clock=maintenanceClock(trigger,now);
 if(clock===null)return {action:'skipped',reason:'off_window',ok:true};
 // Player Daily selection off: there is nothing to keep current.
 if(env.PACK1_PLAYER_DAILY_SELECTION!=='on')return {action:'skipped',reason:'player_daily_off',ok:true};
 const cache=await inspectPlayerDailyCache(query,clock);
 if(!cache.missing)return {...cache,action:'current',ok:true};
 const result=await dispatch({query,now:clock,env,fetcher,identity:cache.revision+':'+cache.pending.join(',')});
 return {...cache,...result,ok:!['failed','unconfigured','exhausted'].includes(result.action)};
}

// Custom Practice is installed with its additive schema; unlike player Daily
// calibration it has no runtime mode flag. Use the maintenance script's
// installation guard before touching the optional readiness relation.
export async function inspectFilteredPracticeCache(query){
 const installed=(await query("SELECT to_regprocedure('pack1_refresh_filtered_practice_set(bigint,bigint,text,text,text,text)') IS NOT NULL AND to_regclass('draft_run_filtered_practice_matrix') IS NOT NULL AND to_regclass('draft_run_filtered_practice_ready') IS NOT NULL AS ok")).rows[0]?.ok;
 if(installed!==true&&installed!=='t')return null;
 // The optional relation cannot be referenced before the installation guard.
 // Return only three scalars; use the same verified generation join as
 // readServingReadiness, not the legacy snapshot builder fallback.
 const row=(await query(`SELECT s.id::text snapshot_id,s.revision::text revision,
   (SELECT count(DISTINCT g->>'set_id')::int FROM jsonb_array_elements(s.groups) g
    WHERE NOT EXISTS (SELECT 1 FROM draft_run_filtered_practice_ready f
     WHERE f.snapshot_id=s.id AND f.revision=s.revision AND f.set_id=g->>'set_id'
      AND f.layout_sha256=$4 AND f.attribute_version=$5)) missing
  FROM draft_run_serving_revision v
  JOIN draft_run_readiness_keys k ON k.corpus_version=$1 AND k.difficulty_version=$2
   AND k.serving_policy_version=$3 AND k.cache_schema='serving-cache-v1'
  JOIN draft_run_readiness_jobs j ON j.key_id=k.id AND j.revision=v.revision AND j.state='ready'
  JOIN draft_run_serving_snapshots s ON s.id=j.cache_snapshot_id AND s.revision=v.revision
   AND s.corpus_version=k.corpus_version AND s.difficulty_version=k.difficulty_version
   AND s.serving_policy_version=k.serving_policy_version AND s.cache_schema=k.cache_schema
  WHERE v.singleton AND jsonb_typeof(s.groups)='array'`,
  [DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION,FILTER_LAYOUT_SHA256,FILTERED_PRACTICE_ATTRIBUTE_VERSION])).rows[0];
 const snapshotId=String(row?.snapshot_id),revision=String(row?.revision),missing=Number(row?.missing);
 if(!/^\d+$/.test(snapshotId)||!/^\d+$/.test(revision)||row?.missing==null||!Number.isSafeInteger(missing)||missing<0)
  throw Error('Verified serving snapshot unavailable');
 return {snapshotId,revision,missing};
}

// Reuse the serving-readiness result already obtained by maintenance. A
// recently completed generation is an event signal; otherwise only the :09
// UTC tick checks. No new polling, writes, or in-memory state on other ticks.
export function filteredPracticeDue(trigger,readiness,clock){
 const scheduled=Date.parse(trigger.scheduledAt);
 if(new Date(scheduled).getUTCMinutes()===9)return true;
 if(readiness?.ready!==true||readiness.current!==true)return false;
 return [readiness.created_at,readiness.finished_at].some(value=>{
  const event=Date.parse(value);
  return Number.isFinite(event)&&event>=scheduled-10*60*1000&&event<=clock+30000;
 });
}

export async function reconcileFilteredPracticeWatchdog({trigger,readiness,query,now=Date.now(),env=process.env,fetcher=fetch}={}){
 const clock=maintenanceClock(trigger,now);
 if(clock===null)return {action:'skipped',reason:'off_window',ok:true};
 if(!filteredPracticeDue(trigger,readiness,clock))return {action:'skipped',reason:'not_due',ok:true};
 const cache=await inspectFilteredPracticeCache(query);
 if(!cache)return {action:'skipped',reason:'custom_practice_not_installed',ok:true};
 if(!cache.missing)return {...cache,action:'current',ok:true};
 const result=await dispatch({query,now:clock,env,fetcher,identity:cache.revision+':'+cache.snapshotId,
  key:FILTERED_PRACTICE_DISPATCH_KEY,workflows:FILTERED_PRACTICE_WORKFLOWS});
 return {...cache,...result,ok:!['failed','unconfigured','exhausted'].includes(result.action)};
}
