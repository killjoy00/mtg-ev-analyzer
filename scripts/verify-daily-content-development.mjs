// Run only against an expiring development copy provisioned for this check.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {Client} from 'pg';
import {gameDateKey} from '../game-date.mjs';
import {buildDailySchedule,ensureDailySchedule} from '../worker/draft-run-daily.mjs';
import {generateDailyEnvironmentResults} from '../worker/daily-generation-results.mjs';
import {query} from '../worker/growth-function.js';
import {materializePlayerDaily,verifyPlayerDailies} from './packone-materialize-player-daily.mjs';
import {materializeDailyContent} from './packone-materialize-daily-content.mjs';
import {applyReleaseMigrations} from './apply-release-migrations.mjs';
import {loadPlayerDailyContext,playerDailyCacheDay} from '../worker/player-daily-model.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';

const mode=process.argv[2];
const migration=process.argv[3];
const database=process.env.DATABASE_URL;
const contentMode=process.env.PACK1_DAILY_CONTENT_CANDIDATE;
if(!['prepare','run'].includes(mode)||!database||!['development','on'].includes(contentMode)||
  process.env.PACK1_PLAYER_DAILY_SELECTION!=='on'||!/^br-[a-z0-9-]+$/.test(process.env.CI_BRANCH_ID??'')||
  ['br-orange-feather-ayps8kep','br-twilight-hill-ayffyd2b'].includes(process.env.CI_BRANCH_ID))
  throw Error('An isolated development branch and explicit candidate mode are required');
if(mode==='prepare'&&migration!=='migrations/0106_daily_content_cache.sql')throw Error('Expected the reviewed development migration');

const connect=async(application_name)=>{
  const client=new Client({connectionString:database,statement_timeout:120000,application_name});
  await client.connect();
  return client;
};

async function nextDays(client){
  const {rows}=await client.query(`SELECT TO_CHAR(day,'YYYY-MM-DD') AS day
   FROM generate_series($1::date,$1::date+interval '2 weeks',interval '1 day') d(day)
   WHERE NOT EXISTS(SELECT 1 FROM draft_run_schedules s WHERE s.day=d.day::date)
   ORDER BY day LIMIT 4`,[gameDateKey()]);
  assert.equal(rows.length,4);
  return rows.map(row=>row.day);
}

async function stored(client,day){
  return (await client.query(`SELECT environment,selection_rule,puzzle_ids,player_selection FROM draft_run_schedules
   WHERE day=$1::date ORDER BY environment`,[day])).rows;
}

async function checkFeatureRevision(client){
  await client.query('BEGIN');
  try{
    const {rows:[{revision}]}=await client.query('SELECT revision FROM draft_run_serving_revision WHERE singleton');
    const {rows:[feature]}=await client.query(`SELECT f.puzzle_id FROM draft_run_daily_content_cache d
      JOIN draft_run_player_daily_batches b ON b.id=d.batch_id
      JOIN draft_run_player_daily_predictions p ON p.batch_id=b.id
      JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1'
      WHERE b.serving_revision=$1::bigint AND pack1_rating_can_affect_serving(f.puzzle_id) LIMIT 1`,[revision]);
    assert.ok(feature);
    const edited=await client.query(`UPDATE draft_run_puzzle_selection_features
      SET credible_count=CASE WHEN credible_count=1 THEN 2 ELSE 1 END
      WHERE puzzle_id=$1 AND feature_version='stakes-v1'`,[feature.puzzle_id]);
    assert.equal(edited.rowCount,1);
    const {rows:[after]}=await client.query('SELECT revision FROM draft_run_serving_revision WHERE singleton');
    assert.equal(BigInt(after.revision),BigInt(revision)+1n,'Cached feature edit must invalidate the Daily content revision');
  }finally{await client.query('ROLLBACK');}
}

async function checkNormal(client,day){
  const coldStart=performance.now();
  const generated=await generateDailyEnvironmentResults(day,(date,environment)=>ensureDailySchedule(query,date,environment));
  const generationMs=Math.round(performance.now()-coldStart);
  assert.equal(generated.length,3);
  assert.ok(generated.every(row=>row.status==='created'),'All three native schedules must be created');
  const rows=await stored(client,day);
  assert.ok(rows.every(row=>row.puzzle_ids.length===8&&row.selection_rule.endsWith('+daily-content-v1')&&
    row.player_selection.content.cap_stage===0&&row.player_selection.repeat_tier==='decision_and_source'),
  'Published schedules must carry the candidate receipt, ordinary cap and strict repeat tier');
  const {rows:[distinct]}=await client.query(`SELECT count(DISTINCT p.source_draft_hash)::int AS sources
   FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) q(id)
   JOIN draft_run_verified_puzzles p ON p.puzzle_id=q.id WHERE s.day=$1::date`,[day]);
  assert.equal(distinct.sources,24);
  const warmStart=performance.now();
  const replay=await generateDailyEnvironmentResults(day,(date,environment)=>ensureDailySchedule(query,date,environment));
  const warmMs=Math.round(performance.now()-warmStart);
  assert.ok(replay.every(row=>row.status==='already_exists'));
  assert.deepEqual(await stored(client,day),rows);
  return {rows,generationMs,warmMs,generated};
}

