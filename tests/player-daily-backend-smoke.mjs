// Native materializer and actual publication on the backend gate's disposable
// Neon branch. Never accepts a production or shared-development connection.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {Client} from 'pg';
import {gameDateKey,nextGameDateBoundary} from '../game-date.mjs';
import {buildDailySchedule,DAILY_REPEAT_WINDOW_DAYS,RECENT_DAILY_DECISIONS,dailyRepeatExclusion,selectDailyWithoutRepeats} from '../worker/draft-run-daily.mjs';
import {preparePlayerDaily,selectPreparedPlayerDaily,validatePlayerDailyReceipt} from '../worker/player-daily-live.mjs';
import {PLAYER_DAILY_SELECTION_VERSION} from '../worker/player-daily-model.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {DRAFT_RUN_SELECTION_VERSION} from '../draft-run-policy.mjs';
import {materializePlayerDaily,playerDailyRefreshDates,refreshPlayerDailies} from '../scripts/packone-materialize-player-daily.mjs';
if(!process.argv.includes('--dev-fixtures')||!process.env.PACK1_CI_CONNECTION||process.argv[2]!==process.env.PACK1_CI_CONNECTION||!process.env.CI_RESOURCE_EXPIRES)
 throw Error('Requires the disposable backend gate connection and expiry');
const connection=fs.readFileSync(process.argv[2],'utf8').trim();
const client=new Client({connectionString:connection,statement_timeout:300000});
const q=(...args)=>client.query(...args);
const next=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const acceptanceDays=['feature/1986-player-daily-integration','fix/1986-single-release-activation','claude/inspiring-einstein-ltfo4w'].includes(process.env.GITHUB_HEAD_REF)?7:1;
// Batches are keyed by the first of their month (whole-month age, #2018).
const monthStart=day=>day.slice(0,8)+'01';
const nextMonth=day=>{const t=new Date(Date.parse(monthStart(day)+'T00:00:00Z'));t.setUTCMonth(t.getUTCMonth()+1);return t.toISOString().slice(0,10);};
const input={corpusVersion:DRAFT_RUN_CORPUS_VERSION,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,servingPolicyVersion:SERVING_POLICY_VERSION};

