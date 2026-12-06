import fs from 'node:fs';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';

if(!process.argv.includes('--dev-fixtures'))throw Error('Use a disposable branch.');
process.env.DATABASE_URL=fs.readFileSync(process.argv[2],'utf8').trim();
process.env.PACK1_REQUIRE_INGRESS='1';
process.env.PACK1_INGRESS_SECRET='a'.repeat(64);

const RealDate=Date;let instant=RealDate.parse('2041-06-15T16:00:00Z');
globalThis.Date=class extends RealDate{
  constructor(...args){super(...(args.length?args:[instant]));}
  static now(){return instant;}
};

const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'daily-backend',use:'sig',alg:'RS256'};
const originalFetch=globalThis.fetch;
globalThis.fetch=async(url,options)=>{
  if(String(url)==='https://token.actions.githubusercontent.com/.well-known/jwks')return Response.json({keys:[jwk]});
  return originalFetch(url,options);
};

const now=Math.floor(instant/1000);
const workflow='killjoy00/mtg-ev-analyzer/.github/workflows/daily-generation.yml@refs/heads/main';
const claims={
  iss:'https://token.actions.githubusercontent.com',
  aud:'pack-one-daily-generation',
  sub:'repo:killjoy00/mtg-ev-analyzer:ref:refs/heads/main',
  repository:'killjoy00/mtg-ev-analyzer',
  repository_id:'1201587098',
  repository_owner_id:'211694413',
  ref:'refs/heads/main',
  workflow_ref:workflow,
  event_name:'workflow_dispatch',
  iat:now,nbf:now,exp:now+300,
  run_id:'123',sha:'a'.repeat(40),
};
function oidc(c=claims) {
  const body=[{alg:'RS256',typ:'JWT',kid:'daily-backend'},c]
    .map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');
  return body+'.'+sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
}

const {default:api}=await import('../worker/draft-run-function.mjs');
const {query}=await import('../worker/growth-function.js');
const day='2041-06-15',environments=['mixed','powered-cube','latest'];

async function internal(body,token=oidc(),status=200) {
  const response=await api.fetch(new Request('https://origin.test/internal/daily-generation',{
    method:'POST',
    headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},
    body:JSON.stringify(body),
  }));
  const data=await response.json();
  assert.equal(response.status,status,JSON.stringify({status:response.status,body:data}));
  return data;
}
async function neonTrigger(name,scheduledAt,{invocationId='qa-neon-trigger',status=200}={}) {
  const body={
    version:1,
    invocation_id:invocationId,
    trigger:{type:'schedule',id:'trigger-qa-daily',name},
    data:{scheduled_at:scheduledAt},
  };
  const response=await api.fetch(new Request('https://origin.test/internal/daily-generation',{
    method:'POST',
    headers:{'content-type':'application/json','x-neon-trigger-invocation-id':invocationId},
    body:JSON.stringify(body),
  }));
  const data=await response.json();
  assert.equal(response.status,status,JSON.stringify({status:response.status,body:data}));
  return data;
}
const sensitive=/(puzzle|seed|source_draft_hash|source|pack|card)/i;

const first=await neonTrigger('pack1-daily-primary','2041-06-15T07:07:00Z');
assert.equal(first.ok,true);assert.equal(first.success,true);assert.equal(first.date,day);
assert.deepEqual(first.results.map(row=>row.environment),environments);
assert.ok(first.results.every(row=>row.status==='created'));
assert.doesNotMatch(JSON.stringify(first),sensitive);
let rows=(await query(
  'SELECT environment,jsonb_array_length(puzzle_ids)::int decisions FROM draft_run_schedules WHERE day=$1::date ORDER BY environment',
  [day],
)).rows;
assert.equal(rows.length,3);assert.ok(rows.every(row=>Number(row.decisions)===8));

const repeat=await internal({day});
assert.ok(repeat.results.every(row=>row.status==='already_exists'));
assert.doesNotMatch(JSON.stringify(repeat),sensitive);
const skipped=await neonTrigger('pack1-daily-primary','2041-06-15T08:07:00Z',{invocationId:'qa-neon-trigger-skipped'});
assert.deepEqual(skipped,{ok:true,skipped:true});
await neonTrigger('wrong-trigger','2041-06-15T07:07:00Z',{invocationId:'qa-neon-trigger-wrong',status:403});
await internal({day:'2041-06-14'},oidc(),409);
await internal({day},'',403);
await internal({day},oidc({...claims,aud:'wrong'}),403);

// A missing day is generated once for overlapping requests in one runtime.
// Exercise the production selector and INSERT, not an injected fake builder.
const {ensureDailySchedule,DAILY_SCHEDULE_SELECT}=await import('../worker/draft-run-daily.mjs');
const published=(await query(DAILY_SCHEDULE_SELECT,[day,'latest'])).rows[0];
const removeLatest=()=>query("DELETE FROM draft_run_schedules WHERE day=$1::date AND environment='latest'",[day]);
await removeLatest();
let inserts=0;
const sharedQuery=async(sql,params)=>{if(sql.startsWith('INSERT INTO draft_run_schedules'))inserts++;return query(sql,params);};
const generationStarted=performance.now();
const simultaneous=await Promise.all(Array.from({length:10},()=>ensureDailySchedule(sharedQuery,day,'latest')));
const sharedGenerationMs=Math.round(performance.now()-generationStarted);
assert.equal(inserts,1,'one production schedule INSERT per overlapping group');
assert.equal(simultaneous.filter(r=>r.created).length,1);
assert.ok(simultaneous.every(r=>JSON.stringify(r.schedule)===JSON.stringify(published)));
const publishedIds=typeof published.puzzle_ids==='string'?JSON.parse(published.puzzle_ids):published.puzzle_ids;
assert.equal(publishedIds.length,8);
simultaneous[0].schedule.puzzle_ids=JSON.stringify([...publishedIds,'caller-mutation']);
assert.deepEqual(simultaneous[1].schedule,published,'caller mutation cannot change another response');
assert.equal((await ensureDailySchedule(sharedQuery,day,'latest')).created,false);
assert.equal(inserts,1,'a later request reads the published row');

