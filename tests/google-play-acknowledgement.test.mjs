import test from 'node:test';
import assert from 'node:assert/strict';
import {encryptGooglePlayToken} from '../worker/google-play-persistence.mjs';
import {googlePlayTokenFingerprint} from '../worker/google-play-subscriptions.mjs';
import {processGooglePlayAcknowledgementBatch} from '../worker/google-play-acknowledgement.mjs';
import {GOOGLE_PLAY_ELITE_PRODUCT_ID,GOOGLE_PLAY_ELITE_BASE_PLAN_ID} from '../worker/google-play-subscription-policy.mjs';

const token='synthetic-ack-fixture-token',fp=googlePlayTokenFingerprint(token);
const account='00000000-0000-4000-8000-000000000001',binding='pa01'+'a'.repeat(32);
const tokenEncryption={keyId:'fixture',key:Buffer.alloc(32,19)};
function fixture({state='ACTIVE',ack=false,check=ack?'acknowledged':'ready',providerFailure=false,postFailure=false,
  expectedResult='acknowledged',finish='completed',corrupt=false}={}){
  const purchase={kind:'androidpublisher#subscriptionPurchaseV2',subscriptionState:'SUBSCRIPTION_STATE_'+state,
    acknowledgementState:ack?'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED':'ACKNOWLEDGEMENT_STATE_PENDING',
    startTime:new Date(Date.now()-60000).toISOString(),externalAccountIdentifiers:{obfuscatedExternalAccountId:binding},
    lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
      expiryTime:new Date(Date.now()+3600000).toISOString(),autoRenewingPlan:{autoRenewEnabled:true}}]};
  let lease,claims=0,reads=0,posts=0;const events=[];
  const client={getSubscription:async value=>{
    assert.equal(value,token);reads++;events.push('read');
    if(providerFailure)throw Object.assign(Error('synthetic confidential error'),{retryable:true,code:'PLAY_TRANSPORT'});
    return {purchase,observedAt:new Date().toISOString()};
  },acknowledgeSubscription:async value=>{
    assert.equal(value,token);posts++;events.push('post');
    if(postFailure)throw Object.assign(Error('synthetic confidential error'),{retryable:true,code:'PLAY_TRANSPORT'});
  }};
  const query=async(sql,params)=>{
    assert.ok(!JSON.stringify(params).includes(token));
    if(sql.includes('pack1_claim_google_play_ack')){
      if(claims++)return {rows:[]};lease=params[0];assert.equal(params[1],fp);
      return {rows:[{token_fingerprint:fp,auth_user_id:account,account_binding:binding,
        encrypted_token:corrupt?'invalid':encryptGooglePlayToken(token,tokenEncryption)}]};
    }
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[{version:'9007199254740993',status:state.toLowerCase(),
      starts_at:purchase.startTime,expires_at:purchase.lineItems[0].expiryTime}]};
    if(sql.includes('pack1_apply_google_play_subscription_state')){
      events.push('apply');return {rows:[{applied:true,outcome:'applied'}]};
    }
    if(sql.includes('pack1_queue_google_play_reconciliation'))return {rows:[{queued:true}]};
    if(sql.includes('pack1_check_google_play_ack')){
      events.push('check');assert.deepEqual(params,[account,binding,fp,lease,'9007199254740994']);
      return {rows:[{outcome:check}]};
    }
    if(sql.includes('pack1_finish_google_play_ack')){
      events.push('finish');assert.deepEqual(params,[account,binding,fp,lease,expectedResult]);
      return {rows:[{outcome:finish}]};
    }
    assert.fail('Unexpected query');
  };
  return {query,client,keyForId:id=>id===tokenEncryption.keyId?tokenEncryption.key:null,tokenEncryption,
    tokenFingerprint:fp,events,counts:()=>({reads,posts})};
}
test('acknowledgement follows fresh verification, durable apply, and exact-version preflight',async()=>{
  const f=fixture();assert.deepEqual(await processGooglePlayAcknowledgementBatch(f),
    {claimed:1,completed:1,rescheduled:0,lease_lost:0,posted:1,dead_lettered:0});
  assert.deepEqual(f.events,['read','apply','check','post','finish']);
});
test('already acknowledged provider state never posts twice',async()=>{
  const f=fixture({ack:true});assert.equal((await processGooglePlayAcknowledgementBatch(f)).completed,1);
  assert.equal(f.counts().posts,0);
});
test('no mutation after a conflict, pending state, deletion-like refusal or lost lease',async()=>{
  for(const opts of [{check:'conflict',expectedResult:'retry_required'},{state:'PENDING',expectedResult:'not_eligible'},
    {check:'not_eligible',expectedResult:'not_eligible'},{check:'lease_lost',expectedResult:'retry_required'}]){
    const f=fixture({...opts,finish:'rescheduled'});assert.equal((await processGooglePlayAcknowledgementBatch(f)).rescheduled,1);
    assert.equal(f.counts().posts,0);
  }
});
test('provider failure, lost POST response and corrupt envelope do not falsely complete',async()=>{
  for(const opts of [{providerFailure:true,expectedResult:'retry_required'},
    {postFailure:true,expectedResult:'provider_failure'},{corrupt:true,expectedResult:'decrypt_failure'}]){
    const f=fixture({...opts,finish:'rescheduled'});const r=await processGooglePlayAcknowledgementBatch(f);
    assert.equal(r.completed,0);assert.equal(r.rescheduled,1);assert.equal(r.posted,0);
  }
});

