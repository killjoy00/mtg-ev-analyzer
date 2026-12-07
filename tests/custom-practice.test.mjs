import test from 'node:test';
import assert from 'node:assert/strict';
import {knownFilters,savedCustomPractice,saveCustomPractice,NOT_ENOUGH_PICKS} from '../custom-practice.mjs';
import {FILTER_PRESETS,normalizePracticeFilters} from '../practice-filter-catalog.mjs';
import {NOT_ENOUGH_PICKS_MESSAGE} from '../worker/filtered-practice-sampler.mjs';

test('saved choices keep only filters the catalog still offers',()=>{
  assert.deepEqual(knownFilters({packRarity:['no-rares','one-rare'],difficulty:['hard','retired'],gone:['x'],trophyCardNames:['Lightning Bolt','Lightning Bolt'],split:'two-way'}),
    {packRarity:['no-rares'],difficulty:['hard'],trophyCardNames:['Lightning Bolt']});
  assert.deepEqual(knownFilters(null),{});
});

test('every preset is a valid server request',()=>{
  for(const preset of FILTER_PRESETS)assert.deepEqual(normalizePracticeFilters(knownFilters(preset.filters)),normalizePracticeFilters(preset.filters),preset.id);
});

test('saved choices round-trip and tolerate bad storage',()=>{
  const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
  saveCustomPractice({setIds:['dsk'],filters:{difficulty:['hard']}},storage);
  assert.deepEqual(savedCustomPractice(storage),{setIds:['dsk'],filters:{difficulty:['hard']}});
  map.set('pack1-custom-practice','{');
  assert.equal(savedCustomPractice(storage),null);
  assert.equal(savedCustomPractice({getItem(){throw Error('blocked');}}),null);
});

test('the empty-state copy matches the server',()=>assert.equal(NOT_ENOUGH_PICKS,NOT_ENOUGH_PICKS_MESSAGE));

test('Custom Practice results offer no friend share or share link',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=readFileSync(new URL('../draft-run-product.mjs',import.meta.url),'utf8');
  assert.match(source,/\$\{run\.day\|\|run\.practice_filters\?'':'<button class="button secondary" id="run-share">Challenge a friend<\/button><button class="button secondary" id="run-copy-result"/);
  assert.match(source,/if\(shareButton\)shareButton\.onclick=/);
});