// Independent runtime adapters still race through the production database key.
// Force both initial SELECTs to see absence before either starts generation.
await removeLatest();
let arrivals=0,release;
const initialReads=new Promise(resolve=>{release=resolve;});
function independentAdapter() {
  let first=true;
  return async(sql,params)=>{
    const result=await query(sql,params);
    if(first&&sql===DAILY_SCHEDULE_SELECT&&params?.[1]==='latest') {
      first=false;assert.equal(result.rows.length,0);
      if(++arrivals===2)release();
      await initialReads;
    }
    return result;
  };
}
const independent=await Promise.all([
  ensureDailySchedule(independentAdapter(),day,'latest'),
  ensureDailySchedule(independentAdapter(),day,'latest'),
]);
assert.equal(independent.filter(r=>r.created).length,1);
assert.ok(independent.every(r=>JSON.stringify(r.schedule)===JSON.stringify(published)));
assert.equal(Number((await query("SELECT count(*) n FROM draft_run_schedules WHERE day=$1::date AND environment='latest'",[day])).rows[0].n),1);

// CI-only destructive fixture: remove one throwaway schedule to prove that the
// normal player-triggered path still creates the same current-day inventory.
await query("DELETE FROM draft_run_schedules WHERE day=$1::date AND environment='latest'",[day]);
const ingress=process.env.PACK1_INGRESS_SECRET;
async function playerCall(path,body,token,status=200) {
  const response=await api.fetch(new Request('https://origin.test'+path,{
    method:'POST',
    headers:{
      'content-type':'application/json',
      'x-pack1-ingress-secret':ingress,
      ...(token?{authorization:'Bearer '+token}:{}),
    },
    body:JSON.stringify(body),
  }));
  const data=await response.json();
  assert.equal(response.status,status,JSON.stringify({status:response.status,error:data?.error}));
  return data;
}
const guest=await playerCall('/v1/session',{displayName:'QA Daily generation fallback'});
const run=await playerCall('/v1/runs',{daily:true,environment:'latest'},guest.token);
assert.equal(run.day,day);assert.equal(run.environment,'latest');assert.equal(run.run_length,8);
rows=(await query("SELECT jsonb_array_length(puzzle_ids)::int decisions FROM draft_run_schedules WHERE day=$1::date AND environment='latest'",[day])).rows;
assert.deepEqual(rows.map(row=>({decisions:Number(row.decisions)})),[{decisions:8}]);

// Prebuild: the 23:07 Pacific trigger stores the next game day without
// touching today's rows, and after rollover players read that stored row.
const tomorrow='2041-06-16';
const scheduleRows=date=>query('SELECT environment,puzzle_ids::text ids FROM draft_run_schedules WHERE day=$1::date ORDER BY environment',[date]).then(r=>r.rows);
const todayBefore=await scheduleRows(day);
assert.equal(todayBefore.length,3);
const prebuilt=await neonTrigger('pack1-daily-prebuild','2041-06-16T06:07:00Z',{invocationId:'qa-neon-trigger-prebuild'});
assert.equal(prebuilt.ok,true);assert.equal(prebuilt.success,true);assert.equal(prebuilt.date,tomorrow);
assert.deepEqual(prebuilt.results.map(row=>row.environment),environments);
assert.ok(prebuilt.results.every(row=>row.status==='created'));
assert.doesNotMatch(JSON.stringify(prebuilt),sensitive);
assert.deepEqual(await scheduleRows(day),todayBefore,'prebuild leaves today unchanged');
const stored=await scheduleRows(tomorrow);
assert.equal(stored.length,3);
const prebuildRetry=await neonTrigger('pack1-daily-prebuild-retry','2041-06-16T06:37:00Z',{invocationId:'qa-neon-trigger-prebuild-retry'});
assert.ok(prebuildRetry.results.every(row=>row.status==='already_exists'));
assert.deepEqual(await neonTrigger('pack1-daily-prebuild','2041-06-16T07:07:00Z',{invocationId:'qa-neon-trigger-prebuild-skipped'}),{ok:true,skipped:true});
const beforeRollover=await playerCall('/v1/runs',{daily:true,environment:'mixed'},guest.token);
assert.equal(beforeRollover.day,day,'players keep today until rollover');
instant=RealDate.parse('2041-06-16T07:01:00Z');
const afterRollover=await playerCall('/v1/runs',{daily:true,environment:'latest'},guest.token);
assert.equal(afterRollover.day,tomorrow);assert.equal(afterRollover.run_length,8);
assert.deepEqual(await scheduleRows(tomorrow),stored,'rollover serves the prebuilt schedule without regenerating it');

console.log(JSON.stringify({
  daily_generation:'passed',
  date:day,
  environments,
  first_status:'created',
  neon_trigger:'passed',
  repeat_status:'already_exists',
  public_without_oidc:'rejected',
  wrong_identity:'rejected',
  on_demand_fallback:'passed',
  concurrent_daily_generation:'passed',
  shared_generation_ms:sharedGenerationMs,
  cross_adapter_daily_uniqueness:'passed',
  prebuild_next_day:'passed',
  rollover_serves_prebuilt:'passed',
  sensitive_output:false,
}));