test('resubscription acknowledgement completes only after a fresh direct binding is verified',async()=>{
  for(const directBindingAppears of [true,false]){
    const events=[];let lease,posted=false,version=1;
    const base={kind:'androidpublisher#subscriptionPurchaseV2',subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',
      startTime:new Date(Date.now()-60000).toISOString(),
      lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
        expiryTime:new Date(Date.now()+3600000).toISOString(),autoRenewingPlan:{autoRenewEnabled:true}}]};
    const historical={...base,acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',
      outOfAppPurchaseContext:{expiredExternalAccountIdentifiers:{obfuscatedExternalAccountId:binding}}};
    const direct={...base,acknowledgementState:'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
      ...(directBindingAppears?{externalAccountIdentifiers:{obfuscatedExternalAccountId:binding}}:{})};
    const client={getSubscription:async()=>({purchase:posted?direct:historical,observedAt:new Date().toISOString()}),
      acknowledgeSubscription:async(value,options)=>{
        assert.equal(value,token);assert.deepEqual(options,{resubscriptionAccountBinding:binding});
        events.push('post');posted=true;
      }};
    const query=async(sql,params)=>{
      if(sql.includes('pack1_claim_google_play_ack')){
        lease=params[0];return {rows:[{token_fingerprint:fp,auth_user_id:account,account_binding:binding,
          encrypted_token:encryptGooglePlayToken(token,tokenEncryption)}]};
      }
      if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
      if(sql.includes('SELECT apply_version'))return {rows:[{version:String(version),status:'active',
        starts_at:base.startTime,expires_at:base.lineItems[0].expiryTime,recovery_binding_pending:true}]};
      if(sql.includes('pack1_resolve_google_play_resubscription'))return {rows:[{auth_user_id:account,account_binding:binding}]};
      if(sql.includes('pack1_apply_google_play_resubscription')){
        events.push('historical apply');version++;return {rows:[{applied:true,outcome:'applied'}]};
      }
      if(sql.includes('pack1_check_google_play_ack')){
        assert.equal(params[4],'2');events.push('check');return {rows:[{outcome:'ready_resubscription'}]};
      }
      if(sql.includes('pack1_apply_google_play_subscription_state')){
        assert.equal(params[10],true);assert.equal(params[11],'2');version++;
        events.push('direct apply');return {rows:[{applied:true,outcome:'applied'}]};
      }
      if(sql.includes('pack1_finish_google_play_ack')){
        assert.equal(params[3],lease);events.push('finish');
        assert.equal(params[4],directBindingAppears?'acknowledged':'internal_failure');
        return {rows:[{outcome:directBindingAppears?'completed':'rescheduled'}]};
      }
      assert.fail('Unexpected SQL');
    };
    const result=await processGooglePlayAcknowledgementBatch({query,client,tokenFingerprint:fp,tokenEncryption,
      keyForId:id=>id===tokenEncryption.keyId?tokenEncryption.key:null});
    assert.equal(result.posted,1);assert.equal(result.completed,directBindingAppears?1:0);
    assert.deepEqual(events,directBindingAppears?['historical apply','check','post','direct apply','finish']:
      ['historical apply','check','post','finish']);
  }
});
