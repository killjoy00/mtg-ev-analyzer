import test from 'node:test';
import assert from 'node:assert/strict';
import {todayStatus,todayFlashback,nextUnfinishedDaily,completedAllDailies} from '../today-status.mjs';

const day='2027-01-05';
const flashback={environment:'flashback',set_id:'tla',title:'Flashback Draft: Avatar',short_name:'Avatar',start:'2027-01-05',end:'2027-01-11'};
const row=set_id=>({date:day,mode:'draft_run',set_id,score:80});
const profile=(history,extra={})=>({day,flashback,daily_history:history,...extra});

test('the Flashback Draft is listed only when the server lists it for today',()=>{
  assert.equal(todayFlashback(profile([]),day).title,'Flashback Draft: Avatar');
  assert.equal(todayFlashback({...profile([]),flashback:null},day),null);
  assert.equal(todayFlashback({...profile([]),day:'2027-01-04'},day),null);
  assert.equal(todayFlashback({...profile([]),flashback:{...flashback,environment:'latest'}},day),null);
});

test('progress counts the three standing Dailies; Flashback is an extra Daily',()=>{
  const status=todayStatus(profile([row('mixed'),row('latest'),row('powered-cube'),row('flashback')]),day);
  assert.equal(status.completed,3);
  assert.equal(status.flashback.complete,true);
  assert.equal(todayStatus(profile([row('flashback')]),day).completed,0);
});

test('after the three Dailies, the next Daily is the Flashback Draft',()=>{
  const now=new Date('2027-01-05T18:00:00Z');
  const options={completedDay:day,completedEnvironment:'powered-cube',now};
  const next=nextUnfinishedDaily(profile([row('mixed'),row('latest')]),options);
  assert.deepEqual(next,{environment:'flashback',key:'flashback',label:'Play Flashback Draft: Avatar',href:'?game=draft-run&set=flashback&daily=1'});
  assert.equal(completedAllDailies(profile([row('mixed'),row('latest')]),options),true);
  assert.equal(nextUnfinishedDaily(profile([row('mixed'),row('latest'),row('flashback')]),options),null);
  assert.equal(nextUnfinishedDaily({...profile([row('mixed'),row('latest')]),flashback:null},options),null);
});

test('the home page shows a fourth tile only on Flashback days',async()=>{
  globalThis.document??={};
  const {dailyHomeMarkup}=await import('../daily-home.mjs');
  const withTile=dailyHomeMarkup(profile([]),day);
  assert.match(withTile,/data-environment="flashback"/);
  assert.match(withTile,/<h2>Flashback Draft: Avatar<\/h2>/);
  assert.match(withTile,/href="\?game=draft-run&set=flashback&daily=1" aria-label="Play Flashback Draft: Avatar"/);
  assert.doesNotMatch(withTile,/format_home:flashback/);
  assert.match(withTile,/<h2>Flashback Draft: Avatar<\/h2><\/div>/,'The Flashback row has no description');
  assert.doesNotMatch(dailyHomeMarkup({...profile([]),flashback:null},day),/flashback/);
  assert.doesNotMatch(dailyHomeMarkup(profile([]),day,'checking'),/data-environment="flashback"/);
});

test('a final Flashback finish shows rank, score and days, without regular boards',async()=>{
 const {pastRankingsRowsMarkup}=await import('../my-pack-one.mjs');
 const html=pastRankingsRowsMarkup([{start_date:day,end_date:flashback.end,name:'Avatar & Friends',
  standings:[{environment:'flashback',rank:112,score:90,days:4}]}],'flashback');
 assert.match(html,/Avatar &amp; Friends/);
 assert.match(html,/#112.*Final rank.*90\.0.*Score.*4.*Days played/s);
 assert.doesNotMatch(html,/Draft Run|Latest Set|Powered Cube|2027-01-/);
});
