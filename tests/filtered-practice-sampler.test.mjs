import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleFilteredPractice} from '../worker/filtered-practice-sampler.mjs';
const rows=Array.from({length:8},(_,i)=>({puzzle_id:'p'+i,source_draft_hash:'s'+i}));
test('one call, deterministic seed forwarded, only IDs exposed',async()=>{
 let calls=0;
 const inv={sample:async(seed,options)=>{calls++;assert.equal(seed,'seed');assert.equal(options.size,8);assert.deepEqual(options.recentPuzzleIds,['old']);return {matchingDrafts:12,matchingPicks:20,selected:rows.map(r=>({...r,trophy_name:'secret'}))};}};
 assert.deepEqual(await sampleFilteredPractice(inv,'seed',{recentPuzzleIds:['old']}),rows);assert.equal(calls,1);
});
test('insufficient inventory fails without relaxing filters',async()=>{
 await assert.rejects(()=>sampleFilteredPractice({sample:async()=>({matchingDrafts:7,matchingPicks:20,selected:rows.slice(0,7)})},'seed'),{status:409,matchingDrafts:7});
});
test('duplicate sources, duplicate puzzle IDs, invalid counts or partial result fail closed',async()=>{
 const bad=[{matchingDrafts:9,matchingPicks:8,selected:rows},{matchingDrafts:8,matchingPicks:8,selected:rows.slice(0,7)},{matchingDrafts:8,matchingPicks:8,selected:[...rows.slice(0,7),{...rows[7],source_draft_hash:'s0'}]},{matchingDrafts:8,matchingPicks:8,selected:[...rows.slice(0,7),{...rows[7],puzzle_id:'p0'}]}];
 for(const result of bad)await assert.rejects(()=>sampleFilteredPractice({sample:async()=>result},'seed'),{status:503});
});
test('rerolls cannot repeat hard-excluded puzzles or sources',async()=>{
 for(const opts of [{excludedSources:['s0']},{excludedPuzzleIds:['p0']}])await assert.rejects(()=>sampleFilteredPractice({sample:async()=>({matchingDrafts:1,matchingPicks:2,selected:[rows[0]]})},'reroll',{...opts,size:1}),{status:503});
 assert.deepEqual(await sampleFilteredPractice({sample:async()=>({matchingDrafts:1,matchingPicks:1,selected:[rows[0]]})},'reroll',{size:1}),[rows[0]]);
});
