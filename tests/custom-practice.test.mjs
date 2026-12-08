import test from 'node:test';
import assert from 'node:assert/strict';
import {knownFilters,savedCustomPractice,saveCustomPractice,NOT_ENOUGH_PICKS,orderSets,setSummary,setNote,filterErrorMessage,FILTERS_UPDATING} from '../custom-practice.mjs';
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

test('sets list newest first and the closed Sets row stays short',()=>{
  const sets=[{set_id:'ktk',set_name:'Khans of Tarkir',release_date:'2014-09-26'},{set_id:'hob',set_name:'The Hobbit',release_date:'2026-11-14'},{set_id:'aaa',set_name:'Alpha',release_date:null}];
  assert.deepEqual(orderSets(sets).map(s=>s.set_id),['hob','ktk','aaa']);
  assert.equal(setSummary([],30),'None chosen');
  assert.equal(setSummary(['The Hobbit'],30),'The Hobbit');
  assert.equal(setSummary(['The Hobbit','Khans of Tarkir'],30),'The Hobbit, Khans of Tarkir');
  assert.equal(setSummary(['A','B','C','D'],30),'A +3 more');
  assert.equal(setSummary(Array.from({length:30},(_,i)=>'S'+i),30),'All sets (30)');
  assert.equal(setSummary(['Only'],1),'Only');
  assert.equal(setNote([],30,false),'Choose at least one set.');
  assert.equal(setNote(['Reality Fracture'],30,true),'Latest set');
  assert.equal(setNote(['The Hobbit'],30,false),'');
  assert.equal(setNote(['A','B'],30,false),'');
  assert.equal(setNote(['A','B','C'],30,false),'B, C');
  assert.equal(setNote(['A','B','C','D'],30,false),'B, C, D');
  assert.equal(setNote(['A','B','C','D','E'],30,false),'');
  assert.equal(setNote(['A','B','C'],3,false),'');
});

test('a missing filter route reads as an update, other errors keep their message',()=>{
  assert.equal(filterErrorMessage({status:404,message:'Not found.'},'fallback'),FILTERS_UPDATING);
  assert.equal(filterErrorMessage({status:503,message:'Filters are updating. Clear filters to practice these sets now.'},'fallback'),FILTERS_UPDATING);
  assert.equal(filterErrorMessage({status:400,message:'Choose at least one set.'},'fallback'),'Choose at least one set.');
  assert.equal(filterErrorMessage({},'fallback'),'fallback');
});

test('web sets-only readiness does not change the set selector or silently send hidden filters',async()=>{
 const {readFileSync}=await import('node:fs');
 const source=readFileSync(new URL('../custom-practice.mjs',import.meta.url),'utf8');
 const product=readFileSync(new URL('../draft-run-product.mjs',import.meta.url),'utf8');
 assert.match(product,/filtersReady:filters_ready!==false/);
 assert.ok(source.includes('filters:filtersReady?knownFilters(saved?.filters):{}'));
 assert.ok(source.includes('state.filtersReady&&Object.keys(state.filters).length?state.filters:undefined'));
 assert.ok(source.includes("root.querySelector('[data-rating-update]').hidden=ready"));
 assert.ok(source.includes('await checkReadiness()'));
});
