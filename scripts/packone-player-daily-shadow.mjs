#!/usr/bin/env node
// #1986 read-only shadow schedule. No schedule writes, no private candidate
// identities in stdout. Only sets selected by the existing planner are read.
import {Client} from 'pg';
import {readFile} from 'node:fs/promises';
import {planPlayerDaily,choosePlayerDaily,summarizePlayerDaily} from '../worker/player-daily-shadow.mjs';
import {shadowCandidateSQL} from './packone-player-difficulty-env-inventory.mjs';
import {liveRegularSets} from '../daily-selection.mjs';
import {releaseCalendar} from '../worker/player-daily-recency.mjs';
import {validateRecencyFit,FEATURE_NAMES_43,RECENCY_CALIBRATION_VERSION} from '../worker/player-daily-calibration.mjs';
if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
const day=process.argv[2]||'2026-12-06',seed=process.argv[3]||'1986-shadow-smoke',snapshot=144;
const frozen=JSON.parse(await readFile(new URL('../research/player-calibration-rank-age-env-43-fit.json',import.meta.url),'utf8'));
validateRecencyFit(frozen.fit);
if(frozen.modelVersion!==RECENCY_CALIBRATION_VERSION||frozen.policyVersion!=='combined-2-8'||JSON.stringify(frozen.featureNames)!==JSON.stringify(FEATURE_NAMES_43))throw Error('Unexpected frozen Daily model or policy');
const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:120000});
await client.connect();
try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');
 const metadata=(await client.query("SELECT e.set_id,e.release_date::text,e.set_name,e.status,e.regular_run FROM draft_run_environment_policy e WHERE e.status='Live' AND (e.regular_run OR e.set_id='powered-cube') AND EXISTS (SELECT 1 FROM draft_run_serving_inventory i WHERE i.snapshot_id=$1 AND i.set_id=e.set_id)",[snapshot])).rows;
 const latestSet=liveRegularSets(metadata,day)[0]?.set_id;
 if(latestSet!=='fra')throw Error('Pinned research Latest Set changed; this smoke does not extrapolate to new sets');
 if(metadata.some(e=>e.regular_run&&!e.release_date))throw Error('Live regular set missing release date');
 const calendar=releaseCalendar((await client.query("SELECT DISTINCT release_date::text release_date FROM draft_run_environment_policy WHERE set_id<>'powered-cube' AND regular_run AND release_date IS NOT NULL ORDER BY 1")).rows.map(x=>x.release_date));
 const recency={day,releaseDates:calendar,setReleaseDates:Object.fromEntries(metadata.filter(e=>e.regular_run).map(e=>[e.set_id,e.release_date]))};
 const report=[],sources=new Set,decisions=new Set,easy=new Set;
 for(const environment of ['mixed','latest','powered-cube']){
  const started=Date.now(),plan=planPlayerDaily({metadata,day,environment,seed:seed+':'+environment}),rows=[];
  for(const set of new Set(plan.sets))rows.push(...(await client.query(shadowCandidateSQL(frozen.fit,[set],snapshot,{environment,day,latestSet,recency}))).rows);
  const selected=choosePlayerDaily(plan,rows,{excludeSources:sources,excludeDecisions:decisions,recentEasyAnswers:easy});
  for(const r of selected){
   sources.add(r.source_draft_hash);decisions.add(r.source_draft_hash+':'+(r.round+(environment==='powered-cube'?1:0)));
   if(r.slot==='easy'&&environment!=='powered-cube')easy.add(r.set_id+':'+r.card);
  }
  report.push({...summarizePlayerDaily(plan,selected),elapsedMs:Date.now()-started});
 }
 await client.query('ROLLBACK');console.log(JSON.stringify({snapshot,model:frozen.modelVersion,policy:frozen.policyVersion,bounds:frozen.fit.bounds,day,report,crossEnvironmentUniqueSources:sources.size},null,2));
}finally{await client.end();}
