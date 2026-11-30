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

test('version snapshot precedes fresh reads; first grant requires agreement',async()=>{
  const actions=[],purchase=fixture();
  const client={getSubscription:async()=>{actions.push('provider');return {purchase,observedAt:new Date().toISOString()};}};
  const query=async(sql,params)=>{
    if(sql.includes('SELECT ref FROM')){actions.push('reference');return {rows:[{ref:binding}]};}
    if(sql.includes('SELECT apply_version')){actions.push('version');return {rows:[]};}
    actions.push('apply');
    assert.ok(sql.includes('pack1_apply_google_play_subscription_state'));
    assert.equal(params[0],authUserId);
    assert.equal(params[1],binding);
    assert.equal(params[2],fingerprint);
    assert.equal(decryptGooglePlayToken(params[3],fingerprint,keyForId),purchaseToken);
    assert.equal(params[11],'0');
    assert.equal(params[13],true);
    assert.ok(!JSON.stringify(params).includes(purchaseToken));
    return {rows:[{applied:'t',outcome:'applied'}]};
  };
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,client,query}),{applied:true,outcome:'applied'});
  assert.deepEqual(actions,['reference','version','provider','provider','apply']);
});

test('CAS conflicts re-read provider state in both access-transition directions',async()=>{
  const active=fixture();
  const hold={...active,subscriptionState:'SUBSCRIPTION_STATE_ON_HOLD'};
  const expiry=active.lineItems[0].expiryTime,start=active.startTime;
  for(const [initial,changed,initialStatus,changedStatus] of [[active,hold,'active','on_hold'],[hold,active,'on_hold','active']]){
    const actions=[],reads=[initial,changed,changed];
    let writes=0;
    const query=async(sql,params)=>{
      if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
      if(sql.includes('SELECT apply_version'))return {rows:[{version:writes?'2':'1',status:initialStatus,starts_at:start,expires_at:expiry}]};
      actions.push([params[11],params[6],params[13]]);
      return {rows:[++writes===1?{applied:'f',outcome:'conflict'}:{applied:'t',outcome:'applied'}]};
    };
    const client={getSubscription:async()=>({purchase:reads.shift(),observedAt:new Date().toISOString()})};
    assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),{applied:true,outcome:'applied'});
    assert.deepEqual(actions,[['1',initialStatus,false],['2',changedStatus,true]]);
    assert.equal(reads.length,0);
  }
});

test('discordant authenticated provider reads never grant or revoke; exhaustion durably queues',async()=>{
  const active=fixture(),hold={...active,subscriptionState:'SUBSCRIPTION_STATE_ON_HOLD'};
  let reads=0;
  const client={getSubscription:async()=>({purchase:reads++%2===0?active:hold,observedAt:new Date().toISOString()})};
  const query=async sql=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[]};
    if(sql.includes('pack1_queue_google_play_reconciliation'))return {rows:[{queued:true}]};
    assert.fail('Unconfirmed observation reached apply');
  };
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),{applied:false,outcome:'reconcile_required',retryable:true,queued:true});
  assert.equal(reads,6);
});

test('identity failure and test purchases never reach entitlement application',async()=>{
  for(const mutate of [p=>delete p.externalAccountIdentifiers,p=>{p.testPurchase={};}]){
    const purchase=fixture();mutate(purchase);
    let count=0;
    await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client:provider(purchase),
      query:async(sql)=>{count++;return {rows:sql.includes('SELECT ref FROM')?[{ref:binding}]:[]};}}));
    assert.equal(count,2);
  }
});

test('terminal observations are not reported as applied and DB error details are redacted',async()=>{
  const query=async(sql)=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[]};
    return {rows:[{applied:'f',outcome:'terminal'}]};
  };
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,client:provider(),query}),{applied:false,outcome:'terminal'});
  await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client:provider(),
    query:async(sql)=>{if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};if(sql.includes('SELECT apply_version'))return {rows:[]};throw Error('synthetic confidential details');}}),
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

test('known refunded token reaches confirmed deny-only SQL despite an unsupported offer',async()=>{
  const p=fixture();p.subscriptionState='SUBSCRIPTION_STATE_EXPIRED';
  p.lineItems[0].offerDetails.offerId='unsupported';
  let reads=0,applies=0;
  const query=async(sql,params)=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[{version:'7',status:'active',starts_at:p.startTime,expires_at:p.lineItems[0].expiryTime}]};
    assert.match(sql,/pack1_deny_google_play_subscription_state/);
    assert.deepEqual(params.slice(0,6),[authUserId,binding,fingerprint,'expired','PLAY_EXPIRED','7']);
    assert.equal(params[7],true);
    applies++;
    return {rows:[{applied:true,outcome:'applied'}]};
  };
  const client={getSubscription:async()=>{reads++;return {purchase:p,observedAt:new Date().toISOString()};}};
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),{applied:true,outcome:'applied',denialReason:'PLAY_EXPIRED'});
  assert.equal(reads,2);assert.equal(applies,1);
});

test('transient provider failure queues only already verified ownership',async()=>{
  for(const known of [true,false]){
    let queued=0;
    const client={getSubscription:async()=>{throw Object.assign(Error('synthetic provider error'),{code:'PLAY_TRANSPORT',retryable:true});}};
    const query=async(sql,params)=>{
      if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
      if(sql.includes('SELECT apply_version'))return {rows:known?[{version:'4',status:'active'}]:[]};
      assert.match(sql,/pack1_queue_google_play_reconciliation/);
      assert.deepEqual(params.slice(0,3),[authUserId,binding,fingerprint]);
      assert.equal(decryptGooglePlayToken(params[3],fingerprint,keyForId),purchaseToken);
      assert.equal(params[4],'provider_retry');
      queued++;
      return {rows:[{queued:true}]};
    };
    if(known)assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,client,query}),{applied:false,outcome:'reconcile_required',retryable:true,queued:true});
    else await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client,query}),{code:'PLAY_TRANSPORT'});
    assert.equal(queued,known?1:0);
  }
});

