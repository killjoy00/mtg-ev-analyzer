#!/usr/bin/env node
// #1986 reproducible read-only validation runners. No production writes, no
// person IDs or puzzle-level assignments in stdout. Run with private DB URL.
import {Client} from 'pg';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {FEATURE_NAMES_43,RECENCY_CALIBRATION_VERSION} from '../worker/player-daily-calibration.mjs';
import {releaseCalendar} from '../worker/player-daily-recency.mjs';
import {environmentCalibration} from './packone-player-difficulty-environment-study.mjs';
import {KEYED_DAY_SEGMENT_SQL,personClusterSQL} from './packone-player-difficulty-person-cluster.mjs';
import {inventoryChoiceSQL} from './packone-player-difficulty-env-inventory.mjs';
import {environmentReplay} from './packone-player-difficulty-env-replay.mjs';
if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
const mode=process.argv[2]||'person';
if(!['person','person-recency','replay','full-availability','full-replay'].includes(mode))throw Error('Expected person, person-recency, replay, full-availability or full-replay');
const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:mode.startsWith('full-')?300000:55000});await client.connect();
try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');
 let report;
 if(mode==='person'||mode==='person-recency'){
  const panel=await client.query(KEYED_DAY_SEGMENT_SQL);
  const recency=mode==='person-recency',dates=recency?releaseCalendar((await client.query("SELECT DISTINCT release_date::text release_date FROM draft_run_environment_policy WHERE set_id<>'powered-cube' AND regular_run AND release_date IS NOT NULL ORDER BY 1")).rows.map(x=>x.release_date)):[];
  const opts=recency?{auditSpec:{rank:true,age:true,env:true,color:true},releaseDates:dates,cold:false,maxIter:150,clampRecency:true,deep:true,auditLabels:true,policyNames:['combined-2-8','combined-4-8']}:{cold:false,maxIter:150,auditLabels:true,policyNames:['fixed','combined-2-8']};
  const model=recency?RECENCY_CALIBRATION_VERSION:'env-color';
  const r=environmentCalibration(panel.rows,model,opts);
  const labels=r.auditLabels,query=personClusterSQL(labels),out=(await client.query(query)).rows;
  const expected=new Map;
  for(const l of labels)for(const env of [l.env,'all']){const k=[l.scope,l.policy,env,l.bucket].join('|'),v=expected.get(k)||[0,0,0];v[0]+=l.n;v[1]+=l.tm;v[2]+=l.earned;expected.set(k,v);}
  for(const row of out)for(const i of [1,2]){const v=expected.get([row.scope,row.policy,row.env,row['b'+i]].join('|'));if(!v||+row['n'+i]!==v[0]||+row['tm'+i]!==v[1]||+row['earned'+i]!==v[2])throw Error('Repeated-player totals do not reconcile');}
  report={answers:r.cohort.all.answers,labelCount:labels.length,personCluster:out,exactReconciliation:true};
  if(recency){
   if(out.length!==32)throw Error('Incomplete recency paired-player comparison');
   const pair=policy=>out.find(x=>x.scope==='full'&&x.policy===policy&&x.env==='mixed'&&x.b1==='normal');
   const a=pair('combined-2-8'),b=pair('combined-4-8');
   if(!a||!b||a.paired_s==null||b.paired_s==null)throw Error('Missing predeclared decision comparison');
   const selectedPolicy=+a.paired_s>0?'combined-2-8':+b.paired_s>0?'combined-4-8':null;
   const fitted=environmentCalibration(panel.rows,model,{...opts,fitOnly:true});
   report={...report,model,selectedPolicy,featureNames:FEATURE_NAMES_43,releaseDates:dates,trainingReleaseCalendarSha256:createHash('sha256').update(dates.join(',')).digest('hex'),fit:fitted.fit,cohort:r.cohort,clampAudit:r.clampAudit,diagnostics:r.diagnostics,metrics:r.metrics,policies:r.policies};
  }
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
