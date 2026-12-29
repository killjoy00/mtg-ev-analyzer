import test from 'node:test';
import assert from 'node:assert/strict';
import {clickParams,measurablePage,recentArrival,reportedPageUrl,ARRIVAL_KEY,ARRIVAL_TTL_MS,CONSENT_REGIONS,GOOGLE_TAG_ID,FIRST_DAILY_SEND_TO} from '../arrival-conversion.mjs';
import {conversionReference,firstDailyConversion,FIRST_DAILY_SQL} from '../worker/first-daily-conversion.mjs';

const at=url=>new URL(url),memory=(value=null)=>({value,getItem(){return this.value;},setItem(_,v){this.value=v;},removeItem(){this.value=null;}});
const click='TEST_click_id_12345';

test('only valid Google click IDs count as an ad arrival',()=>{
  assert.deepEqual(clickParams('?gclid='+click+'&utm_source=google'),[['gclid',click]]);
  assert.deepEqual(clickParams('?wbraid='+click),[['wbraid',click]]);
  for(const search of ['','?utm_source=google','?gclid=','?gclid=short','?gclid=a%40example.com-long'])assert.deepEqual(clickParams(search),[],search);
});
test('account, sign-in, profile and non-production pages are never measured',()=>{
  for(const url of ['https://packone.pro/?gclid='+click,'https://packone.pro/?game=draft-run&daily=1&set=latest&run=1','https://packone.pro/?utm_source=google&utm_medium=cpc&utm_campaign=x'])assert.equal(measurablePage(at(url)),true,url);
  for(const url of ['https://packone.pro/?account=1','https://packone.pro/?auth=google&neon_auth_session_verifier=x','https://packone.pro/?patreon=connected','https://packone.pro/?profile=x','https://packone.pro/?game=draft-run&shared=x','https://packone.pro/#token','https://packone.pro/reset-password/?token=x','http://127.0.0.1:4173/?gclid='+click])assert.equal(measurablePage(at(url)),false,url);
});
test('an arrival lasts one week and the reported address holds only the click ID',()=>{
  const now=2_000_000_000_000,saved=JSON.stringify({at:now,click:[['gclid',click]]});
  assert.deepEqual(recentArrival(memory(saved),now+ARRIVAL_TTL_MS-1),[['gclid',click]]);
  const expired=memory(saved);assert.equal(recentArrival(expired,now+ARRIVAL_TTL_MS),null);assert.equal(expired.value,null,'expired arrivals are removed');
  for(const bad of [null,'nonsense','{"at":1}'])assert.equal(recentArrival(memory(bad),now),null);
  assert.equal(reportedPageUrl([['gclid',click]]),'https://packone.pro/?gclid='+click);
  assert.equal(ARRIVAL_KEY,'pack1-ad-arrival-v1');
});
test('the conversion action and consent regions are the configured ones',()=>{
  assert.equal(GOOGLE_TAG_ID,'AW-18520723542');assert.equal(FIRST_DAILY_SEND_TO,'AW-18520723542/ByZ6CP_N99cdENagr_9E');
  assert.equal(new Set(CONSENT_REGIONS).size,32,'27 EU members, 3 EEA members, the UK and Switzerland');
});
test('the backend check is limited, private and never blocks a finished Daily',async()=>{
  const run={id:'11111111-1111-4111-8111-111111111111',player_id:'22222222-2222-4222-8222-222222222222',day:'2026-12-29',practice_filters:null,measurement_qa:'f',completion_platform:'web',completion_accepted_at:'2026-12-29T18:00:00Z'};
  const now=Date.parse('2026-12-29T18:00:05Z');let calls=0;
  const yes=async(sql,values)=>{calls++;assert.equal(sql,FIRST_DAILY_SQL);assert.deepEqual(values,[run.id,run.player_id]);return {rows:[{first_daily:1}]};};
  const reference=await firstDailyConversion(yes,run,now);
  assert.match(reference,/^[a-f0-9]{32}$/);assert.equal(await firstDailyConversion(yes,run,now),reference,'a retry repeats the reference');
  assert.equal(reference,conversionReference(run.id));assert.ok(!reference.includes(run.id.slice(0,8)));
  calls=0;
  for(const change of [{day:null},{practice_filters:{}},{measurement_qa:'t'},{measurement_qa:true},{completion_platform:'ios'},{completion_platform:'unknown'},{completion_accepted_at:null},{completion_accepted_at:'2026-12-28T17:00:00Z'}])
    assert.equal(await firstDailyConversion(yes,{...run,...change},now),null,JSON.stringify(change));
  assert.equal(calls,0,'ineligible runs never query');
  assert.equal(await firstDailyConversion(async()=>({rows:[]}),run,now),null);
  const log=console.error;console.error=()=>{};
  try{assert.equal(await firstDailyConversion(async()=>{throw Error('offline');},run,now),null);}finally{console.error=log;}
});
