#!/usr/bin/env node
// #1986 aggregate cohort + two-way cluster diagnostics; no player identifiers.
// Fixed policies; retrospective exploratory intervals conditional on predictions.
import {Client} from 'pg';
import {DAY_SEGMENT_SQL} from './packone-player-difficulty-day-segment-panel.mjs';
import {environmentCalibration} from './packone-player-difficulty-environment-study.mjs';
if(!process.env.DATABASE_URL)throw Error('Private read-only DATABASE_URL required');
const client=new Client({connectionString:process.env.DATABASE_URL,statement_timeout:55000});await client.connect();
try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');if((await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only!=='on')throw Error('Read-only transaction required');const panel=await client.query(DAY_SEGMENT_SQL);const report=environmentCalibration(panel.rows,process.argv[2]||'env-color',{deep:true,maxIter:150});await client.query('ROLLBACK');console.log(JSON.stringify(report,null,2))}finally{await client.end()}