// These one-time integration and release-fix branches exercise seven sequential dates; the
// ordinary protected Daily suite retains one cold date after integration.
async function verifyPublished(day,environment,begin){
 const row=(await q('SELECT puzzle_ids,player_selection FROM draft_run_schedules WHERE day=$1::date AND environment=$2',[day,environment])).rows[0];
 validatePlayerDailyReceipt(row.player_selection,row.puzzle_ids);
 const receipt=row.player_selection,composition={easy:0,normal:0,split:0,hard:0};
 for(const pick of receipt.rounds)composition[pick.served_slot]++;
 const stored=(await q(`SELECT count(*)::int n,count(DISTINCT p.source_draft_hash)::int sources,
   count(*) FILTER(WHERE c.puzzle_id IS NOT NULL AND c.slot=x.value->>'served_slot'
     AND c.trophy=(x.value->>'predicted_trophy')::float8 AND c.score=(x.value->>'predicted_score')::float8)::int matched
   FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements(s.player_selection->'rounds') x(value)
   JOIN draft_run_verified_puzzles p ON p.puzzle_id=x.value->>'puzzle_id'
   LEFT JOIN draft_run_player_daily_batches b ON b.day=date_trunc('month',s.day)::date AND b.environment=s.environment AND b.set_id=p.set_id
     AND b.model_hash=s.player_selection->>'model_hash' AND b.calendar_hash=s.player_selection->>'calendar_hash'
     AND b.snapshot_id=(s.player_selection->>'snapshot_id')::bigint AND b.serving_revision=(s.player_selection->>'serving_revision')::bigint
   LEFT JOIN draft_run_player_daily_predictions c ON c.batch_id=b.id AND c.puzzle_id=p.puzzle_id
   WHERE s.day=$1::date AND s.environment=$2`,[day,environment])).rows[0];
 assert.ok(stored.n===8&&stored.sources===8&&stored.matched===8,'Published rows must reconcile exactly to eight cached predictions');
 assert.equal(receipt.rounds.filter(r=>r.requested_slot==='easy').length,2,'Requested Easy count');
 assert.equal(receipt.rounds.filter(r=>r.requested_slot==='hard').length,1,'Requested Hard count');
 assert.ok(receipt.rounds.filter(r=>r.requested_slot==='split').length>=1&&receipt.rounds.filter(r=>r.requested_slot==='split').length<=2,'Requested Split count');
 assert.ok(receipt.rounds.every(r=>r.requested_slot!=='easy'||r.round<=5),'Easy placement');
 assert.ok(receipt.rounds.every(r=>r.requested_slot!=='hard'||r.round>=2),'Hard placement');
 assert.ok(!(await buildDailySchedule(q,day,environment,{playerEnabled:false})).created,'Flag rollback must preserve published schedule');
 return {receipt,report:{environment,elapsedMs:Date.now()-begin,composition,repeatTier:receipt.repeat_tier,slotFallbacks:receipt.rounds.filter(r=>r.slot_fallback).length}};
}
async function verifyInputInvalidation(prepared){
 const victim=(await q(`SELECT p.puzzle_id FROM draft_run_player_daily_predictions c
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=c.puzzle_id
 JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1'
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='gameplay-risk-v1'
 WHERE c.batch_id=ANY($1::bigint[]) AND p.pick_number>=4 AND f.trophy_in_main_deck IS TRUE
 AND (p.pick_number<5 OR f.trophy_is_land IS FALSE) AND r.findability>=.12
 AND pack1_rating_can_affect_serving(p.puzzle_id) LIMIT 1`,[prepared.batches])).rows[0]?.puzzle_id;
 assert.ok(victim,'Need an eligible late regular puzzle for real invalidation tests');
 const revision=async()=>BigInt((await q('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0].revision);
 const initial=await revision();
 const cases=[
  ["UPDATE draft_run_puzzle_selection_features SET computed_at=computed_at+interval '1 second' WHERE puzzle_id=$1 AND feature_version='stakes-v1'",false],
  ["UPDATE draft_run_puzzle_selection_features SET trophy_in_main_deck=false WHERE puzzle_id=$1 AND feature_version='stakes-v1'",true],
  ["DELETE FROM draft_run_puzzle_selection_features WHERE puzzle_id=$1 AND feature_version='stakes-v1'",true],
  ["UPDATE draft_run_puzzle_ratings SET findability=.11 WHERE puzzle_id=$1 AND difficulty_version='gameplay-risk-v1'",true],
  ["UPDATE draft_run_verified_puzzles SET payload=jsonb_set(payload,'{candidates,0,image_url}',to_jsonb('https://example.invalid/qa-art'::text)) WHERE puzzle_id=$1",false],
  ["UPDATE draft_run_verified_puzzles SET payload=jsonb_set(payload,'{candidates,0,mana_cost}',to_jsonb('{99}'::text)) WHERE puzzle_id=$1",true]
 ];
 for(const [sql,shouldBump] of cases){
  await q('BEGIN');
  try{await q(sql,[victim]);assert.equal(await revision(),initial+BigInt(shouldBump),'Only relevant changes invalidate the revision');}
  finally{await q('ROLLBACK');}
  assert.equal(await revision(),initial,'Fixture rollback preserves the original revision');
 }
}
async function verifyRevisionLock(day,priorDay){
 const updater=new Client({connectionString:connection,statement_timeout:30000}),reader=new Client({connectionString:connection,statement_timeout:30000});
 await updater.connect();await reader.connect();
 try{
  const rev=(await q('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0].revision;
  const updaterPid=(await updater.query('SELECT pg_backend_pid() pid')).rows[0].pid;
  const readerPid=(await reader.query('SELECT pg_backend_pid() pid')).rows[0].pid;
  await updater.query('BEGIN');
  await updater.query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');
  let finished=false;
  // Exact publication shape, with a prior QA receipt as the intentionally
  // stale proposal. No fallback or new puzzle identities are injected here.
  const waiting=reader.query(`INSERT INTO draft_run_schedules(day,environment,corpus_version,puzzle_ids,difficulty_version,selection_version,daily_featured_sets,scoring_version,serving_policy_version,selection_rule,player_selection)
    SELECT $1::date,s.environment,s.corpus_version,s.puzzle_ids,s.difficulty_version,s.selection_version,s.daily_featured_sets,s.scoring_version,s.serving_policy_version,s.selection_rule,s.player_selection
    FROM draft_run_schedules s WHERE s.day=$2::date AND s.environment='powered-cube'
      AND EXISTS(SELECT 1 FROM draft_run_serving_revision WHERE singleton AND revision=$3::bigint FOR SHARE)
    ON CONFLICT(day,environment) DO NOTHING RETURNING day`,[day,priorDay,rev]).then(x=>{finished=true;return x});
  let blocked=false;
  for(let attempt=0;attempt<30&&!finished;attempt++){
   const state=(await q('SELECT $1::int=ANY(pg_blocking_pids($2::int)) blocked',[updaterPid,readerPid])).rows[0];
   if(state.blocked){blocked=true;break;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(blocked&&!finished,'PostgreSQL must report the updater as the publication blocker');
  await updater.query('COMMIT');
  assert.equal((await waiting).rowCount,0,'Stale schedule must not be published after invalidation commits');
  assert.equal((await q('SELECT count(*)::int n FROM draft_run_schedules WHERE day=$1::date',[day])).rows[0].n,0,'Stale proposal left no schedule');
 }finally{await updater.query('ROLLBACK').catch(()=>{});await updater.end();await reader.end();}
}
try{
 await client.connect();
 let refresh=null;
 if(acceptanceDays>1){
  const scheduleFingerprint=async()=>(await q("SELECT md5(string_agg(to_jsonb(s)::text,'' ORDER BY day,environment)) digest FROM draft_run_schedules s")).rows[0].digest;
  const before=await scheduleFingerprint(),startedRefresh=Date.now();
  // The scheduled workflow calls this exact script with no date override.
  const child=spawnSync('bash',['scripts/run-player-daily-precompute.sh'],{
    env:{...process.env,DATABASE_URL:connection,PACK1_PLAYER_DAILY_PRECOMPUTE:'1'},
    encoding:'utf8',timeout:900000,maxBuffer:1024*1024});
  assert.equal(child.status,0,'Automated refresh command failed (private diagnostics withheld)');
  refresh=JSON.parse(child.stdout);
  assert.ok(Array.isArray(refresh.results)&&refresh.results.length===2&&refresh.results[1].day===next(refresh.results[0].day),'Refresh must prepare consecutive Pacific dates');
  assert.equal(await scheduleFingerprint(),before,'Refresh must never publish or change schedules');
  for(const report of refresh.results){
   const published=new Set((await q('SELECT environment FROM draft_run_schedules WHERE day=$1::date',[report.day])).rows.map(x=>x.environment));
   for(const environment of ['mixed','latest','powered-cube']){
    if(published.has(environment))continue;
    const prepared=await preparePlayerDaily(q,{...input,day:report.day,environment});
    const materialized=report.results.filter(x=>x.environment===environment),built=new Set(materialized.map(x=>x.setId));
    assert.ok(prepared.plan.sets.every(id=>built.has(id))&&materialized.every(x=>x.rows>0),'Refresh prepared every set the Daily can draw');
   }
  }
  assert.ok(refresh.results.some(x=>x.results.some(b=>!b.reused)),'Automated refresh must exercise actual cold materialization');
  // Exercise the exact release preflight command on the disposable branch.
  const verification=spawnSync('bash',['scripts/run-player-daily-precompute.sh','--verify'],{
    env:{...process.env,DATABASE_URL:connection,PACK1_PLAYER_DAILY_PRECOMPUTE:'1'},
    encoding:'utf8',timeout:900000,maxBuffer:1024*1024});
  assert.equal(verification.status,0,'Release cache verification failed (private diagnostics withheld)');
  const verified=JSON.parse(verification.stdout);
  assert.ok(verified.verified&&verified.results.length===2,'Release verification must check both Pacific dates');
  assert.ok(verified.results.some(d=>d.results.length>0)&&verified.results.every(d=>d.results.every(e=>e.rounds===8&&e.rows>0&&e.batches>0)),'Every unpublished environment must have a complete verified draw');
  assert.equal(await scheduleFingerprint(),before,'Release verification must never publish or change schedules');
  console.log(JSON.stringify({nativePlayerDailyReleaseCacheVerification:'passed',dates:verified.results.map(d=>({day:d.day,environments:d.results.length,skippedPublished:d.skippedPublished===true}))}));
  console.log(JSON.stringify({nativePlayerDailyRefresh:'passed',dates:refresh.results.map(x=>({day:x.day,batches:x.results.length,skippedPublished:x.skippedPublished===true})),elapsedMs:Date.now()-startedRefresh}));
 }
 // Use a whole month with no schedules or monthly batches, and keep the next
 // month empty for the interruption and missing-cache fallback checks.
 let first=nextMonth(gameDateKey(nextGameDateBoundary()));
 const occupied=async start=>(await q(`SELECT 1 FROM draft_run_schedules WHERE day BETWEEN $1::date AND $1::date+$2::int OR day=$3::date
   UNION ALL SELECT 1 FROM draft_run_player_daily_batches WHERE day IN ($1::date,$3::date) LIMIT 1`,[start,acceptanceDays,nextMonth(start)])).rows.length>0;
 for(let i=0;i<14&&await occupied(first);i++)first=nextMonth(first);
 assert.ok(!await occupied(first),'Need an unused month for monthly cache acceptance');
 const emptyMonth=nextMonth(first);
 let day=first,totalPredictions=0,interruption=false,revisionLock=false,shortage=false;
 const started=Date.now(),reports=[];
 for(let index=0;index<acceptanceDays;index++,day=next(day)){
  let cold;
  if(index===0){
   const child=spawnSync('bash',['scripts/run-player-daily-precompute.sh',day],{
     env:{...process.env,DATABASE_URL:connection,PACK1_PLAYER_DAILY_PRECOMPUTE:'1'},encoding:'utf8',timeout:900000,maxBuffer:1024*1024});
   assert.equal(child.status,0,'Native materializer failed (private diagnostics withheld)');
   cold=JSON.parse(child.stdout);
  }else{
   if(index===1){
    // Fail after inserting prediction rows but before completion. A real
    // transaction must roll back every partial row and batch marker.
    let injected=false;
    const failing={query:async(sql,params)=>{
     const result=await q(sql,params);
     if(!injected&&sql.startsWith('INSERT INTO draft_run_player_daily_predictions')){
      injected=true;throw Error('intentional interrupted precompute fixture');
     }
     return result;
    }};
    // The next month has no batches, so this is a real cold write.
    await assert.rejects(materializePlayerDaily(failing,emptyMonth),/intentional interrupted precompute fixture/);
    assert.ok(injected,'Interruption must reach the prediction insert');
    assert.equal((await q('SELECT count(*)::int n FROM draft_run_player_daily_batches WHERE day=$1::date',[emptyMonth])).rows[0].n,0,'Interrupted batch must not commit');
    interruption=true;
   }
   cold=await materializePlayerDaily(client,day);
  }
  assert.ok(new Set(cold.results.map(x=>x.environment)).size===3&&cold.results.every(x=>x.rows>0),'Every environment must have monthly batches');
  if(index===0)assert.ok(cold.results.every(x=>!x.reused),'Cold monthly batches must materialize');
  else assert.ok(cold.results.every(x=>x.reused),'Later dates in the month must reuse the monthly batches');
  totalPredictions+=cold.results.reduce((n,x)=>n+x.rows,0);
  if(index===0){
   await verifyInputInvalidation(await preparePlayerDaily(q,{...input,day,environment:'latest'}));
   const reuse=await materializePlayerDaily(client,day);
   assert.ok(reuse.results.length===cold.results.length&&reuse.results.every(x=>x.reused),'Exact repeat must reuse every completed batch');
   // A real exhausted source pool, then the first permitted repeat relaxation.
   const prepared=await preparePlayerDaily(q,{...input,day,environment:'powered-cube'});
   const all=(await q(`SELECT DISTINCT p.source_draft_hash FROM draft_run_player_daily_predictions c
     JOIN draft_run_serving_inventory p ON p.puzzle_id=c.puzzle_id AND p.snapshot_id=$1::bigint
     WHERE c.batch_id=ANY($2::bigint[]) AND c.slot<>'out'`,[prepared.ctx.snapshotId,prepared.batches])).rows.map(x=>x.source_draft_hash);
   assert.ok(all.length>0,'Shortage fixture must have real cached sources');
   let tier;
   const picked=await selectDailyWithoutRepeats((exclude,t)=>{tier=t;return selectPreparedPlayerDaily(q,prepared,exclude);},
     {sources:all,decisions:[]},{environment:'powered-cube',day,warn:()=>{}});
   assert.ok(picked.length===8&&tier==='decision_only','Exhausted source tier must recover with the real next tier');
   shortage=true;
  }
  const report=[];
  for(const environment of ['mixed','powered-cube','latest']){
   const begin=Date.now();
   const history=dailyRepeatExclusion((await q(RECENT_DAILY_DECISIONS,[day,DAILY_REPEAT_WINDOW_DAYS.decision-1,DAILY_REPEAT_WINDOW_DAYS.source-1])).rows);
   const queryTimings={};
   const timed=async(sql,params)=>{
    const start=performance.now();
    const kind=sql.startsWith('WITH available AS MATERIALIZED')?'draw':sql.startsWith('WITH chosen AS MATERIALIZED')?'live_validation':sql.includes('GROUP BY p.set_id,p.pick_number,c.slot')?'counts':sql.includes('stored_count')?'batch_check':sql.startsWith('INSERT INTO draft_run_schedules')?'publish':'other';
    try{return await q(sql,params)}finally{(queryTimings[kind]??=[]).push(Math.round(performance.now()-start));}
   };
   const saved=await buildDailySchedule(timed,day,environment,{playerEnabled:true});
   const generationMs=Date.now()-begin;
   assert.ok(saved.created&&saved.schedule.selection_version===PLAYER_DAILY_SELECTION_VERSION,'Actual publication must choose the player selector');
   const {receipt,report:row}=await verifyPublished(day,environment,begin);
   const picks=(await q('SELECT source_draft_hash,pick_number FROM draft_run_verified_puzzles WHERE puzzle_id=ANY($1::text[])',[saved.schedule.puzzle_ids])).rows;
   assert.equal(picks.length,8,'Published source readback');
   if(receipt.repeat_tier==='decision_and_source')assert.ok(picks.every(p=>!history.sources.includes(p.source_draft_hash)),'Strict source history must hold across simulated dates');
   if(receipt.repeat_tier!=='none')assert.ok(picks.every(p=>!history.decisions.includes(p.source_draft_hash+':'+p.pick_number)),'Decision history must hold across simulated dates');
   report.push({...row,generationMs,queryTimings});
   if(generationMs>=30000)console.log(JSON.stringify({nativePlayerDailyLatencyFailure:environment,generationMs,queryTimings}));
   assert.ok(generationMs<30000,'Cached Daily generation exceeded the 30-second isolated acceptance budget');
  }
  reports.push({day,materialized:cold.results.length,report});
  console.log(JSON.stringify({nativePlayerDailyDate:day,materialized:cold.results.length,report}));
 }
 // The lock fixture commits a real serving revision change, which retires the
 // month's batches. Run it after the reuse checks, on the unpublished next day.
 await verifyRevisionLock(next(reports.at(-1).day),reports.at(-1).day);revisionLock=true;
 // The next month has no cache: use the actual legacy selector and receipt.
 const fallback=await buildDailySchedule(q,emptyMonth,'powered-cube',{playerEnabled:true});
 assert.equal(fallback.schedule.selection_version,DRAFT_RUN_SELECTION_VERSION,'Missing exact batch must use legacy selector');
 const fallbackReceipt=(await q("SELECT player_selection FROM draft_run_schedules WHERE day=$1::date AND environment='powered-cube'",[emptyMonth])).rows[0].player_selection;
 assert.ok(fallbackReceipt?.strategy==='legacy_fallback'&&fallbackReceipt.fallback_reason,'Fallback must be recorded');
 // Retention/refresh exercises only derived cache tables, never schedules.
 if(acceptanceDays>1){
  const last=reports.at(-1).day;
  const fingerprint=async()=>(await q("SELECT md5(string_agg(to_jsonb(s)::text,'' ORDER BY day,environment)) digest FROM draft_run_schedules s WHERE day BETWEEN $1::date AND $2::date",[first,last])).rows[0].digest;
  const before=await fingerprint(),refresh=await refreshPlayerDailies(client,new Date(reports.at(-2).day+'T20:00:00Z'));
  assert.ok(refresh.results.every(r=>r.skippedPublished),'Published dates must not regenerate cache');
  assert.ok(refresh.prunedBatches>0,'Obsolete simulated batches must be pruned');
  assert.equal(await fingerprint(),before,'Cache retention must preserve every published receipt');
 }
 assert.deepEqual(playerDailyRefreshDates(new Date('2026-11-01T07:30:00Z')),['2026-11-01','2026-11-02']);
 console.log(JSON.stringify({nativePlayerDaily:'passed',dates:reports.length,totalPredictions,elapsedMs:Date.now()-started,revisionLock,shortage,interruption,inputInvalidation:true,legacyFallback:true,workflowRefresh:refresh!==null,reports}));
}catch(error){
 console.error(JSON.stringify({nativePlayerDaily:'failed',reason:error?.playerDailyReason||error?.code||'acceptance_failed',assertion:error?.code==='ERR_ASSERTION'?'native_acceptance_assertion':undefined}));
 process.exitCode=1;
}finally{await client.end();}
