import test from 'node:test';
import assert from 'node:assert/strict';
import {FILTER_CATALOG,FILTER_PRESETS,FILTER_GROUPS,normalizePracticeFilters} from '../practice-filter-catalog.mjs';
import {normalizeFilteredPracticeFilters,compileFilteredPracticePredicate} from '../worker/filtered-practice-filters.mjs';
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
test('making best, color chaos and common ground match approved configurations',()=>{
  const byId=Object.fromEntries(FILTER_PRESETS.map(x=>[x.id,x.filters]));
  assert.deepEqual(byId['making-best'],{packStrengthQuintile:['1'],packStrengthTraits:['no-strong']});
  assert.deepEqual(byId['common-ground'],{packRarity:['commons-uncommons-only']});
  assert.deepEqual(byId['color-chaos'],{priorColorCount:['three-plus']});
});
test('contract validates multi-choice colors/records and single-choice positions/rarity',()=>{
  assert.deepEqual(normalizePracticeFilters({premierRecord:['7-2','7-0'],trophyColors:['W','G']}),{premierRecord:['7-0','7-2'],trophyColors:['G','W']});
  assert.throws(()=>normalizePracticeFilters({pickPosition:['early','late']}),{status:400});
  assert.throws(()=>normalizePracticeFilters({packRarity:['no-rares','has-mythic']}),{status:400});
  assert.deepEqual(normalizeFilteredPracticeFilters({packStrengthQuintile:['1']}),{packStrengthQuintile:['1']});
  for(const [key,rule] of Object.entries(FILTER_CATALOG).filter(([,r])=>!r.options))assert.notEqual(compileFilteredPracticePredicate({[key]:['test']}).sql,'TRUE');
});
