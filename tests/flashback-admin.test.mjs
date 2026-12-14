import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {handleFlashbackAdmin,normalizeFlashbackEvent,LIST_SQL,CREATE_SQL,UPDATE_SQL,DELETE_SQL} from '../worker/flashback-admin.mjs';
import {adminPath} from '../edge/gateway.mjs';

const OWNER='11111111-1111-4111-8111-111111111111';
const ID='22222222-2222-4222-8222-222222222222';
const row=(over={})=>({id:ID,revision:3,set_id:'tla',short_name:'Avatar',starts_on:'2027-01-05',ends_on:'2027-01-11',generated_days:0,updated_at:'x',...over});
const request=(path,body,method=body?'POST':'GET')=>({url:'https://api.test'+path,method,body});
const readJson=async r=>r.body;
// A fake database: records writes and answers the list, detail and write reads.
function db({rows=[row()],writeRows=[{id:ID}],writeError=null}={}) {
  const calls=[];
  const query=async(sql,params)=>{
    calls.push({sql,params});
    if(sql===LIST_SQL)return {rows};
    if(/^SELECT id,revision/.test(sql))return {rows:rows.filter(r=>r.id===params[0])};
    if([CREATE_SQL,UPDATE_SQL,DELETE_SQL].includes(sql)){if(writeError)throw writeError;return {rows:writeRows};}
    throw Error('unexpected '+sql.slice(0,30));
  };
  return {query,calls,writes:()=>calls.filter(c=>[CREATE_SQL,UPDATE_SQL,DELETE_SQL].includes(c.sql))};
}
const liveSets=async()=>[{set_id:'tla',set_name:'Avatar: The Last Airbender'},{set_id:'dsk',set_name:'Duskmourn'}];
const okSelect=async()=>({});
const run=(d,path,body,{role='owner',today='2026-12-14',select=okSelect}={})=>
  handleFlashbackAdmin(request(path,body),d.query,readJson,OWNER,role,{today,select,liveSets,newId:()=>ID});
const rejects=(promise,status,pattern)=>assert.rejects(promise,e=>e.status===status&&pattern.test(e.message));

test('the gateway admits only the Flashback Admin paths it needs',()=>{
  assert.equal(adminPath('/v1/admin/flashback','GET'),true);
  assert.equal(adminPath('/v1/admin/flashback','POST'),true);
  assert.equal(adminPath(`/v1/admin/flashback/${ID}`,'POST'),true);
  assert.equal(adminPath(`/v1/admin/flashback/${ID}/delete`,'POST'),true);
  assert.equal(adminPath(`/v1/admin/flashback/${ID}`,'DELETE'),false);
  assert.equal(adminPath(`/v1/admin/flashback/${ID}`,'GET'),false);
});

test('every administrator sees the calendar with status and generated days; only the Owner can change it',async()=>{
  const d=db({rows:[row({starts_on:'2026-12-10',ends_on:'2026-12-16',generated_days:5}),row({id:'x',starts_on:'2027-01-05'}),row({id:'y',starts_on:'2026-11-01',ends_on:'2026-11-07',generated_days:7})]});
  const view=await run(d,'/v1/admin/flashback',null,{role:'admin'});
  assert.equal(view.can_edit,false);
  assert.deepEqual(view.events.map(e=>[e.status,e.days_so_far,e.generated_days,e.title]),[
    ['running',5,5,'Flashback Draft: Avatar'],['upcoming',0,0,'Flashback Draft: Avatar'],['finished',7,7,'Flashback Draft: Avatar']]);
  assert.deepEqual(view.events.map(e=>e.can_change),[{details:false,end:true,delete:false},{details:true,end:true,delete:true},{details:false,end:false,delete:false}]);
  assert.deepEqual(view.sets,[{set_id:'tla',set_name:'Avatar: The Last Airbender'},{set_id:'dsk',set_name:'Duskmourn'}]);
  await rejects(run(d,'/v1/admin/flashback',{event:{set_id:'tla',short_name:'Avatar',start:'2027-03-02',end:'2027-03-08'}},{role:'admin'}),403,/Only the Owner/);
  assert.equal(d.writes().length,0);
});

test('details are validated with clear next steps',()=>{
  const ok={set_id:'tla',short_name:'  Avatar ',start:'2027-03-02',end:'2027-03-08'};
  assert.deepEqual(normalizeFlashbackEvent(ok),{setId:'tla',shortName:'Avatar',start:'2027-03-02',end:'2027-03-08'});
  const bad=[[{...ok,set_id:''},/Choose a set/],[{...ok,short_name:''},/short name/],[{...ok,short_name:'x'.repeat(41)},/short name/],
    [{...ok,short_name:'<b>'},/short name/],[{...ok,start:'2027-02-30'},/start date and an end date/],[{...ok,end:'2027-03-01'},/on or after/],
    [{...ok,end:'2027-03-30'},/up to 28 days/],[{...ok,extra:1},/Invalid/]];
  for(const [input,pattern] of bad)assert.throws(()=>normalizeFlashbackEvent(input),pattern);
  assert.doesNotThrow(()=>normalizeFlashbackEvent({...ok,end:'2027-03-29'}),'28 inclusive days are allowed');
});

