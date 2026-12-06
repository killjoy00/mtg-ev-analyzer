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
if(!['person','replay'].includes(mode))throw Error('Expected person or replay');
const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:55000});await client.connect();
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
  const sets=['fra','hob','msh','sos','powered-cube'],inventory=[];
  for(const batch of [['fra','powered-cube'],['hob','msh','sos']])inventory.push(...(await client.query(inventoryChoiceSQL(frozen.fit,batch,144,480))).rows);
  report=environmentReplay(inventory,sets,120);
 }
 await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2));
}finally{await client.end()}
