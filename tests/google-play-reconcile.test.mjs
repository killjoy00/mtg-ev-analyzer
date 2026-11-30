import test from 'node:test';
import assert from 'node:assert/strict';
import {encryptGooglePlayToken} from '../worker/google-play-persistence.mjs';
import {googlePlayTokenFingerprint} from '../worker/google-play-subscriptions.mjs';
import {processGooglePlayReconcileBatch} from '../worker/google-play-reconcile.mjs';
import {GOOGLE_PLAY_ELITE_PRODUCT_ID,GOOGLE_PLAY_ELITE_BASE_PLAN_ID} from '../worker/google-play-subscription-policy.mjs';

const token='synthetic-reconcile-fixture-token';
const fingerprint=googlePlayTokenFingerprint(token);
const account='00000000-0000-4000-8000-000000000001';
const binding='pa01'+'a'.repeat(32);
const tokenEncryption={keyId:'fixture',key:Buffer.alloc(32,17)};
const purchase={kind:'androidpublisher#subscriptionPurchaseV2',subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',
  acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',startTime:new Date(Date.now()-60000).toISOString(),
  externalAccountIdentifiers:{obfuscatedExternalAccountId:binding},
  lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
    expiryTime:new Date(Date.now()+3600000).toISOString(),autoRenewingPlan:{autoRenewEnabled:true}}]};
function fixture({providerFailure=false,corrupt=false,finish='completed',expectedResult='complete',discordant=false}={}){
  let lease,claims=0,reads=0,finishes=0;
  const client={getSubscription:async value=>{
    assert.equal(value,token);reads++;
    if(providerFailure)throw Object.assign(Error('synthetic confidential detail'),{retryable:true,code:'PLAY_TRANSPORT'});
    return {observedAt:new Date().toISOString(),purchase:discordant&&reads%2===0?
      {...purchase,subscriptionState:'SUBSCRIPTION_STATE_ON_HOLD'}:purchase};
  }};
  const query=async(sql,params)=>{
    assert.ok(!JSON.stringify(params).includes(token));
    if(sql.includes('pack1_claim_google_play_reconciliation')){
      if(claims++)return {rows:[]};
      lease=params[0];assert.match(lease,/^[0-9a-f-]{36}$/);
      return {rows:[{token_fingerprint:fingerprint,auth_user_id:account,account_binding:binding,
        encrypted_token:corrupt?'not-an-envelope':encryptGooglePlayToken(token,tokenEncryption),
        enqueue_version:'9007199254740993'}]};
    }
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[]};
    if(sql.includes('pack1_apply_google_play_subscription_state')){
      assert.ok(!discordant&&!providerFailure&&!corrupt);
      assert.equal(params[2],fingerprint);
      return {rows:[{applied:true,outcome:'applied'}]};
    }
    if(sql.includes('pack1_finish_google_play_reconciliation')){
      finishes++;
      assert.deepEqual(params,[fingerprint,lease,'9007199254740993',expectedResult]);
      return {rows:[{outcome:finish}]};
    }
    assert.fail('Unexpected query, including a self-enqueue');
  };
  return {query,client,keyForId:id=>id===tokenEncryption.keyId?tokenEncryption.key:null,
    tokenEncryption,counts:()=>({reads,finishes})};
}
test('reconciliation decrypts only internally, fetches fresh state, and completes with exact lease and bigint version',async()=>{
  const f=fixture();
  assert.deepEqual(await processGooglePlayReconcileBatch(f),{claimed:1,completed:1,rescheduled:0,newer_request:0,lease_lost:0,dead_lettered:0});
  assert.deepEqual(f.counts(),{reads:2,finishes:1});
});
test('provider failure and corrupt envelope remain durable with safe result codes',async()=>{
  for(const opts of [{providerFailure:true,expectedResult:'provider_failure',finish:'rescheduled'},
    {corrupt:true,expectedResult:'decrypt_failure',finish:'rescheduled'}]){
    const f=fixture(opts);
    assert.deepEqual(await processGooglePlayReconcileBatch(f),{claimed:1,completed:0,rescheduled:1,newer_request:0,lease_lost:0,dead_lettered:0});
    assert.deepEqual(f.counts(),{reads:opts.corrupt?0:1,finishes:1});
  }
});
test('disagreeing provider reads never self-enqueue or complete; newer external request survives',async()=>{
  const f=fixture({discordant:true,expectedResult:'retry_required',finish:'newer_request'});
  assert.deepEqual(await processGooglePlayReconcileBatch(f),{claimed:1,completed:0,rescheduled:0,newer_request:1,lease_lost:0,dead_lettered:0});
  assert.deepEqual(f.counts(),{reads:6,finishes:1});
});
test('a lease lost before completion is not reported as successful',async()=>{
  const f=fixture({finish:'lease_lost'});
  assert.equal((await processGooglePlayReconcileBatch(f)).completed,0);
});
