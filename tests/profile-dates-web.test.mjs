import test from 'node:test';
import assert from 'node:assert/strict';
import {myPackOneMarkup,readableDate,readableDay} from '../my-pack-one.mjs';

// Profile dates are ISO instants from the API. Anything else (raw PostgreSQL
// text, garbage) is omitted rather than shown as storage text or "Invalid Date".
const RAW=['2026-09-25 07:59:59.9999+00','not a date'];

test('readableDate formats ISO instants and rejects raw or unparseable values', () => {
  const value='2026-12-19T07:59:59.999Z';
  assert.equal(readableDate(value),new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}));
  assert.equal(readableDate(value,{year:false}),new Date(value).toLocaleDateString(undefined,{month:'short',day:'numeric'}));
  for(const bad of [null,undefined,'','2026-12-19',...RAW])assert.equal(readableDate(bad),'',String(bad));
});

test('My Pack One recent scores, recent games and full history omit unparseable dates', () => {
  const row=(cursor,played_at)=>({cursor,played_at,set_id:'mixed',mode:'draft_run',score:80,is_daily:true,outcome:'win'});
  const recent=[row('100','2026-09-26T15:00:00Z'),...RAW.map((value,index)=>row(String(99-index),value))];
  const markup=myPackOneMarkup({
    player:{display_name:'Player',claimed:true},achievements:[],by_set:[],daily_history:[],recent,
    trend:recent.map(({played_at,score})=>({played_at,score,set_id:'mixed',mode:'draft_run'})),
    summary:{games:3,average_score:80,best_score:80,current_streak:1},
  },{sets:[]},{settingsMarkup:''});
  assert.match(markup,/Sep 26, 2026/);
  assert.match(markup,/>Sep 26</);
  assert.doesNotMatch(markup,/Invalid Date|not a date|2026-09-2\d|T15:00/);
  assert.equal((markup.match(/data-history-cursor=/g)||[]).length,3,'rows with unparseable dates stay listed');
});

test('Daily finishes show readable calendar dates, never stored text',()=>{
  const day=(value,year)=>new Date(value+'T12:00:00Z').toLocaleDateString(undefined,{month:'short',day:'numeric',...(year?{year:'numeric'}:{}),timeZone:'UTC'});
  assert.equal(readableDay('2026-09-14'),day('2026-09-14',true));
  assert.equal(readableDay('2026-09-14',{year:false}),day('2026-09-14',false));
  for(const bad of [null,undefined,'','2026-02-30','2026-09-14T00:00:00Z','not a date'])assert.equal(readableDay(bad),'',String(bad));
  const markup=myPackOneMarkup({
    player:{display_name:'Player',claimed:true},achievements:[],by_set:[],recent:[],trend:[],
    daily_history:[{date:'2026-09-14',set_id:'mixed',mode:'draft_run',score:80,rank:2,total:10,percentile:20,final:true}],
    summary:{games:1,average_score:80,best_score:80,current_streak:1},
  },{sets:[]},{settingsMarkup:''});
  assert.match(markup,/Sep 14/);
  assert.doesNotMatch(markup,/>2026-09-14</);
});
