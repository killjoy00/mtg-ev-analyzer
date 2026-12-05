import fs from 'node:fs';
import assert from 'node:assert/strict';
import {corpusDatabase} from './neon-corpus-db.mjs';
import {DRAFT_RUN_CORPUS_VERSION as parent} from '../draft-run.mjs';
import {TRADITIONAL_V7_PHASE2_COMPONENT_VERSION as component} from '../corpus-components.mjs';
import {v7AdditionSets} from './verify-v7-traditional-addition.mjs';
const query=corpusDatabase(process.argv[2]),file=process.argv[3];
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const parentState=(await query("SELECT count(*)::int puzzles,md5(string_agg(puzzle_id||md5(payload::text),',' ORDER BY puzzle_id)) payload_hash FROM draft_run_verified_puzzles WHERE corpus_version=$1 AND set_id='powered-cube'",[parent])).rows[0];
const schedules=(await query("SELECT day::text||'|'||environment id,corpus_version,puzzle_ids,scoring_version,selection_version FROM draft_run_schedules ORDER BY day,environment")).rows.map(r=>({...r,puzzle_ids:parse(r.puzzle_ids)}));
const additionsOnly=process.argv.includes('--v7-additions');
const retained=additionsOnly?[]:null;
if(retained) {
 const tables=(await query('SELECT DISTINCT set_id FROM draft_run_verified_puzzles ORDER BY set_id')).rows;
 for(const {set_id} of tables) {
  // Separate the full-payload hash reads by set so no request scans every corpus.
  const {rows}=await query(`SELECT p.set_id,p.corpus_version,count(*)::int n,
   md5(string_agg(p.puzzle_id||md5(p.payload::text),',' ORDER BY p.puzzle_id)) AS fingerprint
   FROM draft_run_verified_puzzles p WHERE p.set_id=$1 AND NOT ($2 AND p.corpus_version=$3)
   GROUP BY p.set_id,p.corpus_version ORDER BY p.corpus_version`,[set_id,v7AdditionSets.includes(set_id),component]);
  retained.push(...rows);
 }
}
if(process.argv.includes('--capture'))fs.writeFileSync(file,JSON.stringify({parentState,schedules,retained}));
else {
 const before=JSON.parse(fs.readFileSync(file));
 assert.deepEqual(parentState,before.parentState,'Existing Premier Cube payloads unchanged');
 if(retained&&JSON.stringify(retained)!==JSON.stringify(before.retained))throw Error('Existing puzzle counts or payloads changed');
 const now=new Map(schedules.map(r=>[r.id,r]));
 for(const s of before.schedules)assert.deepEqual(now.get(s.id),s,'Existing universal Daily remains fixed: '+s.id);
 console.log(JSON.stringify({premier_cube_puzzles_preserved:Number(parentState.puzzles),existing_dailies_preserved:before.schedules.length,
  ...(retained?{existing_puzzles_preserved:retained.reduce((total,row)=>total+Number(row.n),0)}:{}),payload_hash:parentState.payload_hash}));
}
