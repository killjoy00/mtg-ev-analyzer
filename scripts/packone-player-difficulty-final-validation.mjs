#!/usr/bin/env node
// #1986 reproducible read-only validation runners. No production writes, no
// person IDs or puzzle-level assignments in stdout. Run with private DB URL.
import {Client} from 'pg';
import {readFile} from 'node:fs/promises';
import {environmentCalibration} from './packone-player-difficulty-environment-study.mjs';
import {KEYED_DAY_SEGMENT_SQL,personClusterSQL} from './packone-player-difficulty-person-cluster.mjs';
import {inventoryChoiceSQL} from './packone-player-difficulty-env-inventory.mjs';
import {environmentReplay} from './packone-player-difficulty-env-replay.mjs';
if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
const mode=process.argv[2]||'person';
if(!['person','replay','full-availability','full-replay'].includes(mode))throw Error('Expected person, replay, full-availability or full-replay');
const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:mode.startsWith('full-')?300000:55000});await client.connect();
try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');
 let report;
 if(mode==='person'){
  const panel=await client.query(KEYED_DAY_SEGMENT_SQL);
  const r=environmentCalibration(panel.rows,'env-color',{cold:false,maxIter:150,auditLabels:true,policyNames:['fixed','combined-2-8']});
  const labels=r.auditLabels,query=personClusterSQL(labels),out=(await client.query(query)).rows;
  const expected=new Map;
  for(const l of labels)for(const env of [l.env,'all']){const k=[l.scope,l.policy,env,l.bucket].join('|');expected.set(k,(expected.get(k)||0)+l.n);}
  for(const row of out)if(+row.n1!==expected.get([row.scope,row.policy,row.env,row.b1].join('|'))||+row.n2!==expected.get([row.scope,row.policy,row.env,row.b2].join('|')))throw Error('Repeated-player counts do not reconcile');
  report={answers:r.cohort.all.answers,labelCount:labels.length,personCluster:out};
 }else{
  const frozen=JSON.parse(await readFile(new URL('../research/player-calibration-env-color-replay-fit.json',import.meta.url),'utf8'));
  const full=mode.startsWith('full-'),snapshot=144,latestSet='fra',inventory=[];
  const sets=full?(await client.query(`SELECT e.set_id FROM draft_run_environment_policy e WHERE e.status='Live' AND (e.regular_run OR e.set_id='powered-cube') AND EXISTS (SELECT 1 FROM draft_run_serving_inventory i WHERE i.snapshot_id=$1 AND i.set_id=e.set_id) ORDER BY e.release_date DESC NULLS LAST,e.set_id`,[snapshot])).rows.map(r=>r.set_id):['fra','hob','msh','sos','powered-cube'];
  if(!sets.includes(latestSet)||!sets.includes('powered-cube')||sets.filter(s=>s!=='powered-cube')[0]!==latestSet)throw Error('Pinned research Latest Set does not match snapshot; do not reinterpret a new set as FRA');
  if(full){
   // Full inventory, per-set batches rather than one unbounded query. No
   // pre-classification sample cap. Private rows stay in memory only.
   for(const set of sets)inventory.push(...(await client.query(inventoryChoiceSQL(frozen.fit,[set],snapshot,null,{latestSet,aggregateOnly:mode==='full-availability'}))).rows);
  }else for(const batch of [['fra','powered-cube'],['hob','msh','sos']])inventory.push(...(await client.query(inventoryChoiceSQL(frozen.fit,batch,snapshot,480,{latestSet}))).rows);
  if(mode==='full-availability'){
   const groups=new Map(inventory.map(r=>[[r.arm,r.set_id,r.env,r.round,r.slot].join(':'),r]));
   const windows=[];
   for(const arm of ['baseline','combined'])for(const set of sets)for(const env of set==='powered-cube'?['powered-cube']:set===latestSet?['mixed','latest']:['mixed'])for(let round=1;round<=8;round++){
    const slots=['normal','split',...(round<=5?['easy']:[]),...(round>=(arm==='baseline'?6:2)?['hard']:[])];
    for(const slot of slots){const row=groups.get([arm,set,env,round,slot].join(':'));windows.push({arm,set,env,round,slot,n:+(row?.n??0),sources:+(row?.sources??0)});}
   }
   report={snapshot,latestSet,sets,coverage:windows,zero:windows.filter(w=>!w.n),under16:windows.filter(w=>w.sources>0&&w.sources<16)};
  }else report={snapshot,latestSet,uncapped:full,...environmentReplay(inventory,sets,120)};
 }
 await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2));
}finally{await client.end()}
