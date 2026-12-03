import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveGooglePlayResubscription} from '../worker/google-play-recovery.mjs';
import {googlePlayTokenFingerprint} from '../worker/google-play-subscriptions.mjs';
import {GOOGLE_PLAY_ELITE_PRODUCT_ID,GOOGLE_PLAY_ELITE_BASE_PLAN_ID} from '../worker/google-play-subscription-policy.mjs';

const owner='00000000-0000-4000-8000-000000000001',other='00000000-0000-4000-8000-000000000002';
const ref='pa01'+'a'.repeat(32),otherRef='pa01'+'b'.repeat(32);
const token='synthetic-resubscription-current',old='synthetic-resubscription-expired';
function fixture(){
  return {kind:'androidpublisher#subscriptionPurchaseV2',subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',
    acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',startTime:new Date(Date.now()-60000).toISOString(),
    lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
      expiryTime:new Date(Date.now()+3600000).toISOString(),autoRenewingPlan:{autoRenewEnabled:true}}],
    outOfAppPurchaseContext:{expiredExternalAccountIdentifiers:{obfuscatedExternalAccountId:ref},expiredPurchaseToken:old}};
}
function options(purchase,rows=[{auth_user_id:owner,account_binding:ref}],expectedAuthUserId=owner){
  const calls=[];
  return {calls,purchaseToken:token,expectedAuthUserId,
    client:{getSubscription:async value=>{assert.equal(value,token);return {purchase,observedAt:new Date().toISOString()};}},
    query:async(sql,params)=>{
      assert.match(sql,/pack1_resolve_google_play_resubscription/);
      assert.ok(!JSON.stringify(params).includes(old));
      calls.push(params);return {rows};
    }};
}
test('resubscription recovery resolves only provider historical evidence, never raw prior tokens',async()=>{
  for(const mode of ['both','ref','token']){
    const p=fixture();
    if(mode==='ref')delete p.outOfAppPurchaseContext.expiredPurchaseToken;
    if(mode==='token')delete p.outOfAppPurchaseContext.expiredExternalAccountIdentifiers;
    const o=options(p),r=await resolveGooglePlayResubscription(o);
    assert.equal(r.authUserId,owner);assert.equal(r.accountBinding,ref);assert.equal(r.state.eligible,true);
    assert.deepEqual(o.calls,[[mode==='token'?null:ref,mode==='ref'?null:googlePlayTokenFingerprint(old),googlePlayTokenFingerprint(token)]]);
    assert.ok(!JSON.stringify(r).includes(old));assert.ok(!JSON.stringify(r).includes(token));
  }
});
test('missing, conflicting, retired or another-account ownership cannot attach a resubscription',async()=>{
  for(const [mutate,rows,expected] of [
    [p=>delete p.outOfAppPurchaseContext,undefined,owner],
    [p=>{p.outOfAppPurchaseContext={};},undefined,owner],
    [p=>{p.outOfAppPurchaseContext.expiredPurchaseToken=token;},undefined,owner],
    [p=>{},[],owner],
    [p=>{},[{auth_user_id:other,account_binding:otherRef}],owner],
    [p=>{},undefined,other],
  ]){
    const p=fixture();mutate(p);
    await assert.rejects(resolveGooglePlayResubscription(options(p,rows,expected)),{code:'PLAY_RECOVERY_UNRESOLVED'});
  }
});
test('direct binding, already acknowledged, test, unsupported and pending purchases are not recovered',async()=>{
  for(const [mutate,code] of [
    [p=>{p.externalAccountIdentifiers={obfuscatedExternalAccountId:otherRef};},'PLAY_RECOVERY_DIRECT_BINDING'],
    [p=>{p.acknowledgementState='ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';},'PLAY_RECOVERY_ACK_STATE'],
    [p=>{p.testPurchase={};},'PLAY_TEST_PURCHASE'],
    [p=>{p.lineItems[0].productId='unsupported';},'PLAY_PRODUCT'],
    [p=>{p.subscriptionState='SUBSCRIPTION_STATE_PENDING';},'PLAY_RECOVERY_NOT_ELIGIBLE'],
  ]){
    const p=fixture();mutate(p);
    await assert.rejects(resolveGooglePlayResubscription(options(p)),{code});
  }
});