test('failed durable enqueue is redacted and cannot be mistaken for a persisted retry',async()=>{
  const client={getSubscription:async()=>{throw Object.assign(Error('synthetic transport'),{code:'PLAY_TRANSPORT',retryable:true});}};
  const query=async sql=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[{version:'4',status:'active'}]};
    throw Error('synthetic confidential DB detail');
  };
  await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client,query}),e=>e.code==='PLAY_DB_RECONCILE_QUEUE'&&!e.message.includes('confidential'));
});

test('unseen linked predecessor is independently verified for the same owner before retrying the replacement',async()=>{
  const priorToken='synthetic-linked-predecessor',priorFp=googlePlayTokenFingerprint(priorToken);
  const replacement=fixture(),prior=fixture();
  replacement.linkedPurchaseToken=priorToken;
  const reads=[],writes=[];let priorApplied=false;
  const client={getSubscription:async token=>{
    reads.push(token===purchaseToken?'replacement':'prior');
    return {purchase:token===purchaseToken?replacement:prior,observedAt:new Date().toISOString()};
  }};
  const query=async(sql,params)=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[]};
    assert.match(sql,/pack1_apply_google_play_subscription_state/);
    assert.equal(params[0],authUserId);
    assert.equal(params[1],binding);
    if(params[2]===priorFp){
      priorApplied=true;writes.push('prior');return {rows:[{applied:true,outcome:'applied'}]};
    }
    assert.equal(params[2],fingerprint);assert.equal(params[4],priorFp);
    writes.push('replacement');
    return {rows:[priorApplied?{applied:true,outcome:'applied'}:{applied:false,outcome:'linked_unresolved'}]};
  };
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),{applied:true,outcome:'applied'});
  assert.deepEqual(writes,['replacement','prior','replacement']);
  assert.deepEqual(reads,['replacement','replacement','prior','prior','replacement','replacement']);
});
test('a foreign linked predecessor is never applied or used as ownership evidence',async()=>{
  const priorToken='synthetic-foreign-predecessor';
  const replacement=fixture(),prior=fixture();
  replacement.linkedPurchaseToken=priorToken;
  prior.externalAccountIdentifiers={obfuscatedExternalAccountId:'pa01'+'b'.repeat(32)};
  let applied=0,queued=0;
  const query=async(sql,params)=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[]};
    if(sql.includes('pack1_queue_google_play_reconciliation')){
      assert.equal(params[2],fingerprint);assert.equal(params[4],'linked_unresolved');queued++;
      return {rows:[{queued:true}]};
    }
    assert.equal(params[2],fingerprint);applied++;
    return {rows:[{applied:false,outcome:'linked_unresolved'}]};
  };
  const client={getSubscription:async token=>({purchase:token===purchaseToken?replacement:prior,observedAt:new Date().toISOString()})};
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),
    {applied:false,outcome:'reconcile_required',retryable:true,queued:true});
  assert.equal(applied,1);assert.equal(queued,1);
});

test('only two authoritative not-found responses for a previously owned token can close it',async()=>{
  for(const code of [404,410]){
    const queryCalls=[];let reads=0;
    const query=async(sql,params)=>{
      if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
      if(sql.includes('SELECT apply_version'))return {rows:[{version:'7',status:'active',expires_at:'2026-01-01T00:00:00.000Z'}]};
      queryCalls.push(sql);
      assert.match(sql,/pack1_deny_google_play_subscription_state/);
      assert.deepEqual(params.slice(0,6),[authUserId,binding,fingerprint,'expired','PLAY_TOKEN_UNQUERYABLE','7']);
      assert.equal(params[7],true);
      return {rows:[{applied:true,outcome:'applied'}]};
    };
    const client={getSubscription:async()=>{reads++;throw Object.assign(Error('redacted'),{code:'PLAY_HTTP',providerStatus:code,retryable:false});}};
    assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),
      {applied:true,outcome:'applied',denialReason:'PLAY_TOKEN_UNQUERYABLE'});
    assert.equal(reads,2);assert.equal(queryCalls.length,1);
    await assert.rejects(observeAndApplyGooglePlaySubscription({...args,client,query:async(sql)=>{
      if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
      if(sql.includes('SELECT apply_version'))return {rows:[]};
      assert.fail('Never deny or queue an unknown token');
    }}),{code:'PLAY_HTTP',providerStatus:code});
  }
});

test('a not-found response for a token with paid time remaining is retried, never revoked',async()=>{
  let queued=0;
  const query=async(sql,params)=>{
    if(sql.includes('SELECT ref FROM'))return {rows:[{ref:binding}]};
    if(sql.includes('SELECT apply_version'))return {rows:[{version:'7',status:'active',expires_at:new Date(Date.now()+86400000).toISOString()}]};
    if(sql.includes('pack1_queue_google_play_reconciliation')){queued++;assert.equal(params[4],'provider_retry');return {rows:[{queued:true}]};}
    assert.fail('Never deny a token with paid time remaining on a not-found read');
  };
  const client={getSubscription:async()=>{throw Object.assign(Error('redacted'),{code:'PLAY_HTTP',providerStatus:410,retryable:false});}};
  assert.deepEqual(await observeAndApplyGooglePlaySubscription({...args,query,client}),
    {applied:false,outcome:'reconcile_required',retryable:true,queued:true});
  assert.equal(queued,1);
});