async function checkRace(observer,day){
  const blocker=await connect('pack1-daily-revision-writer');
  let overlapped=false,writeRejected=false;
  try{
    const build=await buildDailySchedule(async(sql,params)=>{
      if(overlapped||!sql.startsWith('INSERT INTO draft_run_schedules')||!sql.includes('FOR SHARE'))return query(sql,params);
      assert.ok(JSON.parse(params[10]).content,'Race must reach the guarded candidate INSERT');
      await blocker.query('BEGIN');
      const changed=await blocker.query(`UPDATE draft_run_puzzle_ratings SET findability=1
       WHERE puzzle_id=$1 AND difficulty_version=$2 AND findability<.975`,[JSON.parse(params[3])[0],DRAFT_RUN_DIFFICULTY_VERSION]);
      assert.equal(changed.rowCount,1,'Race fixture must cross the raw V7 cutoff');
      const {rows:[{pid}]}=await blocker.query('SELECT pg_backend_pid() AS pid');
      const pending=query(sql,params).then(result=>({result}),error=>({error}));
      try{
        const deadline=Date.now()+10000;
        while(Date.now()<deadline&&!overlapped){
          const {rows:[{waiting}]}=await observer.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
           WHERE $1::int=ANY(pg_blocking_pids(pid)) AND query LIKE 'INSERT INTO draft_run_schedules%') AS waiting`,[pid]);
          overlapped=waiting;
          if(!overlapped)await pause(75);
        }
        assert.ok(overlapped,'The candidate INSERT must wait on the revision writer');
        await blocker.query('COMMIT');
      }catch(error){await blocker.query('ROLLBACK');throw error;}
      const outcome=await pending;
      if(outcome.error)throw outcome.error;
      assert.equal(outcome.result.rowCount,0,'The blocked stale candidate cannot publish');
      writeRejected=true;
      return outcome.result;
    },day,'mixed');
    assert.equal(build.created,true,'The safe fallback still supplies a Daily');
    const rows=await stored(observer,day);
    assert.equal(rows.length,1);
    assert.equal(rows[0].player_selection?.fallback_reason,'serving_revision_changed');
    assert.equal(overlapped&&writeRejected,true);
    return {overlapped,writeRejected,safeFallback:true};
  }finally{await blocker.end();}
}

try{
  if(mode==='prepare'){
    const client=await connect('pack1-daily-content-prepare');
    try{
      const baseline=JSON.parse(readFileSync(new URL('../migrations/baseline.json',import.meta.url),'utf8'));
      const first=await applyReleaseMigrations(client,{plan:'player-daily-content-release',baseline});
      const retry=await applyReleaseMigrations(client,{plan:'player-daily-content-release',baseline});
      assert.equal(first.applied+first.skipped,1);
      assert.deepEqual(retry,{applied:0,skipped:1});
      const days=await nextDays(client);
      const covered=new Set();
      for(const day of days){
        const ctx=await loadPlayerDailyContext((sql,params)=>client.query(sql,params),{day,
          corpusVersion:DRAFT_RUN_CORPUS_VERSION,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,
          servingPolicyVersion:SERVING_POLICY_VERSION});
        const key=`${playerDailyCacheDay(day)}:${ctx.calendarHash}:${ctx.servingRevision}`;
        if(covered.has(key))continue;
        const {content}=await materializePlayerDaily(client,day,{content:true});
        const reused=await materializeDailyContent(client,day);
        assert.equal(content.length,3);
        assert.ok(reused.length===3&&reused.every(row=>row.reused));
        console.log(JSON.stringify({stage:'content_cache_ready',result:content}));
        covered.add(key);
      }
      const preflight=await verifyPlayerDailies(client,new Date(days[0]+'T20:00:00Z'),{content:true});
      assert.ok(preflight.verified&&preflight.results[0].results.length===3&&
        preflight.results[0].results.every(row=>row.contentVersion==='daily-content-v1'));
      await checkFeatureRevision(client);
      console.log(JSON.stringify({stage:'content_release_preflight',migrationReused:true,catalogReused:true,featureInvalidation:true,verifiedEnvironments:3}));
    }finally{await client.end();}
  }else{
    // The first statement uses the same Neon HTTP adapter as the deployed
    // worker. No prepared client connection is reused on the cold path.
    const coldBoot=performance.now();
    const {rows}=await query(`SELECT TO_CHAR(day,'YYYY-MM-DD') AS day
     FROM generate_series($1::date,$1::date+interval '2 weeks',interval '1 day') d(day)
     WHERE NOT EXISTS(SELECT 1 FROM draft_run_schedules s WHERE s.day=d.day::date) ORDER BY day LIMIT 4`,[gameDateKey()]);
    const firstReadMs=Math.round(performance.now()-coldBoot);
    assert.equal(rows.length,4);
    const [day,warmDay,rollbackDay,raceDay]=rows.map(row=>row.day);
    const observer=await connect('pack1-daily-content-observer');
    try{
      const normal=await checkNormal(observer,day);
      const warm=await checkNormal(observer,warmDay);
      delete process.env.PACK1_DAILY_CONTENT_CANDIDATE;
      assert.equal((await ensureDailySchedule(query,day,'mixed')).created,false);
      assert.deepEqual(await stored(observer,day),normal.rows);
      assert.equal((await ensureDailySchedule(query,rollbackDay,'mixed')).created,true);
      const baseline=await stored(observer,rollbackDay);
      assert.equal(baseline[0].player_selection.strategy,'player');
      assert.equal(baseline[0].player_selection.content,undefined);
      process.env.PACK1_DAILY_CONTENT_CANDIDATE=contentMode;
      const race=await checkRace(observer,raceDay);
      console.log(JSON.stringify({stage:'daily_content_native_accepted',firstReadMs,
        coldGenerationMs:normal.generationMs,warmGenerationMs:warm.generationMs,
        repeatReadMs:warm.warmMs,rollback:true,race,generated:normal.generated}));
    }finally{await observer.end();}
  }
}catch(error){
  console.error(JSON.stringify({stage:`daily_content_${mode}_failed`,reason:error?.name==='AssertionError'?error.message.split('\n')[0]:
    error?.playerDailyReason??error?.pgCode??error?.code??'unexpected_failure'}));
  process.exitCode=1;
}
