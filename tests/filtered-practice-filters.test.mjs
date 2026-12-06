import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeFilteredPracticeFilters,compileFilteredPracticePredicate,createFilteredPracticeInventory,FILTERED_DAILY_PROTECTION_SQL} from '../worker/filtered-practice-filters.mjs';
const options={snapshotId:144,snapshotRevision:362,difficultyVersion:'gameplay-risk-v1',setIds:['fra']};
test('strict canonical validation, single-choice rarity and position, multi-choice Premier records',()=>{
  assert.deepEqual(normalizeFilteredPracticeFilters({premierRecord:['7-1','7-0','7-1'],trophyRarity:[]}),{premierRecord:['7-0','7-1']});
  assert.deepEqual(normalizeFilteredPracticeFilters({packRarity:['has-mythic','has-mythic']}),{packRarity:['has-mythic']});
  for(const raw of [null,[],{unsupported:['yes']},{packRarity:['bad']},{packRarity:['no-rares','has-mythic']},{pickPosition:['late','p1p2']},{trophyCardNames:[' A']},{trophyCardNames:['x\u0000']},JSON.parse('{"__proto__":["x"]}')])
    assert.throws(()=>normalizeFilteredPracticeFilters(raw),{status:400});
  assert.throws(()=>normalizeFilteredPracticeFilters({difficulty:['medium-split']},{difficultyVersion:'support-ratio-v1'}),{status:400});
});
test('OR within criteria, AND across criteria; bound names; Traditional records do not match Premier',()=>{
  const name="Foo's \"Card\"";
  const result=compileFilteredPracticePredicate({packRarity:['has-mythic'],pickPosition:['late'],trophyCardNames:[name],trophyRarity:['rare','mythic'],premierRecord:['7-0','7-1']},['seed']);
  assert.match(result.sql,/a\.pack_mythic>=1.*AND.*i\.pick_number>=7/);
  assert.match(result.sql,/a\.source_event_type='PremierDraft' AND a\.premier_record = ANY/);
  assert.ok(!result.sql.includes(name));
  assert.deepEqual(result.params,['seed',JSON.stringify(['7-0','7-1']),JSON.stringify([name]),JSON.stringify(['mythic','rare'])]);
});
test('count and single-pass sample use same protected scope and verify revision',async()=>{
  const calls=[];
  const query=async(sql,params)=>{
    calls.push({sql,params});
    return {rows:[{ok:true,picks:'12',drafts:'8',unknown_picks:'3',unscored:'0',selected:[{puzzle_id:'p',source_draft_hash:'s'}]}]};
  };
  const inv=createFilteredPracticeInventory(query,{...options,filters:{packRarity:['no-rares-or-mythics']}});
  assert.deepEqual(await inv.counts(),{matchingPicks:12,matchingDrafts:8,unknownPicks:3});
  assert.deepEqual(await inv.sample('seed',{size:1,excludedSources:['used'],excludedPuzzleIds:['old'],recentPuzzleIds:['recent']}),{matchingPicks:12,matchingDrafts:8,unknownPicks:3,selected:[{puzzle_id:'p',source_draft_hash:'s'}]});
  assert.equal(calls.length,2);
  for(const call of calls){
    assert.ok(call.sql.includes(FILTERED_DAILY_PROTECTION_SQL));
    assert.match(call.sql,/x\.puzzle_id=i\.puzzle_id/);assert.match(call.sql,/x\.source_draft_hash=i\.source_draft_hash/);
    assert.match(call.sql,/s\.revision=\$6::bigint/);
    assert.match(call.sql,/draft_run_filtered_practice_ready ready/);
    assert.match(call.sql,/eligible AS MATERIALIZED/);assert.match(call.sql,/i.set_id=ANY\(\$2::text\[\]\)/);
    assert.match(call.sql,/FROM eligible i LEFT JOIN/);assert.equal(call.params[1],'{fra}');
    assert.match(call.sql,/a\.pack_rare\+a\.pack_mythic=0/);
    assert.doesNotMatch(call.sql,/\bOFFSET\b/);
  }
  assert.match(calls[1].sql,/DISTINCT ON \(source_draft_hash\).*ORDER BY source_draft_hash,recent,ticket/);
  assert.match(calls[1].sql,/ORDER BY recent,ticket,puzzle_id/);
  assert.deepEqual(calls[1].params.slice(-5),['["used"]','["old"]','seed','["recent"]',1]);
});
test('unscored or stale scope fails closed; sets-only stays on existing selector',async()=>{
  for(const row of [{ok:true,picks:'0',drafts:'0',unknown_picks:'0',unscored:'1'},{ok:false,picks:'0',drafts:'0',unknown_picks:'0',unscored:'0'}]){
    const query=async()=>({rows:[row]});
    assert.throws(()=>createFilteredPracticeInventory(query,{...options,filters:{}}),/Sets-only/);
    const inv=createFilteredPracticeInventory(query,{...options,filters:{pickPosition:['early']}});
    await assert.rejects(()=>inv.counts(),{status:503});
    await assert.rejects(()=>inv.sample('seed'),{status:503});
  }
});

test('mana curve requires absolute count and calibrated nonland share',()=>{
 assert.match(compileFilteredPracticePredicate({packManaCurve:['cheap-heavy']}).sql,/a\.pack_cheap_spells>=3 AND 2\*a\.pack_cheap_spells>=a\.pack_nonland_spells/);
 assert.match(compileFilteredPracticePredicate({packManaCurve:['expensive-heavy']}).sql,/a\.pack_expensive_spells>=3 AND 3\*a\.pack_expensive_spells>=a\.pack_nonland_spells/);
});