test('creating an event checks the set can run, saves with an audit row and refreshes the list',async()=>{
  const d=db();
  const checked=[];
  const select=async(query,day,options)=>{checked.push([day,options.event.setId]);return {};};
  const view=await run(d,'/v1/admin/flashback',{event:{set_id:'DSK',short_name:'Duskmourn',start:'2027-03-02',end:'2027-03-08'}},{select});
  assert.deepEqual(checked,[['2027-03-02','dsk']]);
  assert.deepEqual(d.writes()[0].params,[ID,'dsk','Duskmourn','2027-03-02','2027-03-08',OWNER]);
  assert.match(CREATE_SQL,/pack1_flashback_event_changes/);
  assert.ok(Array.isArray(view.events));
  await rejects(run(db(),'/v1/admin/flashback',{event:{set_id:'dsk',short_name:'D',start:'2026-12-14',end:'2026-12-20'}}),400,/after today/);
  const notLive=async()=>{throw Object.assign(Error('The Flashback set is not Live in the current corpus.'),{status:503});};
  await rejects(run(db(),'/v1/admin/flashback',{event:{set_id:'dsk',short_name:'D',start:'2027-03-02',end:'2027-03-08'}},{select:notLive}),422,/not Live/);
  const thin=async()=>{throw Object.assign(Error('The Flashback set lacks complete eight-pick coverage.'),{status:503});};
  await rejects(run(db(),'/v1/admin/flashback',{event:{set_id:'dsk',short_name:'D',start:'2027-03-02',end:'2027-03-08'}},{select:thin}),422,/doesn’t have enough picks for a Daily/);
  const overlap=db({writeError:Object.assign(Error('conflicting key value'),{code:'23P01'})});
  await rejects(run(overlap,'/v1/admin/flashback',{event:{set_id:'dsk',short_name:'D',start:'2027-03-02',end:'2027-03-08'}}),409,/overlap/);
});

test('a started event keeps its set, name and start; only its end date can move',async()=>{
  const today='2027-01-07';
  const body=over=>({expected_revision:3,event:{set_id:'tla',short_name:'Avatar',start:'2027-01-05',end:'2027-01-11',...over}});
  const d=db();
  await run(d,`/v1/admin/flashback/${ID}`,body({end:'2027-01-09'}),{today,select:async()=>{throw Error('no coverage check needed');}});
  assert.deepEqual(d.writes()[0].params,[ID,'tla','Avatar','2027-01-05','2027-01-09',OWNER,3]);
  for(const change of [{set_id:'dsk'},{short_name:'Aang'},{start:'2027-01-06'}])
    await rejects(run(db(),`/v1/admin/flashback/${ID}`,body(change),{today}),409,/only change its end date/);
  await rejects(run(db(),`/v1/admin/flashback/${ID}`,body({end:'2027-01-06'}),{today}),400,/today or later/);
  await rejects(run(db(),`/v1/admin/flashback/${ID}/delete`,{expected_revision:3},{today}),409,/can’t be deleted/);
  await rejects(run(db(),`/v1/admin/flashback/${ID}`,body({end:'2027-01-12'}),{today:'2027-01-12'}),409,/has ended/);
});

test('upcoming events can be edited or deleted; stale edits are refused',async()=>{
  const d=db();
  let checks=0;
  const select=async()=>{checks++;return {};};
  await run(d,`/v1/admin/flashback/${ID}`,{expected_revision:3,event:{set_id:'tla',short_name:'Avatar TLA',start:'2027-01-05',end:'2027-01-12'}},{select});
  assert.equal(checks,0,'renaming or moving the end date needs no coverage check');
  await run(d,`/v1/admin/flashback/${ID}`,{expected_revision:3,event:{set_id:'dsk',short_name:'Duskmourn',start:'2027-01-05',end:'2027-01-11'}},{select});
  assert.equal(checks,1,'a new set is checked');
  await run(d,`/v1/admin/flashback/${ID}/delete`,{expected_revision:3});
  assert.deepEqual(d.writes().at(-1).params,[ID,'2026-12-14',OWNER,3]);
  assert.match(DELETE_SQL,/starts_on>\$2::date/,'the database refuses deleting a started event too');
  await rejects(run(db({writeRows:[]}),`/v1/admin/flashback/${ID}/delete`,{expected_revision:2}),409,/changed since you opened it/);
  await rejects(run(db({rows:[]}),`/v1/admin/flashback/${ID}`,{expected_revision:3,event:{set_id:'tla',short_name:'A',start:'2027-01-05',end:'2027-01-05'}}),404,/no longer exists/);
});

test('Flashback Drafts sits under Sets & Data, not in the main Admin navigation',()=>{
  const admin=fs.readFileSync('admin/admin.mjs','utf8'),corpus=fs.readFileSync('admin/corpus.mjs','utf8');
  assert.doesNotMatch(admin,/\['flashback','Flashback Drafts'\]/);
  assert.match(admin,/key==='corpus'&&area==='flashback'/);
  assert.match(corpus,/<a href="\?area=flashback">Flashback Drafts<\/a>/);
});
