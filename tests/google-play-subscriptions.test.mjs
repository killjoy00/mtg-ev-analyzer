import test from 'node:test';
import assert from 'node:assert/strict';
import { createGooglePlaySubscriptionClient } from '../worker/google-play-api.mjs';
import {
  GOOGLE_PLAY_ELITE_PRODUCT_ID as productId, GOOGLE_PLAY_ELITE_BASE_PLAN_ID as basePlanId,
  googlePlaySubscriptionAction, nativeGooglePlaySubscriptionAction, validGooglePlayPurchaseToken,
} from '../worker/google-play-subscription-policy.mjs';
import {
  newGooglePlayAccountRef, validGooglePlayAccountRef, googlePlayTokenFingerprint, normalizeGooglePlaySubscription, googlePlayReconciliationObservation,
} from '../worker/google-play-subscriptions.mjs';

const binding = 'pa01'+'a'.repeat(32);
const otherBinding = 'pa01'+'b'.repeat(32);
const observedAt = '2026-11-28T12:00:00.000Z';
const now = Date.parse(observedAt);
const future = '2026-12-28T12:00:00.123456789Z';
const past = '2026-11-27T12:00:00Z';
const token = 'fixture-token';
const options = {purchaseToken:token, expectedAccountBinding:binding, observedAt, now};
function fixture(state = 'ACTIVE') {
  return {
    kind:'androidpublisher#subscriptionPurchaseV2',
    startTime:'2026-10-28T12:00:00Z',
    subscriptionState:'SUBSCRIPTION_STATE_' + state,
    acknowledgementState:'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
    externalAccountIdentifiers:{obfuscatedExternalAccountId:binding},
    lineItems:[{productId, offerDetails:{basePlanId}, expiryTime:future,
      autoRenewingPlan:{autoRenewEnabled:state !== 'CANCELED'}}],
  };
}
const normalize = (p, overrides = {}) => normalizeGooglePlaySubscription(p, {...options,...overrides});

test('exact route contract does not mark notifications as native account routes', () => {
  assert.equal(googlePlaySubscriptionAction('/v1/google-play-subscriptions/mobile/status','GET'),'status');
  assert.equal(nativeGooglePlaySubscriptionAction('/v1/google-play-subscriptions/mobile/verify','POST'),'verify');
  assert.equal(googlePlaySubscriptionAction('/v1/google-play-subscriptions/notifications','POST'),'notification');
  assert.equal(nativeGooglePlaySubscriptionAction('/v1/google-play-subscriptions/notifications','POST'),null);
  for (const path of ['/v1/google-play-subscriptions/mobile/verify/','/v1/google-play-subscriptions/anything']) {
    assert.equal(googlePlaySubscriptionAction(path,'POST'),null);
  }
  assert.equal(googlePlaySubscriptionAction('/v1/google-play-subscriptions/mobile/verify','GET'),null);
});

test('random account reference is versioned, opaque, and within Play length limit', () => {
  const first=newGooglePlayAccountRef(),second=newGooglePlayAccountRef();
  assert.match(first,/^pa01[0-9a-f]{32}$/);
  assert.notEqual(first,second);
  assert.equal(first.length,36);
  assert.equal(validGooglePlayAccountRef(first),true);
  for(const invalid of [null,'a'.repeat(64),'pa02'+'a'.repeat(32),'pa01'+'a'.repeat(31)]) {
    assert.equal(validGooglePlayAccountRef(invalid),false);
  }
});

test('provider start clock skew is bounded and retryable',()=>{
  for(const ms of [2000,240000]){
    const p=fixture();p.startTime=new Date(now+ms).toISOString();
    assert.equal(normalize(p).eligible,true);
  }
  const p=fixture();p.startTime=new Date(now+600000).toISOString();
  assert.throws(()=>normalize(p),e=>e.code==='PLAY_CLOCK_SKEW'&&e.retryable===true);
});

test('paid-period cancellation and grace keep access; pending, hold, pause and expiry do not', () => {
  for (const state of ['ACTIVE','IN_GRACE_PERIOD','CANCELED']) {
    const result=normalize(fixture(state));
    assert.equal(result.eligible,true,state);
    assert.equal(result.environment,'Production');
    assert.equal(result.expiresAt,'2026-12-28T12:00:00.123Z');
  }
  for (const state of ['PENDING','ON_HOLD','PAUSED','EXPIRED','PENDING_PURCHASE_CANCELED']) {
    assert.equal(normalize(fixture(state)).eligible,false,state);
  }
  const expired=fixture();expired.lineItems[0].expiryTime=past;
  assert.equal(normalize(expired).eligible,false);
  const pending=fixture('PENDING');delete pending.startTime;delete pending.lineItems[0].expiryTime;
  assert.equal(normalize(pending).eligible,false);
});

