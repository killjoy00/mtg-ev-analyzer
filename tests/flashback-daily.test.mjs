import test from 'node:test';
import assert from 'node:assert/strict';
import {FLASHBACK_EVENTS_SQL,flashbackEventFromRow,flashbackEventOn,flashbackEventFor,nextFlashbackEvent,flashbackTitle,
  selectFlashbackDaily,loadFlashbackEvents,clearFlashbackEventCache,FLASHBACK_CACHE_MS} from '../worker/flashback-daily.mjs';
import {customPracticeCoverage,flashbackRunShape} from '../worker/draft-run-selection.mjs';

// The January rows migration 0114 seeds; Admin manages later events.
const JANUARY=[['tla','Avatar','2027-01-05','2027-01-11'],['dsk','Duskmourn','2027-01-12','2027-01-18'],
  ['lci','The Lost Caverns of Ixalan','2027-01-19','2027-01-25'],['fin','Final Fantasy','2027-01-26','2027-02-01']]
  .map(([set_id,short_name,starts_on,ends_on],i)=>({id:`e${i}`,revision:1,set_id,short_name,starts_on,ends_on}));
const EVENTS=JANUARY.map(flashbackEventFromRow);
// Answers the calendar read and, when given, the Live-set read.
const calendarQuery=(rows=JANUARY,live=null)=>async sql=>{
  if(sql===FLASHBACK_EVENTS_SQL)return {rows};
  assert.ok(live,'unexpected query '+sql.slice(0,40));
  assert.match(sql,/^SELECT p\.set_id,p\.release_date/);
  return {rows:live.map(set_id=>({set_id,status:'Live',regular_run:true,release_date:'2025-01-01'}))};
};
test.beforeEach(()=>clearFlashbackEventCache());

test('migration 0114 seeds the owner-approved January dates with no overlaps or gaps',async()=>{
  const sql=(await import('node:fs')).readFileSync('migrations/0114_flashback_events.sql','utf8');
  for(const row of JANUARY)assert.ok(sql.includes(`'${row.set_id}','${row.short_name}','${row.starts_on}','${row.ends_on}'`),row.set_id);
  assert.match(sql,/EXCLUDE USING gist\s*\(daterange\(starts_on,ends_on,'\[\]'\) WITH &&\)/);
  assert.deepEqual(EVENTS.map(flashbackTitle),['Flashback Draft: Avatar','Flashback Draft: Duskmourn',
    'Flashback Draft: The Lost Caverns of Ixalan','Flashback Draft: Final Fantasy']);
});
test('inclusive Pacific game days',async()=>{
  assert.equal(flashbackEventOn('2027-01-04',EVENTS),null);
  assert.equal(flashbackEventOn('2027-01-05',EVENTS).setId,'tla');
  assert.equal(flashbackEventOn('2027-01-11',EVENTS).setId,'tla');
  assert.equal(flashbackEventOn('2027-01-12',EVENTS).setId,'dsk');
  assert.equal(flashbackEventOn('2027-02-01',EVENTS).setId,'fin');
  assert.equal(flashbackEventOn('2027-02-02',EVENTS),null);
  assert.equal(nextFlashbackEvent('2027-01-05',EVENTS).setId,'dsk');
  assert.equal(nextFlashbackEvent('2027-01-26',EVENTS),null);
  assert.throws(()=>flashbackEventOn('2027-01-05',[...EVENTS,{setId:'x',start:'2027-01-05',end:'2027-01-05'}]));
  assert.equal((await flashbackEventFor(calendarQuery(),'2027-01-19')).shortName,'The Lost Caverns of Ixalan');
});
test('Admin changes reach players within the cache window; failed reads are retried',async()=>{
  let rows=JANUARY,reads=0,clock=0;
  const query=async()=>{reads++;if(rows===null)throw Error('offline');return {rows};};
  const now=()=>clock;
  assert.equal((await loadFlashbackEvents(query,{now})).length,4);
  rows=JANUARY.slice(0,1);
  assert.equal((await loadFlashbackEvents(query,{now})).length,4,'cached within the window');
  clock=FLASHBACK_CACHE_MS;
  assert.equal((await loadFlashbackEvents(query,{now})).length,1,'refreshed after the window');
  clearFlashbackEventCache();rows=null;
  await assert.rejects(loadFlashbackEvents(query,{now}),/offline/);
  rows=JANUARY;
  assert.equal((await loadFlashbackEvents(query,{now})).length,4,'a failure is never cached');
  assert.equal(reads,4);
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

const liveQuery=sets=>calendarQuery(JANUARY,sets);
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

test('the daily job adds the Flashback Draft only on its days, after the standing Dailies',async()=>{
  const {generateDailyEnvironmentResults}=await import('../worker/daily-generation-results.mjs');
  const environments=async(day,query=calendarQuery())=>{
    const seen=[];
    const results=await generateDailyEnvironmentResults(day,async(d,environment)=>{seen.push(environment);return {created:true};},{query});
    return {seen,results};
  };
  assert.deepEqual((await environments('2027-01-04')).seen,['mixed','powered-cube','latest']);
  assert.deepEqual((await environments('2027-01-05')).seen,['mixed','powered-cube','latest','flashback']);
  assert.deepEqual((await environments('2027-02-02')).seen,['mixed','powered-cube','latest']);
  // An unreadable calendar never blocks the standing Dailies; it is reported.
  clearFlashbackEventCache();
  const broken=await environments('2027-01-05',async()=>{throw Object.assign(Error('offline'),{status:503});});
  assert.deepEqual(broken.seen,['mixed','powered-cube','latest']);
  assert.deepEqual(broken.results.map(r=>[r.environment,r.status]),[['mixed','created'],['powered-cube','created'],['latest','created'],['flashback','failed']]);
  assert.equal(broken.results[3].error_class,'availability_error');
});

test('a published Flashback schedule is never rebuilt',async()=>{
  const {buildDailySchedule}=await import('../worker/draft-run-daily.mjs');
  const saved={puzzle_ids:['a'],corpus_version:'v',daily_featured_sets:['tla']};
  const calls=[];
  const result=await buildDailySchedule(async(sql,params)=>{calls.push(sql);return {rows:[saved]};},'2027-01-05','flashback',{playerEnabled:false});
  assert.deepEqual(result,{schedule:saved,created:false});
  assert.equal(calls.length,1);
});
