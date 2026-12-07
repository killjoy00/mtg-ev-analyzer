import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleFilteredPractice,NOT_ENOUGH_PICKS_MESSAGE} from '../worker/filtered-practice-sampler.mjs';
const rows=Array.from({length:8},(_,i)=>({puzzle_id:'p'+i,source_draft_hash:'s'+i}));
test('one call, deterministic seed forwarded, only IDs exposed',async()=>{
 let calls=0;
 const inv={sample:async(seed,options)=>{calls++;assert.equal(seed,'seed');assert.equal(options.size,8);assert.deepEqual(options.recentPuzzleIds,['old']);return {selected:rows.map(r=>({...r,trophy_name:'secret'}))};}};
 assert.deepEqual(await sampleFilteredPractice(inv,'seed',{recentPuzzleIds:['old']}),rows);assert.equal(calls,1);
});
test('too few matching drafts fails without relaxing filters, in plain words',async()=>{
 await assert.rejects(()=>sampleFilteredPractice({sample:async()=>({selected:rows.slice(0,7)})},'seed'),error=>error.status===409&&error.message===NOT_ENOUGH_PICKS_MESSAGE&&!/draft|inventory|source|database/i.test(error.message));
});
test('duplicate sources, duplicate puzzle IDs or malformed results fail closed',async()=>{
 const bad=[{},{selected:null},{selected:[...rows,{puzzle_id:'p9',source_draft_hash:'s9'}]},{selected:[...rows.slice(0,7),{...rows[7],source_draft_hash:'s0'}]},{selected:[...rows.slice(0,7),{...rows[7],puzzle_id:'p0'}]},{selected:[...rows.slice(0,7),{source_draft_hash:'s7'}]}];
 for(const result of bad)await assert.rejects(()=>sampleFilteredPractice({sample:async()=>result},'seed'),{status:503});
});
test('rerolls cannot repeat hard-excluded puzzles or sources',async()=>{
 for(const opts of [{excludedSources:['s0']},{excludedPuzzleIds:['p0']}])await assert.rejects(()=>sampleFilteredPractice({sample:async()=>({selected:[rows[0]]})},'reroll',{...opts,size:1}),{status:503});
 assert.deepEqual(await sampleFilteredPractice({sample:async()=>({selected:[rows[0]]})},'reroll',{size:1}),[rows[0]]);
});
