// Native materializer and actual publication on the backend gate's disposable
// Neon branch. Never accepts a production or shared-development connection.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {Client} from 'pg';
import {gameDateKey,nextGameDateBoundary} from '../game-date.mjs';
import {buildDailySchedule,DAILY_REPEAT_WINDOW_DAYS,RECENT_DAILY_DECISIONS,dailyRepeatExclusion} from '../worker/draft-run-daily.mjs';
import {preparePlayerDaily,selectPreparedPlayerDaily,validatePlayerDailyReceipt} from '../worker/player-daily-live.mjs';
import {PLAYER_DAILY_SELECTION_VERSION} from '../worker/player-daily-model.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {DRAFT_RUN_SELECTION_VERSION} from '../draft-run-policy.mjs';
import {materializePlayerDaily,playerDailyRefreshDates} from '../scripts/packone-materialize-player-daily.mjs';
if(!process.argv.includes('--dev-fixtures')||!process.env.PACK1_CI_CONNECTION||process.argv[2]!==process.env.PACK1_CI_CONNECTION||!process.env.CI_RESOURCE_EXPIRES)
 throw Error('Requires the disposable backend gate connection and expiry');
const connection=fs.readFileSync(process.argv[2],'utf8').trim();
const client=new Client({connectionString:connection,statement_timeout:300000});
const q=(...args)=>client.query(...args);
const next=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
const input={corpusVersion:DRAFT_RUN_CORPUS_VERSION,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,servingPolicyVersion:SERVING_POLICY_VERSION};
try{
 await client.connect();
 let day=gameDateKey(nextGameDateBoundary());
 for(let i=0;i<7;i++){
  if(!(await q('SELECT 1 FROM draft_run_schedules WHERE day=$1::date UNION ALL SELECT 1 FROM draft_run_player_daily_batches WHERE day=$1::date LIMIT 1',[day])).rows.length)break;
  day=next(day);
 }
 assert.ok(!(await q('SELECT 1 FROM draft_run_schedules WHERE day=$1::date UNION ALL SELECT 1 FROM draft_run_player_daily_batches WHERE day=$1::date LIMIT 1',[day])).rows.length,'Need an unused QA serving day');
 const started=Date.now(),child=spawnSync(process.execPath,['scripts/packone-materialize-player-daily.mjs',day,'--write'],{
   env:{...process.env,DATABASE_URL:connection,PACK1_PLAYER_DAILY_PRECOMPUTE:'1'},encoding:'utf8',timeout:900000,maxBuffer:1024*1024});
 assert.equal(child.status,0,'Native materializer failed (private diagnostics withheld)');
 const cold=JSON.parse(child.stdout);
 assert.ok(new Set(cold.results.map(x=>x.environment)).size===3&&cold.results.every(x=>x.rows>0&&!x.reused),'Cold planned batches must materialize');
 const reuse=await materializePlayerDaily(client,day);
 assert.ok(reuse.results.length===cold.results.length&&reuse.results.every(x=>x.reused),'Exact repeat must reuse every completed batch');
 const report=[],allSources=new Set();
 for(const environment of ['mixed','powered-cube','latest']){
  const begin=Date.now(),saved=await buildDailySchedule(q,day,environment,{playerEnabled:true});
  assert.ok(saved.created&&saved.schedule.selection_version===PLAYER_DAILY_SELECTION_VERSION,'Actual publication must choose the player selector');
  const row=(await q('SELECT puzzle_ids,player_selection FROM draft_run_schedules WHERE day=$1::date AND environment=$2',[day,environment])).rows[0];
  validatePlayerDailyReceipt(row.player_selection,row.puzzle_ids);
  const receipt=row.player_selection,composition={easy:0,normal:0,split:0,hard:0};
  for(const pick of receipt.rounds)composition[pick.served_slot]++;
  const stored=(await q(`SELECT count(*)::int n,count(DISTINCT p.source_draft_hash)::int sources,
    count(*) FILTER(WHERE c.puzzle_id IS NOT NULL AND c.slot=x.value->>'served_slot'
      AND c.trophy=(x.value->>'predicted_trophy')::float8 AND c.score=(x.value->>'predicted_score')::float8)::int matched
    FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements(s.player_selection->'rounds') x(value)
    JOIN draft_run_verified_puzzles p ON p.puzzle_id=x.value->>'puzzle_id'
    LEFT JOIN draft_run_player_daily_batches b ON b.day=s.day AND b.environment=s.environment AND b.set_id=p.set_id
      AND b.model_hash=s.player_selection->>'model_hash' AND b.calendar_hash=s.player_selection->>'calendar_hash'
      AND b.snapshot_id=(s.player_selection->>'snapshot_id')::bigint AND b.serving_revision=(s.player_selection->>'serving_revision')::bigint
    LEFT JOIN draft_run_player_daily_predictions c ON c.batch_id=b.id AND c.puzzle_id=p.puzzle_id
    WHERE s.day=$1::date AND s.environment=$2`,[day,environment])).rows[0];
  assert.ok(stored.n===8&&stored.sources===8&&stored.matched===8,'Published rows must reconcile exactly to eight cached predictions');
  const sources=(await q('SELECT source_draft_hash FROM draft_run_verified_puzzles WHERE puzzle_id=ANY($1::text[])',[row.puzzle_ids])).rows;
  if(receipt.repeat_tier==='decision_and_source')assert.ok(sources.every(p=>!allSources.has(p.source_draft_hash)),'Strict repeat tier must respect same-day history');
  sources.forEach(p=>allSources.add(p.source_draft_hash));
  assert.ok(!(await buildDailySchedule(q,day,environment,{playerEnabled:false})).created,'Flag rollback must preserve published schedule');
  report.push({environment,elapsedMs:Date.now()-begin,composition,repeatTier:receipt.repeat_tier,slotFallbacks:receipt.rounds.filter(r=>r.slot_fallback).length});
 }
 // Native PostgreSQL serialization proof: hold the revision row on one
 // connection, then try the same conditional publication lock on another.
 const updater=new Client({connectionString:connection,statement_timeout:30000}),reader=new Client({connectionString:connection,statement_timeout:30000});
 await updater.connect();await reader.connect();
 try{
  const rev=(await q('SELECT revision::text FROM draft_run_serving_revision WHERE singleton')).rows[0].revision;
  await updater.query('BEGIN');
  await updater.query('UPDATE draft_run_serving_revision SET revision=revision+1 WHERE singleton');
  let finished=false;
  const waiting=reader.query('SELECT EXISTS(SELECT 1 FROM draft_run_serving_revision WHERE singleton AND revision=$1::bigint FOR SHARE) valid',[rev]).then(x=>{finished=true;return x});
  await new Promise(resolve=>setTimeout(resolve,300));
  assert.equal(finished,false,'Publication lock must wait for concurrent invalidation');
  await updater.query('COMMIT');
  assert.equal((await waiting).rows[0].valid,false,'Stale revision must be rejected after invalidation commits');
 }finally{await updater.query('ROLLBACK').catch(()=>{});await updater.end();await reader.end();}
 const fallbackDay=next(day),fallback=await buildDailySchedule(q,fallbackDay,'powered-cube',{playerEnabled:true});
 assert.equal(fallback.schedule.selection_version,DRAFT_RUN_SELECTION_VERSION,'Missing exact batch must use legacy selector');
 const fallbackReceipt=(await q("SELECT player_selection FROM draft_run_schedules WHERE day=$1::date AND environment='powered-cube'",[fallbackDay])).rows[0].player_selection;
 assert.ok(fallbackReceipt?.strategy==='legacy_fallback'&&fallbackReceipt.fallback_reason,'Fallback must be recorded');
 assert.deepEqual(playerDailyRefreshDates(new Date('2026-11-01T07:30:00Z')),['2026-11-01','2026-11-02']);
 console.log(JSON.stringify({nativePlayerDaily:'passed',day,materialized:cold.results.length,rows:cold.results.reduce((n,x)=>n+x.rows,0),elapsedMs:Date.now()-started,reuse:reuse.results.length,report,revisionLock:true,legacyFallback:true}));
}catch(error){
 console.error(JSON.stringify({nativePlayerDaily:'failed',reason:error?.playerDailyReason||error?.code||'acceptance_failed',assertion:error?.code==='ERR_ASSERTION'?error.message:undefined}));
 process.exitCode=1;
}finally{await client.end();}
