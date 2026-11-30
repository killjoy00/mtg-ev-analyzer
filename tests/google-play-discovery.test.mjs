import test from 'node:test';
import assert from 'node:assert/strict';
import {createGooglePlaySubscriptionClient} from '../worker/google-play-api.mjs';
import {queueDueGooglePlaySubscriptions,discoverGooglePlayVoidedPurchases} from '../worker/google-play-discovery.mjs';
const now=Date.parse('2026-11-29T12:00:00Z'),DAY=86400000;
const fixtureToken='synthetic-void-token',fixtureOrder='synthetic-void-order';
test('voided API requests subscription orders and uses opaque continuation only',async()=>{
  const calls=[];
  const client=createGooglePlaySubscriptionClient({now:()=>now,getAccessToken:async()=> 'fixture-access',fetchImpl:async(url,init)=>{
    calls.push({url:new URL(url),init});return Response.json({});
  }});
  const start=now-DAY;
  await client.listVoidedPurchases({startTimeMs:start,endTimeMs:now});
  await client.listVoidedPurchases({startTimeMs:start,endTimeMs:now,pageToken:'opaque+page='});
  assert.equal(calls[0].url.pathname,'/androidpublisher/v3/applications/pro.packone.app/purchases/voidedpurchases');
  assert.equal(calls[0].url.searchParams.get('type'),'1');
  assert.equal(calls[0].url.searchParams.get('startTime'),String(start));
  assert.equal(calls[0].url.searchParams.get('endTime'),String(now));
  assert.equal(calls[1].url.searchParams.get('token'),'opaque+page=');
  assert.equal(calls[1].url.searchParams.has('startTime'),false);
  await assert.rejects(client.listVoidedPurchases({startTimeMs:now-31*DAY,endTimeMs:now}),{code:'PLAY_VOIDED_WINDOW'});
});
function fixture({incomplete=false,last=String(now-DAY),recordOutcome='queued'}={}){
  const calls=[],writes=[];let lease,pages=0;
  const query=async(sql,params)=>{
    if(sql.includes('pack1_claim_google_play_voided_scan')){
      lease=params[0];return {rows:[{last_complete_ms:last}]};
    }
    if(sql.includes('pack1_record_google_play_voided_order')){
      writes.push(params);assert.ok(params.every(p=>/^[a-f0-9]{64}$/.test(p)));
      return {rows:[{outcome:recordOutcome}]};
    }
    if(sql.includes('pack1_finish_google_play_voided_scan')){
      assert.equal(params[0],lease);calls.push({finish:params[1]??null});return {rows:[{finished:true}]};
    }
    assert.fail('Unexpected SQL');
  };
  const client={listVoidedPurchases:async opts=>{
    calls.push(opts);pages++;
    return {voidedPurchases:[{kind:'androidpublisher#voidedPurchase',purchaseToken:fixtureToken,
      orderId:fixtureOrder+pages}],tokenPagination:{nextPageToken:incomplete||pages===1?'page'+pages:null}};
  }};
  return {query,client,calls,writes,now:()=>now};
}
test('scan hashes orders separately, overlaps the watermark, and advances only after all pages',async()=>{
  const f=fixture();
  assert.deepEqual(await discoverGooglePlayVoidedPurchases(f),
    {claimed:true,pages:2,queued:2,duplicate:0,ignored:0,malformed:0,gap:false,advanced:true});
  assert.equal(f.calls[0].startTimeMs,now-DAY-3600000);
  assert.equal(f.calls[1].pageToken,'page1');
  assert.equal(f.calls[2].finish,String(now));
  assert.notEqual(f.writes[0][0],f.writes[1][0]);assert.equal(f.writes[0][1],f.writes[1][1]);
  assert.ok(!JSON.stringify(f.writes).includes(fixtureToken));
  assert.ok(!JSON.stringify(f.writes).includes(fixtureOrder));
});
test('partial pages and record failures do not advance watermark',async()=>{
  for(const options of [{incomplete:true},{recordOutcome:'order_conflict'}]){
    const f=fixture(options);
    await assert.rejects(discoverGooglePlayVoidedPurchases({...f,maxPages:2}));
    assert.equal(f.calls.at(-1).finish,null);
  }
});
test('old watermark reports a gap and respects provider window',async()=>{
  const f=fixture({last:String(now-35*DAY)});
  assert.equal((await discoverGooglePlayVoidedPurchases(f)).gap,true);
  assert.equal(f.calls[0].startTimeMs,now-29*DAY);
  assert.equal(f.calls.at(-1).finish,String(now-28*DAY));
});
test('periodic due refresh queues only existing token fingerprints',async()=>{
  const fp='a'.repeat(64),calls=[];
  const query=async(sql,params)=>{
    calls.push(sql);
    if(sql.includes('SELECT e.token_fingerprint'))return {rows:[{token_fingerprint:fp}]};
    assert.deepEqual(params,[fp]);return {rows:[{queued:true}]};
  };
  assert.deepEqual(await queueDueGooglePlaySubscriptions({query}),{selected:1,queued:1});
  assert.match(calls[0],/NOT EXISTS/);assert.match(calls[1],/pack1_queue_known_google_play_refresh/);
});

test('malformed voided records do not stall valid orders or cursor; malformed count remains visible',async()=>{
  for(const includeValid of [true,false]){
    const f=fixture();
    f.client.listVoidedPurchases=async()=>({voidedPurchases:[
      {kind:'androidpublisher#voidedPurchase',purchaseToken:fixtureToken},
      null,{kind:'androidpublisher#voidedPurchase',orderId:fixtureOrder,purchaseToken:'bad token'},
      ...(includeValid?[{kind:'androidpublisher#voidedPurchase',orderId:fixtureOrder,purchaseToken:fixtureToken}]:[]),
    ]});
    const r=await discoverGooglePlayVoidedPurchases(f);
    assert.equal(r.malformed,3);assert.equal(r.queued,includeValid?1:0);assert.equal(r.advanced,true);
    assert.equal(f.calls.at(-1).finish,String(now));
  }
});
