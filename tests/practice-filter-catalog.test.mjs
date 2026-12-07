import test from 'node:test';
import assert from 'node:assert/strict';
import {FILTER_CATALOG,FILTER_PRESETS,FILTER_GROUPS,normalizePracticeFilters} from '../practice-filter-catalog.mjs';
import {normalizeFilteredPracticeFilters,compileFilteredPracticePredicate,FILTER_BIT_LAYOUT} from '../worker/filtered-practice-filters.mjs';
test('catalog and all presets use the same strict canonical contract',()=>{
  const groups=new Set(FILTER_GROUPS.map(g=>g.id));
  for(const [key,rule] of Object.entries(FILTER_CATALOG)){
    assert.ok(groups.has(rule.group));assert.ok(rule.label);
    if(rule.options){
      const values=rule.options.map(o=>o.value);assert.equal(new Set(values).size,values.length);
      for(const value of values){assert.deepEqual(normalizePracticeFilters({[key]:[value]}),{[key]:[value]});assert.deepEqual(normalizeFilteredPracticeFilters({[key]:[value]}),{[key]:[value]});assert.notEqual(compileFilteredPracticePredicate({[key]:[value]}).sql,'TRUE');}
    }
  }
  assert.equal(FILTER_PRESETS.length,10);
  for(const preset of FILTER_PRESETS)assert.deepEqual(normalizePracticeFilters(preset.filters),preset.filters);
});
test('owner-approved catalog decisions',()=>{
  const byId=Object.fromEntries(FILTER_PRESETS.map(x=>[x.id,x.filters]));
  assert.deepEqual(byId['making-best'],{packStrengthQuintile:['1']});
  assert.deepEqual(byId['common-ground'],{packRarity:['commons-uncommons-only']});
  assert.deepEqual(byId['color-chaos'],{priorColorCount:['three-plus']});
  const values=key=>FILTER_CATALOG[key].options.map(o=>o.value);
  // One option for packs without rares or mythics.
  assert.ok(!values('packRarity').includes('no-rares-or-mythics'));
  assert.ok(values('packRarity').includes('commons-uncommons-only'));
  assert.equal(FILTER_CATALOG.trophyLand,undefined);
  assert.deepEqual(values('deckColorCount'),['three-plus']);
  assert.equal(values('deckMainColors').filter(v=>v.length===3).length,10);
  assert.match(FILTER_CATALOG.packConcentratedColors.note,/half/);
  // Every fixed option has exactly one matrix bit.
  const fixedOptions=Object.values(FILTER_CATALOG).filter(r=>r.options).reduce((n,r)=>n+r.options.length,0);
  assert.equal(FILTER_BIT_LAYOUT.length,fixedOptions);
});
test('contract validates multi-choice values and single-choice rarity',()=>{
  assert.deepEqual(normalizePracticeFilters({premierRecord:['7-2','7-0'],trophyColors:['W','G']}),{premierRecord:['7-0','7-2'],trophyColors:['G','W']});
  assert.deepEqual(normalizePracticeFilters({pickPosition:['late','early']}),{pickPosition:['early','late']});
  assert.throws(()=>normalizePracticeFilters({packRarity:['no-rares','has-mythic']}),{status:400});
  assert.deepEqual(normalizeFilteredPracticeFilters({packStrengthQuintile:['1']}),{packStrengthQuintile:['1']});
  for(const [key] of Object.entries(FILTER_CATALOG).filter(([,r])=>!r.options))assert.notEqual(compileFilteredPracticePredicate({[key]:['test']}).sql,'TRUE');
});
