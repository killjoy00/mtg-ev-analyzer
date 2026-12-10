import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {pacificDay,intendedDay,validateOpeningRun,clipTailStart,videoFilename,
  shortMetadata,youtubeReceiptMarker,INTRO_SECONDS,PACK_SECONDS,OUTRO_SECONDS,
  SHORT_SECONDS,TOTAL_FRAMES,TEMPLATE_VERSION,videoFilter} from '../scripts/daily-short.mjs';
import {youtubeAccessToken,checkedUploadLocation,uploadVideo,youtubeReceipt} from '../scripts/upload-daily-short.mjs';

const day='2026-10-10';
const fullRun={day,environment:'mixed',run_length:8,answers:[],complete:false,
  current:{puzzle_id:'f058bb854e7df6bbaf76258f2ba3c553',set_id:'msh',
    candidates:Array.from({length:14},(_,i)=>({id:`card-${i}`,image_url:`https://cards.scryfall.io/c${i}.jpg`}))}};

test('Pacific date changes at midnight Pacific, not at midnight UTC (DST and winter)',()=>{
  assert.equal(pacificDay(new Date('2026-10-11T05:00:00Z')),day);
  assert.equal(pacificDay(new Date('2026-10-11T07:00:00Z')),'2026-10-11');
  assert.equal(pacificDay(new Date('2026-01-11T07:59:00Z')),'2026-01-10');
  assert.equal(pacificDay(new Date('2026-01-11T08:00:00Z')),'2026-01-11');
});
test('Scheduled retries cannot record a new day using yesterday\'s trigger',()=>{
  const now=new Date('2026-10-11T17:00:00Z');
  assert.equal(intendedDay({now,event:'schedule',scheduledAt:new Date('2026-10-10T16:40:00Z')}),null);
  assert.equal(intendedDay({now,event:'schedule',scheduledAt:new Date('2026-10-11T16:40:00Z')}),'2026-10-11');
  assert.equal(intendedDay({now,event:'pull_request'}),'2026-10-11');
  assert.equal(intendedDay({now,event:'schedule'}),null);
});
test('Capture must be the unplayed main Daily with a complete first pack',()=>{
  assert.deepEqual(validateOpeningRun(fullRun,day),{day,environment:'mixed',
    puzzle_id:fullRun.current.puzzle_id,set_id:'msh',cards:14});
  for(const changed of [
    {day:'2026-10-09'},{environment:'powered-cube'},{complete:true},
    {answers:[{score:100}]},{current:{puzzle_id:'test',candidates:[]}},{run_length:10},
  ])assert.throws(()=>validateOpeningRun({...fullRun,...changed},day),/Live main Daily/);
});
test('Approved brand/pack/CTA timing is 1.5 + 6.5 + 2.0 seconds (300 frames)',()=>{
  assert.equal(INTRO_SECONDS,1.5);
  assert.equal(PACK_SECONDS,6.5);
  assert.equal(OUTRO_SECONDS,2);
  assert.equal(INTRO_SECONDS+PACK_SECONDS+OUTRO_SECONDS,SHORT_SECONDS);
  assert.equal(SHORT_SECONDS,10);
  assert.equal(TOTAL_FRAMES,300);
  assert.equal(TEMPLATE_VERSION,'branded-real-pack-v1');
  const graph=videoFilter(3.14);
  assert.match(graph,/trim=duration=1\.5/);
  assert.match(graph,/trim=start=3\.140:duration=6\.5/);
  assert.match(graph,/trim=duration=2/);
  assert.match(graph,/concat=n=3:v=1:a=0/);
  assert.throws(()=>videoFilter(-1),/start/);
  assert.equal(clipTailStart(10,6.5).toFixed(2),'3.42');
  assert.throws(()=>clipTailStart(6.5,6.5),/shorter/);
  assert.equal(videoFilename(day),'packone-daily-2026-10-10-10s.mp4');
});
test('YouTube title, description and receipt never spoil the trophy pick',()=>{
  const metadata=shortMetadata(day);
  assert.match(metadata.snippet.title,/#Shorts/);
  assert.match(metadata.snippet.description,/utm_source=youtube/);
  assert.match(metadata.snippet.description,/game=draft-run&daily=1/);
  assert.equal(metadata.status.privacyStatus,'public');
  assert.doesNotMatch(JSON.stringify(metadata),/trophy.*(pick|card)|correct.*answer/i);
  assert.equal(youtubeReceiptMarker(day),'packone-daily-youtube:2026-10-10\n');
  assert.throws(()=>videoFilename('2026-02-30'),/date/);
});
test('OAuth exchange submits refresh credentials only to the official token endpoint',async()=>{
  let requests=0;
  const token=await youtubeAccessToken({clientId:'id',clientSecret:'secret',refreshToken:'refresh',
    fetchImpl:async(url,options)=>{
      requests++;
      assert.equal(url,'https://oauth2.googleapis.com/token');
      assert.equal(options.method,'POST');
      assert.equal(options.body.get('grant_type'),'refresh_token');
      return Response.json({access_token:'realistic_fake_access_token'});
    }});
  assert.equal(requests,1);
  assert.equal(token,'realistic_fake_access_token');
});
test('YouTube upload is resumable and the destination hostname is pinned',async()=>{
  assert.throws(()=>checkedUploadLocation('https://www.googleapis.com.attacker.test/upload/youtube/v3/videos?id=1'),/untrusted/);
  assert.throws(()=>checkedUploadLocation('http://www.googleapis.com/upload/youtube/v3/videos'),/untrusted/);
  const calls=[];
  const value=await uploadVideo({accessToken:'fake',day,bytes:new Uint8Array(110000),fetchImpl:async(url,options)=>{
    calls.push({url,options});
    if(calls.length===1)return new Response(null,{status:200,
      headers:{location:'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fake'}});
    assert.equal(options.method,'PUT');
    assert.equal(options.body.byteLength,110000);
    return Response.json({id:'1a2B3c4D5e6',status:{privacyStatus:'private'}});
  }});
  assert.equal(value.id,'1a2B3c4D5e6');
  assert.equal(value.visibility,'private');
  const metadata=JSON.parse(calls[0].options.body);
  assert.equal(metadata.status.privacyStatus,'public');
  assert.match(calls[0].url,/uploadType=resumable/);
});
test('A YouTube refusal is retryable; a timeout or server error stays fail-closed',async()=>{
  const refusal=(initStatus,putStatus)=>uploadVideo({accessToken:'fake',day,bytes:new Uint8Array(110000),
    fetchImpl:async(url,options)=>{
      if(options.method==='POST')return new Response(null,{status:initStatus,
        headers:{location:'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fake'}});
      if(putStatus==='timeout')throw Object.assign(Error('timed out'),{name:'TimeoutError'});
      return Response.json({error:{code:putStatus}},{status:putStatus});
    }});
  await assert.rejects(refusal(403),e=>e.refused===true&&/initiation returned HTTP 403/.test(e.message));
  await assert.rejects(refusal(200,400),e=>e.refused===true&&/media upload returned HTTP 400/.test(e.message));
  await assert.rejects(refusal(200,503),e=>!e.refused,'a server error may have stored the video');
  await assert.rejects(refusal(200,'timeout'),e=>!e.refused,'a timeout may have stored the video');

  const original=globalThis.fetch;
  const writes=[];
  let stored=null;
  globalThis.fetch=async(url,options={})=>{
    const method=options.method||'GET';
    if(method==='GET')return Response.json(stored?[stored]:[]);
    const body=JSON.parse(options.body).body;
    writes.push({method,url:String(url),body});
    stored={id:77,user:{login:'github-actions[bot]'},body};
    return Response.json(stored);
  };
  try {
    const receipts=await youtubeReceipt({token:'gh',day});
    const claim=await receipts.claim();
    assert.match(writes.at(-1).body,/\nstatus: claimed/);
    await receipts.markFailed(claim);
    assert.equal(writes.at(-1).method,'PATCH');
    assert.match(writes.at(-1).url,/\/issues\/comments\/77$/);
    assert.match(writes.at(-1).body,/^packone-daily-youtube:2026-10-10\nstatus: failed/);
    const retry=await receipts.claim();
    assert.equal(retry.alreadyPosted,false,'a refused upload can be retried the same day');
    assert.match(writes.at(-1).body,/\nstatus: claimed/);
  } finally {globalThis.fetch=original;}
});

test('the retired generic recorder and scheduled upload cannot run',()=>{
  for(const file of ['.github/workflows/daily-youtube-short.yml','scripts/record-daily-short.mjs',
    'scripts/render-daily-short-brand.mjs'])assert.equal(existsSync(file),false,file);
});
