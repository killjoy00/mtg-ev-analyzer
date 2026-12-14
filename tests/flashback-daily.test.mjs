import test from 'node:test';
import assert from 'node:assert/strict';
import {FLASHBACK_EVENTS,flashbackEventOn,nextFlashbackEvent,flashbackTitle,selectFlashbackDaily} from '../worker/flashback-daily.mjs';
import {customPracticeCoverage,flashbackRunShape} from '../worker/draft-run-selection.mjs';

test('owner-approved January dates, no overlaps or gaps',()=>{
  assert.deepEqual(FLASHBACK_EVENTS.map(e=>[e.setId,e.start,e.end]),[
    ['tla','2027-01-05','2027-01-11'],['dsk','2027-01-12','2027-01-18'],
    ['lci','2027-01-19','2027-01-25'],['fin','2027-01-26','2027-02-01']]);
  assert.deepEqual(FLASHBACK_EVENTS.map(flashbackTitle),['Flashback Draft: Avatar','Flashback Draft: Duskmourn',
    'Flashback Draft: The Lost Caverns of Ixalan','Flashback Draft: Final Fantasy']);
});
test('inclusive Pacific game days',()=>{
  assert.equal(flashbackEventOn('2027-01-04'),null);
  assert.equal(flashbackEventOn('2027-01-05').setId,'tla');
  assert.equal(flashbackEventOn('2027-01-11').setId,'tla');
  assert.equal(flashbackEventOn('2027-01-12').setId,'dsk');
  assert.equal(flashbackEventOn('2027-02-01').setId,'fin');
  assert.equal(flashbackEventOn('2027-02-02'),null);
  assert.equal(nextFlashbackEvent('2027-01-05').setId,'dsk');
  assert.equal(nextFlashbackEvent('2027-01-26'),null);
  assert.throws(()=>flashbackEventOn('2027-01-05',[...FLASHBACK_EVENTS,{setId:'x',start:'2027-01-05',end:'2027-01-05'}]));
});

const groups=(set,picks)=>picks.flatMap(pick=>['medium','hard'].map(band=>({set_id:set,pick_number:pick,band,sources:20})));
test('a set without P1P1 runs P1P2 to P1P9 like Cube; one with P1P1 runs P1P1 to P1P8',()=>{
  const p2=flashbackRunShape('tla',customPracticeCoverage(groups('tla',[2,3,4,5,6,7,8,9])),[{set_id:'tla',pick_number:1},{set_id:'tla',pick_number:9}]);
  assert.deepEqual(p2.windows,[[2,2],[3,3],[4,4],[5,5],[6,6],[7,7],[8,8],[9,9]]);
  assert.deepEqual(p2.groups.map(g=>g.pick_number),[9]);
  const p1=flashbackRunShape('dsk',customPracticeCoverage(groups('dsk',[1,2,3,4,5,6,7,8])),[]);
  assert.deepEqual(p1.windows,[[1,1],[2,2],[3,3],[4,4],[5,5],[6,6],[7,7],[8,8]]);
  assert.throws(()=>flashbackRunShape('tla',customPracticeCoverage(groups('tla',[2,3,4,5,6,7,8])),[]),/P1P9/);
});

const liveQuery=sets=>async sql=>{
  assert.match(sql,/^SELECT p\.set_id,p\.release_date/);
  return {rows:sets.map(set_id=>({set_id,status:'Live',regular_run:true,release_date:'2025-01-01'}))};
};
const run=(set,first)=>Array.from({length:8},(_,i)=>({set_id:set,pack_number:1,pick_number:first+i,source_draft_hash:`s${i}`,puzzle_id:`p${i}`}));
test('selects only the scheduled set, never a substitute',async()=>{
  let call;
  const selector=async(...args)=>{call=args;return run('tla',2);};
  const {event,picks}=await selectFlashbackDaily(liveQuery(['tla','dsk']),'2027-01-05',{version:'v',selector});
  assert.equal(event.setId,'tla');
  assert.equal(picks.length,8);
  assert.deepEqual(call[4].setIds,['tla']);
  assert.equal(call[4].flashback,true);
  assert.equal(call[4].daily,true);
  await assert.rejects(selectFlashbackDaily(liveQuery(['dsk']),'2027-01-05',{version:'v',selector}),/not Live/);
  await assert.rejects(selectFlashbackDaily(liveQuery(['tla']),'2027-01-04',{version:'v',selector}),/No Flashback/);
  for(const bad of [run('dsk',2),run('tla',2).slice(0,7),run('tla',2).map(p=>({...p,source_draft_hash:'same'})),
    run('tla',3),run('tla',2).map((p,i)=>i===3?{...p,pick_number:9}:p)])
    await assert.rejects(selectFlashbackDaily(liveQuery(['tla']),'2027-01-05',{version:'v',selector:async()=>bad}),/Invalid/);
  const thin=async()=>{throw Object.assign(Error('Choose Live sets with complete eight-pick practice coverage.'),{status:400});};
  await assert.rejects(selectFlashbackDaily(liveQuery(['tla']),'2027-01-05',{version:'v',selector:thin}),e=>e.status===503&&/coverage/.test(e.message));
});

test('the daily job adds the Flashback Draft only on its days',async()=>{
  const {dailyEnvironmentsOn,generateDailyEnvironmentResults}=await import('../worker/daily-generation-results.mjs');
  assert.deepEqual(dailyEnvironmentsOn('2027-01-04'),['mixed','powered-cube','latest']);
  assert.deepEqual(dailyEnvironmentsOn('2027-01-05'),['mixed','powered-cube','latest','flashback']);
  assert.deepEqual(dailyEnvironmentsOn('2027-02-02'),['mixed','powered-cube','latest']);
  const seen=[];
  const results=await generateDailyEnvironmentResults('2027-01-05',async(day,environment)=>{seen.push(environment);return {created:true};});
  assert.deepEqual(seen,['mixed','powered-cube','latest','flashback']);
  assert.ok(results.every(r=>r.status==='created'));
});

test('a published Flashback schedule is never rebuilt',async()=>{
  const {buildDailySchedule}=await import('../worker/draft-run-daily.mjs');
  const saved={puzzle_ids:['a'],corpus_version:'v',daily_featured_sets:['tla']};
  const calls=[];
  const result=await buildDailySchedule(async(sql,params)=>{calls.push(sql);return {rows:[saved]};},'2027-01-05','flashback',{playerEnabled:false});
  assert.deepEqual(result,{schedule:saved,created:false});
  assert.equal(calls.length,1);
});