test('new purchase requires acknowledgement only after eligible state', () => {
  const p=fixture();
  p.acknowledgementState='ACKNOWLEDGEMENT_STATE_PENDING';
  assert.equal(normalize(p).needsAcknowledgement,true);
  p.subscriptionState='SUBSCRIPTION_STATE_PENDING';
  assert.equal(normalize(p).needsAcknowledgement,false);
  assert.equal(normalize(fixture()).needsAcknowledgement,false);
});

test('missing or different account identity fails closed; no raw identifiers in error', () => {
  const p=fixture();
  delete p.externalAccountIdentifiers;
  assert.throws(()=>normalize(p),{code:'PLAY_ACCOUNT_MISMATCH'});
  p.externalAccountIdentifiers={obfuscatedExternalAccountId:otherBinding};
  assert.throws(()=>normalize(p),error=>error.code==='PLAY_ACCOUNT_MISMATCH'&&!error.message.includes(binding));
});

test('strictly reject unintended product, base plan, extra items, prepaid, offers and installments', () => {
  const cases=[
    p=>p.lineItems[0].productId='wrong',
    p=>p.lineItems[0].offerDetails.basePlanId='annual',
    p=>p.lineItems.push({...p.lineItems[0]}),
    p=>p.lineItems[0].prepaidPlan={},
    p=>delete p.lineItems[0].autoRenewingPlan,
    p=>p.lineItems[0].autoRenewingPlan.installmentDetails={},
    p=>p.lineItems[0].offerDetails.offerId='trial',
  ];
  for(const mutate of cases){const p=fixture();mutate(p);assert.throws(()=>normalize(p),{code:'PLAY_PRODUCT'});}
});

test('malformed and unknown provider responses are errors rather than revocations', () => {
  assert.throws(()=>normalize({}),{code:'PLAY_RESPONSE'});
  assert.throws(()=>normalize(fixture('UNSPECIFIED')),{code:'PLAY_STATE'});
  const p=fixture();p.acknowledgementState='ACKNOWLEDGEMENT_STATE_UNSPECIFIED';
  assert.throws(()=>normalize(p),{code:'PLAY_STATE'});
  const invalid=fixture();invalid.lineItems[0].expiryTime='bad-date';
  assert.throws(()=>normalize(invalid),{code:'PLAY_TIMESTAMP'});
  assert.throws(()=>normalize(fixture(),{observedAt:future}),{code:'PLAY_TIMESTAMP'});
});

test('test purchases are denied by default and explicitly distinguished', () => {
  const p=fixture();p.testPurchase={};
  assert.throws(()=>normalize(p),{code:'PLAY_TEST_PURCHASE'});
  assert.equal(normalize(p,{allowTest:true}).environment,'Sandbox');
});

test('token fingerprints retain linked chain information without raw tokens', () => {
  const p=fixture();p.linkedPurchaseToken='older-fixture-token';
  const result=normalize(p);
  assert.equal(result.tokenFingerprint,googlePlayTokenFingerprint(token));
  assert.equal(result.linkedTokenFingerprint,googlePlayTokenFingerprint(p.linkedPurchaseToken));
  assert.ok(!JSON.stringify(result).includes(token));
  assert.ok(!JSON.stringify(result).includes(p.linkedPurchaseToken));
  p.linkedPurchaseToken=token;
  assert.throws(()=>normalize(p),{code:'PLAY_LINKED_TOKEN'});
  for(const invalid of ['','..','.', 'a b','a\n','a'.repeat(4097)]) {
    assert.equal(validGooglePlayPurchaseToken(invalid),false);
  }
});

