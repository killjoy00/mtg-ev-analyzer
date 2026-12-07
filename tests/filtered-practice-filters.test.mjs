import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {normalizeFilteredPracticeFilters,compileFilteredPracticePredicate,compileFilteredPracticeMatrixPredicate,createFilteredPracticeInventory,
  filteredPracticeMatrixSql,FILTER_BIT_LAYOUT,FILTER_MATRIX_WORDS,FILTER_LAYOUT_SHA256,FILTERED_DAILY_PROTECTION_SQL} from '../worker/filtered-practice-filters.mjs';
import {MATRIX_MIGRATION} from '../scripts/generate-filtered-practice-matrix-sql.mjs';
const options={snapshotId:144,snapshotRevision:362,difficultyVersion:'gameplay-risk-v1',setIds:['fra']};
test('strict canonical validation, single-choice rarity, multi-choice positions and Premier records',()=>{
  assert.deepEqual(normalizeFilteredPracticeFilters({premierRecord:['7-1','7-0','7-1'],trophyRarity:[]}),{premierRecord:['7-0','7-1']});
  assert.deepEqual(normalizeFilteredPracticeFilters({packRarity:['has-mythic','has-mythic']}),{packRarity:['has-mythic']});
  assert.deepEqual(normalizeFilteredPracticeFilters({pickPosition:['late','p1p2']}),{pickPosition:['late','p1p2']});
  for(const raw of [null,[],{unsupported:['yes']},{packRarity:['bad']},{packRarity:['no-rares','has-mythic']},{packRarity:['no-rares-or-mythics']},{trophyLand:['land']},{deckColorCount:['mono']},{trophyCardNames:[' A']},{trophyCardNames:['x\u0000']},JSON.parse('{"__proto__":["x"]}')])
    assert.throws(()=>normalizeFilteredPracticeFilters(raw),{status:400});
  assert.throws(()=>normalizeFilteredPracticeFilters({difficulty:['medium-split']},{difficultyVersion:'support-ratio-v1'}),{status:400});
});
test('direct predicate: OR within criteria, AND across criteria, bound names, Premier records need Premier events',()=>{
  const name="Foo's \"Card\"";
  const result=compileFilteredPracticePredicate({packRarity:['has-mythic'],pickPosition:['late'],trophyCardNames:[name],trophyRarity:['rare','mythic'],premierRecord:['7-0','7-1']},['seed']);
  assert.match(result.sql,/a\.pack_mythic>=1.*AND.*i\.pick_number>=7/);
  assert.match(result.sql,/a\.source_event_type='PremierDraft' AND a\.premier_record='7-0'\) OR \(a\.source_event_type='PremierDraft' AND a\.premier_record='7-1'/);
  assert.ok(!result.sql.includes(name));
  assert.deepEqual(result.params,['seed',JSON.stringify([name])]);
  assert.match(compileFilteredPracticePredicate({packConcentratedColors:['G']}).sql,/a\.pack_nonland_spells>0 AND 2\*a\.pack_color_spells\[5\]>=1\*a\.pack_nonland_spells/);
  assert.match(compileFilteredPracticePredicate({packManaCurve:['cheap-heavy']}).sql,/a\.pack_cheap_spells>=3 AND 2\*a\.pack_cheap_spells>=a\.pack_nonland_spells/);
  assert.match(compileFilteredPracticePredicate({packManaCurve:['expensive-heavy']}).sql,/a\.pack_expensive_spells>=3 AND 3\*a\.pack_expensive_spells>=a\.pack_nonland_spells/);
});
test('matrix predicate binds one mask per criterion and never inlines player text',()=>{
  const params=[],name="x' OR TRUE --";
  const p=compileFilteredPracticeMatrixPredicate({trophyRarity:['rare','mythic'],packCardNames:[name],deckCardNames:['Island']},params);
  assert.equal(params.length,3);
  const mask=params.find(x=>/^-?[0-9]+$/.test(x)),at='$'+(params.indexOf(mask)+1),names='$'+(params.indexOf('{"x\' OR TRUE --"}')+1),deck='$'+(params.indexOf('{"Island"}')+1);
  const rare=FILTER_BIT_LAYOUT.find(b=>b.criterion==='trophyRarity'&&b.option==='rare'),mythic=FILTER_BIT_LAYOUT.find(b=>b.criterion==='trophyRarity'&&b.option==='mythic');
  assert.equal(rare.word,mythic.word);
  assert.equal(BigInt.asUintN(64,BigInt(mask)),(1n<<BigInt(rare.bit))|(1n<<BigInt(mythic.bit)));
  assert.ok(p.matches.includes('(m.m'+rare.word+' & '+at+'::bigint)<>0'));
  assert.ok(p.unknown.includes('(m.k'+rare.word+' & '+at+'::bigint)='+at+'::bigint'));
  assert.equal(p.where.length,1);assert.ok(p.where[0].includes('a.pack_names && '+names+'::text[]'));
  assert.ok(p.matches.includes('(m.deck_known AND ((m.set_id,m.source_key,m.source_event_type) IN (SELECT'));
  assert.ok(p.matches.includes('d.deck_names && '+deck+'::text[]'));
  assert.ok(p.unknown.includes('(m.deck_known AND NOT ((m.set_id'));
  for(const sql of [p.matches,p.unknown,...p.where])assert.ok(!sql.includes(name)&&!sql.includes('Island'));
});
test('layout digest and generated migration stay in step with the compiler',()=>{
  assert.match(FILTER_LAYOUT_SHA256,/^[a-f0-9]{64}$/);
  assert.equal(new Set(FILTER_BIT_LAYOUT.map(b=>b.criterion+':'+b.option)).size,FILTER_BIT_LAYOUT.length);
  // A criterion never straddles two words, and no bit is reused.
  const byCriterion=new Map();for(const b of FILTER_BIT_LAYOUT){if(!byCriterion.has(b.criterion))byCriterion.set(b.criterion,new Set());byCriterion.get(b.criterion).add(b.word);}
  for(const [criterion,words] of byCriterion)assert.equal(words.size,1,criterion);
  assert.equal(new Set(FILTER_BIT_LAYOUT.map(b=>b.word+':'+b.bit)).size,FILTER_BIT_LAYOUT.length);
  assert.ok(FILTER_BIT_LAYOUT.every(b=>b.bit>=0&&b.bit<64&&b.word<FILTER_MATRIX_WORDS));
  assert.equal(fs.readFileSync(new URL('../'+MATRIX_MIGRATION,import.meta.url),'utf8'),filteredPracticeMatrixSql(),'run node scripts/generate-filtered-practice-matrix-sql.mjs --write');
  assert.match(filteredPracticeMatrixSql(),new RegExp(FILTER_LAYOUT_SHA256));
});
test('count and single-pass draw share the guarded, protected matrix scope',async()=>{
  const calls=[];
  const query=async(sql,params)=>{calls.push({sql,params});return {rows:[{ok:true,picks:'12',unknown_picks:'3',playable:true,selected:[{puzzle_id:'p',source_draft_hash:'s'}]}]};};
  const inv=createFilteredPracticeInventory(query,{...options,filters:{packRarity:['commons-uncommons-only']}});
  assert.deepEqual(await inv.counts(),{matchingPicks:12,unknownPicks:3,playable:true});
  assert.deepEqual(await inv.sample('seed',{size:1,excludedSources:['used'],excludedPuzzleIds:['old'],recentPuzzleIds:['recent']}),{selected:[{puzzle_id:'p',source_draft_hash:'s'}]});
  assert.equal(calls.length,2);
  for(const call of calls){
    assert.ok(call.sql.includes(FILTERED_DAILY_PROTECTION_SQL));
    assert.match(FILTERED_DAILY_PROTECTION_SQL,/s\.day=\(statement_timestamp\(\) AT TIME ZONE 'America\/Los_Angeles'\)::date/);
    assert.match(call.sql,/WHERE \(SELECT ok FROM guard\)/);
    assert.match(call.sql,/m\.source_key<>ALL\(\(SELECT keys FROM protected\)::bigint\[\]\)/);
    assert.match(call.sql,/s\.revision=\$4::bigint/);
    assert.match(call.sql,/ready\.revision=\$4::bigint AND ready\.layout_sha256=\$5/);
    assert.match(call.sql,/FROM draft_run_filtered_practice_matrix m/);
    assert.deepEqual(call.params.slice(0,5),['144','{fra}','gameplay-risk-v1','362',FILTER_LAYOUT_SHA256]);
    assert.doesNotMatch(call.sql,/\bOFFSET\b|draft_run_serving_inventory/);
  }
  assert.match(calls[1].sql,/m\.source_draft_hash <> ALL\(\$7::text\[\]\)/);
  assert.match(calls[1].sql,/m\.puzzle_id <> ALL\(\$8::text\[\]\)/);
  // No whole-matrix grouping: bounded by size times the most picks per draft.
  for(const call of calls)assert.doesNotMatch(call.sql,/GROUP BY/);
  assert.match(calls[0].sql,/max\(ready\.max_draft_picks\)/);
  assert.match(calls[0].sql,/LIMIT \(SELECT \$7::int\*draft_picks FROM guard\)/);
  assert.match(calls[1].sql,/ORDER BY 5,6,m\.puzzle_id COLLATE "C" LIMIT \(SELECT \$11::int\*draft_picks FROM guard\)/);
  assert.match(calls[1].sql,/m\.puzzle_id=ANY\(\$10::text\[\]\) AS recent/);
  assert.match(calls[1].sql,/hashint8extended\(m\.source_key # m\.pick_number/);
  assert.deepEqual(calls[1].params.slice(-5),['{"used"}','{"old"}','seed','{"recent"}',1]);
  assert.match(calls[1].params[5],/^-?[0-9]+$/);
});
test('stale scope fails closed with player-safe copy; sets-only stays on existing selector',async()=>{
  for(const row of [{ok:false,picks:'0',unknown_picks:'0',playable:false},{ok:true,picks:null,unknown_picks:'0',playable:false}]){
    const query=async()=>({rows:[{...row,selected:[]}]});
    assert.throws(()=>createFilteredPracticeInventory(query,{...options,filters:{}}),/Sets-only/);
    const inv=createFilteredPracticeInventory(query,{...options,filters:{pickPosition:['early']}});
    await assert.rejects(()=>inv.counts(),error=>error.status===503&&!/inventory|database|snapshot|source/i.test(error.message));
    if(row.ok===false)await assert.rejects(()=>inv.sample('seed'),{status:503});
  }
});
