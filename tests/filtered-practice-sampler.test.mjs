import test from 'node:test';
import assert from 'node:assert/strict';
import {sampleFilteredPractice} from '../worker/filtered-practice-sampler.mjs';

function fixture(rows) {
  const matches=({excludedSources,excludedPuzzleIds})=>rows.filter(row=>!excludedSources.includes(row.source_draft_hash)&&!excludedPuzzleIds.includes(row.puzzle_id)).sort((a,b)=>a.puzzle_id<b.puzzle_id?-1:a.puzzle_id>b.puzzle_id?1:0);
  return {
    countSources:async scope=>new Set(matches(scope).map(row=>row.source_draft_hash)).size,
    countPuzzles:async scope=>matches(scope).length,
    puzzleAt:async (scope,offset)=>matches(scope)[offset],
  };
}
function rowsFor(n) {
  return Array.from({length:n},(_,i)=>[1,2].map(pick=>({puzzle_id:`p${i}-${pick}`,source_draft_hash:`d${i}`,pick_number:pick,band:'hard'}))).flat();
}
function rng(seed=37) {
  return ()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
}

test('eight picks may share one position and difficulty, with no repeated source',async()=>{
  const rows=rowsFor(12).filter(row=>row.pick_number===2),inventory=fixture(rows);
  const a=await sampleFilteredPractice(inventory,rng()),b=await sampleFilteredPractice(inventory,rng());
  assert.deepEqual(a,b);
  assert.equal(a.length,8);
  assert.equal(new Set(a.map(row=>row.source_draft_hash)).size,8);
  assert.equal(new Set(a.map(row=>row.puzzle_id)).size,8);
  assert.ok(a.every(row=>row.pick_number===2&&row.band==='hard'));
});
test('multiple puzzles per source never inflate inventory sufficiency',async()=>{
  await assert.rejects(sampleFilteredPractice(fixture(rowsFor(7)),rng()),e=>e.status===409&&e.matchingDrafts===7);
});
test('recent puzzles are avoided when eight fresh sources exist',async()=>{
  const rows=rowsFor(10),recent=rows.filter(row=>row.pick_number===1).map(row=>row.puzzle_id);
  const a=await sampleFilteredPractice(fixture(rows),rng(),{recentPuzzleIds:recent});
  assert.ok(a.every(row=>!recent.includes(row.puzzle_id)));
});
test('repeat fallback uses only the necessary number and never reuses a source',async()=>{
  const rows=rowsFor(10),recent=rows.filter(row=>Number(row.source_draft_hash.slice(1))>=3).map(row=>row.puzzle_id);
  const a=await sampleFilteredPractice(fixture(rows),rng(),{recentPuzzleIds:recent});
  assert.equal(a.filter(row=>recent.includes(row.puzzle_id)).length,5);
  assert.equal(new Set(a.map(row=>row.source_draft_hash)).size,8);
});
test('rerolls respect hard exclusions even during repeat fallback',async()=>{
  const rows=rowsFor(10),excludedSources=Array.from({length:8},(_,i)=>'d'+i);
  const a=await sampleFilteredPractice(fixture(rows),rng(),{size:1,excludedSources,excludedPuzzleIds:['p8-1','p8-2','p9-1'],recentPuzzleIds:['p9-2']});
  assert.equal(a[0].puzzle_id,'p9-2');
  await assert.rejects(sampleFilteredPractice(fixture(rows),rng(),{size:1,excludedSources:[...excludedSources,'d8','d9']}),e=>e.status===409);
});
test('stale or inconsistent inventory fails closed',async()=>{
  const inventory={countSources:async()=>8,countPuzzles:async()=>8,puzzleAt:async()=>({puzzle_id:'duplicate',source_draft_hash:'same'})};
  await assert.rejects(sampleFilteredPractice(inventory,rng()),e=>e.status===503);
});
test('offsets draw across the entire matching puzzle inventory, not a capped prefix',async()=>{
  const rows=rowsFor(100),a=await sampleFilteredPractice(fixture(rows),()=>0.99999,{size:1});
  assert.equal(a[0].puzzle_id,'p99-2');
});