test('API uses fixed application, v2 read, acknowledgement POST and encoded token', async () => {
  const calls=[];
  const client=createGooglePlaySubscriptionClient({
    getAccessToken:async()=> 'fixture-oauth',
    now:()=>now,
    fetchImpl:async(url,init)=>{
      calls.push({url,init});
      return init.method==='GET'?Response.json(fixture()):new Response(null,{status:204});
    },
  });
  const opaque='example/?#token';
  const result=await client.getSubscription(opaque);
  assert.equal(result.observedAt,observedAt);
  assert.equal(result.purchase.kind,'androidpublisher#subscriptionPurchaseV2');
  await client.acknowledgeSubscription(opaque);
  const root='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/pro.packone.app';
  assert.equal(calls[0].url,root+'/purchases/subscriptionsv2/tokens/'+encodeURIComponent(opaque));
  assert.equal(calls[1].url,root+'/purchases/subscriptions/'+productId+'/tokens/'+encodeURIComponent(opaque)+':acknowledge');
  assert.equal(calls[1].init.method,'POST');
  assert.equal(calls[1].init.body,'{}');
  assert.equal(calls[0].init.headers.authorization,'Bearer fixture-oauth');
  assert.equal(calls[0].init.redirect,'error');
  await assert.rejects(client.getSubscription('..'),{code:'PLAY_TOKEN_INVALID'});
  assert.equal(calls.length,2);
  await client.acknowledgeSubscription(opaque,{resubscriptionAccountBinding:binding});
  assert.deepEqual(JSON.parse(calls[2].init.body),{externalAccountIds:{obfuscatedAccountId:binding}});
  await assert.rejects(client.acknowledgeSubscription(opaque,{resubscriptionAccountBinding:'wrong'}),{code:'PLAY_ACCOUNT_MISMATCH'});
  assert.equal(calls.length,3);
});

test('upstream credentials, URLs and response bodies never appear in errors', async () => {
  const client=createGooglePlaySubscriptionClient({
    getAccessToken:async()=> 'fixture-oauth',
    fetchImpl:async()=>new Response('fixture-token fixture-oauth',{status:429}),
  });
  await assert.rejects(client.getSubscription(token),e=>e.providerStatus===429&&e.retryable
    &&!JSON.stringify(e).includes(token)&&!e.message.includes('fixture-oauth'));
  const transport=createGooglePlaySubscriptionClient({
    getAccessToken:async()=> 'fixture-oauth',
    fetchImpl:async()=>{throw Error('sensitive upstream detail');},
  });
  await assert.rejects(transport.getSubscription(token),e=>e.code==='PLAY_TRANSPORT'&&!e.message.includes('sensitive'));
  const invalid=createGooglePlaySubscriptionClient({
    getAccessToken:async()=> 'fixture-oauth',
    fetchImpl:async()=>new Response('bad json'),
  });
  await assert.rejects(invalid.getSubscription(token),{code:'PLAY_RESPONSE'});
  assert.throws(()=>createGooglePlaySubscriptionClient(),{code:'PLAY_AUTH_UNCONFIGURED'});
});

test('authenticated expired purchase denies a known token even with unsupported or absent ancillary fields',()=>{
  for(const mutate of [p=>{p.lineItems[0].offerDetails.offerId='unsupported';},p=>delete p.lineItems,
    p=>{delete p.acknowledgementState;p.linkedPurchaseToken=token;p.startTime='bad-date';}]){
    const p=fixture('EXPIRED');mutate(p);
    const result=googlePlayReconciliationObservation(p,options,{known:true});
    assert.equal(result.state,'expired');
    assert.equal(result.denyOnly,true);
    assert.equal(result.eligible,false);
    assert.equal(result.needsAcknowledgement,false);
    assert.equal(result.denialReason,'PLAY_EXPIRED');
  }
});

test('unsupported authenticated product or explicit unknown state is reversible denial only for a known token',()=>{
  const p=fixture();p.lineItems[0].offerDetails.offerId='unsupported';
  for(const [purchase,reason] of [[p,'PLAY_PRODUCT'],[fixture('NEW_PROVIDER_STATE'),'PLAY_STATE']]){
    assert.throws(()=>googlePlayReconciliationObservation(purchase,options),{code:reason});
    const result=googlePlayReconciliationObservation(purchase,options,{known:true});
    assert.equal(result.state,'ineligible');
    assert.equal(result.denialReason,reason);
    assert.equal(result.denyOnly,true);
    assert.equal(result.needsAcknowledgement,false);
  }
});

test('denial path never trusts wrong account, test environment, or unauthenticated/malformed envelope',()=>{
  for(const [mutate,code] of [
    [p=>delete p.externalAccountIdentifiers,'PLAY_ACCOUNT_MISMATCH'],
    [p=>{p.externalAccountIdentifiers.obfuscatedExternalAccountId=otherBinding;},'PLAY_ACCOUNT_MISMATCH'],
    [p=>{p.testPurchase={};},'PLAY_TEST_PURCHASE'],
    [p=>delete p.kind,'PLAY_RESPONSE'],
    [p=>delete p.subscriptionState,'PLAY_STATE'],
  ]){
    const p=fixture('EXPIRED');mutate(p);
    assert.throws(()=>googlePlayReconciliationObservation(p,options,{known:true}),{code});
  }
});
