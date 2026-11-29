import test from 'node:test';
import assert from 'node:assert/strict';
import {encryptGooglePlayToken,decryptGooglePlayToken,observeAndApplyGooglePlaySubscription,issueGooglePlayAccountRef} from '../worker/google-play-persistence.mjs';
import {validGooglePlayAccountRef,googlePlayTokenFingerprint} from '../worker/google-play-subscriptions.mjs';
import {GOOGLE_PLAY_ELITE_PRODUCT_ID,GOOGLE_PLAY_ELITE_BASE_PLAN_ID} from '../worker/google-play-subscription-policy.mjs';

const authUserId='00000000-0000-4000-8000-000000000001';
const purchaseToken='synthetic-persistence-token';
const binding='pa01'+'a'.repeat(32);
const tokenEncryption={keyId:'fixture-key',key:Buffer.alloc(32,7)};
const fingerprint=googlePlayTokenFingerprint(purchaseToken);
const keyForId=id=>id===tokenEncryption.keyId?tokenEncryption.key:null;
const args={authUserId,purchaseToken,tokenEncryption};

function fixture() {
  return {
    kind:'androidpublisher#subscriptionPurchaseV2',
    subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',
    acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',
    startTime:new Date(Date.now()-60000).toISOString(),
    externalAccountIdentifiers:{obfuscatedExternalAccountId:binding},
    lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,
      expiryTime:new Date(Date.now()+3600000).toISOString(),
      offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
      autoRenewingPlan:{autoRenewEnabled:true}}],
  };
}
function provider(purchase=fixture()) {
  return {getSubscription:async token=>{
    assert.equal(token,purchaseToken);
    return {purchase,observedAt:new Date().toISOString()};
  }};
}

test('encrypted token uses randomized authenticated encryption and key id; fingerprint is associated data',()=>{
  const first=encryptGooglePlayToken(purchaseToken,tokenEncryption);
  const second=encryptGooglePlayToken(purchaseToken,tokenEncryption);
  assert.notEqual(first,second);
  assert.ok(!first.includes(purchaseToken));
  assert.equal(decryptGooglePlayToken(first,fingerprint,keyForId),purchaseToken);
  assert.equal(decryptGooglePlayToken(second,fingerprint,keyForId),purchaseToken);
  const bits=first.split('.');
  bits[4]=(bits[4][0]==='A'?'B':'A')+bits[4].slice(1);
  for(const [envelope,hash,keys] of [
    [bits.join('.'),fingerprint,keyForId],
    [first,'f'.repeat(64),keyForId],
    [first,fingerprint,()=>Buffer.alloc(32,8)],
    [first,fingerprint,()=>null],
  ])assert.throws(()=>decryptGooglePlayToken(envelope,hash,keys),{code:'PLAY_TOKEN_DECRYPT'});
  assert.throws(()=>encryptGooglePlayToken(purchaseToken,{keyId:'wrong',key:Buffer.alloc(31)}),{code:'PLAY_TOKEN_KEY'});
});

test('allocate observation revision before read; persist only verified normalized data and encrypted token',async()=>{
  const actions=[];
  const client={getSubscription:async()=>{actions.push('provider');return {purchase:fixture(),observedAt:new Date().toISOString()};}};
  const query=async(sql,params)=>{
    if(sql.includes('SELECT ref FROM')){actions.push('reference');return {rows:[{ref:binding}]};}
    if(sql.includes('nextval')){actions.push('revision');return {rows:[{revision:'9007199254740993'}]};}
    actions.push('apply');
    assert.ok(sql.includes('pack1_apply_google_play_subscription_state'));
    assert.equal(params[0],authUserId);
    assert.equal(params[1],binding);
    assert.equal(params[2],fingerprint);
    assert.equal(decryptGooglePlayToken(params[3],fingerprint,keyForId),purchaseToken);
    assert.equal(params[11],'9007199254740993');
    assert.ok(!JSON.stringify(params).includes(purchaseToken));
    return {rows:[{applied:'t',outcome:'applied'}]};
  };
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,client,query}),{applied:true,outcome:'applied'});
  assert.deepEqual(actions,['reference','revision','provider','apply']);
});

test('identity failure and test purchases never reach entitlement application',async()=>{
  for(const mutate of [p=>delete p.externalAccountIdentifiers,p=>{p.testPurchase={};}]){
    const purchase=fixture();mutate(purchase);
    let count=0;
    await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client:provider(purchase),
      query:async(sql)=>{count++;return {rows:[sql.includes('SELECT ref FROM')?{ref:binding}:{revision:'1'}]};}}));
    assert.equal(count,2);
  }
});

test('rejected observations are not reported as applied and DB error details are redacted',async()=>{
  let count=0;
  const query=async(sql)=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(count++===0)return {rows:[{revision:'1'}]};
    return {rows:[{applied:'f',outcome:'stale'}]};
  };
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,client:provider(),query}),{applied:false,outcome:'stale'});
  count=0;
  await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client:provider(),
    query:async(sql)=>{if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};if(count++===0)return {rows:[{revision:'1'}]};throw Error('synthetic confidential details');}}),
    e=>e.code==='PLAY_DB_APPLY'&&!e.message.includes('confidential'));
});

test('account reference issuance delegates to SQL and never uses a caller-selected reference',async()=>{
  const result=await issueGooglePlayAccountRef(async(sql,params)=>{
    assert.match(sql,/pack1_issue_google_play_account_ref/);
    assert.equal(params[0],authUserId);
    assert.equal(validGooglePlayAccountRef(params[1]),true);
    return {rows:[{ref:binding}]};
  },authUserId);
  assert.equal(result,binding);
  await assert.rejects(issueGooglePlayAccountRef(async()=>({rows:[{ref:null}]}),authUserId),{code:'PLAY_ACCOUNT_UNAVAILABLE'});
});
