import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFilteredPracticeFilters,compileFilteredPracticePredicate,createFilteredPracticeInventory} from '../worker/filtered-practice-filters.mjs';
test('strict validation, canonical ordering, empty selections and versioned medium',()=>{
  assert.deepEqual(normalizeFilteredPracticeFilters({packRarity:['has-mythic','no-rares','has-mythic'],trophyRarity:[]}),{packRarity:['has-mythic','no-rares']});
  for(const raw of [null,[],{unsupported:['yes']},{packRarity:['bad']},{trophyCardNames:[' A']},{trophyCardNames:['x\u0000']},JSON.parse('{"__proto__":["x"]}')])
    assert.throws(()=>normalizeFilteredPracticeFilters(raw),{status:400});
  assert.throws(()=>normalizeFilteredPracticeFilters({difficulty:['medium-split']},{difficultyVersion:'support-ratio-v1'}),{status:400});
});
test('OR within a criterion, AND across criteria; names are bound, not interpolated',()=>{
  const name="Foo's \\"Card\\"";
  const result=compileFilteredPracticePredicate({packRarity:['no-rares','has-mythic'],pickPosition:['late'],trophyCardNames:[name]},['seed']);
  assert.match(result.sql,/a\.pack_mythic>=1.*OR.*a\.pack_rare=0/);
  assert.match(result.sql,/AND.*i\.pick_number>=7/);
  assert.ok(!result.sql.includes(name));
  assert.deepEqual(result.params,['seed',JSON.stringify([name])]);
});
test('adapter uses one parameterized predicate and C order; exposes only IDs',async()=>{
  const calls=[];
  const query=async(sql,params)=>{
    calls.push({sql,params});
    if(sql.includes(' AS picks'))return {rows:[{picks:'12',drafts:'8',unknown_picks:'3',unscored:'0'}]};
    if(sql.includes(' AS n'))return {rows:[{n:'7'}]};
    return {rows:[{puzzle_id:'p',source_draft_hash:'s'}]};
  };
  const inv=createFilteredPracticeInventory(query,{snapshotId:144,difficultyVersion:'gameplay-risk-v1',setIds:['fra'],filters:{packRarity:['no-rares-or-mythics']}});
  assert.deepEqual(await inv.counts(),{matchingPicks:12,matchingDrafts:8,unknownPicks:3});
  assert.equal(await inv.countPuzzles({excludedSources:['src']}),7);
  assert.deepEqual(await inv.puzzleAt({excludedPuzzleIds:['old']},0),{puzzle_id:'p',source_draft_hash:'s'});
  assert.ok(calls.every(c=>c.sql.includes('a.pack_rare+a.pack_mythic=0')&&c.sql.includes('i.snapshot_id=$1::bigint')));
  assert.match(calls[2].sql,/ORDER BY i\.puzzle_id COLLATE "C" OFFSET/);
  assert.ok(!calls[2].sql.includes('a.trophy_name'));
  assert.deepEqual(calls[1].params.at(-1),JSON.stringify(['src']));
});
test('unscored scope fails closed and sets-only requests stay out of the adapter',async()=>{
  const query=async()=>({rows:[{picks:'0',drafts:'0',unknown_picks:'0',unscored:'1'}]});
  const options={snapshotId:144,difficultyVersion:'gameplay-risk-v1',setIds:['fra']};
  assert.throws(()=>createFilteredPracticeInventory(query,{...options,filters:{}}),/Sets-only/);
  const inv=createFilteredPracticeInventory(query,{...options,filters:{pickPosition:['early']}});
  await assert.rejects(()=>inv.counts(),{status:503});
});
