import fs from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {googlePlayTokenFingerprint} from '../worker/google-play-subscriptions.mjs';
import {queueDueGooglePlaySubscriptions} from '../worker/google-play-discovery.mjs';
import {encryptGooglePlayToken,observeAndApplyGooglePlaySubscription,issueGooglePlayAccountRef} from '../worker/google-play-persistence.mjs';
import {GOOGLE_PLAY_ELITE_PRODUCT_ID,GOOGLE_PLAY_ELITE_BASE_PLAN_ID} from '../worker/google-play-subscription-policy.mjs';

if(!process.argv.includes('--dev-fixtures'))throw Error('Requires an isolated fixture database.');
process.env.DATABASE_URL=fs.readFileSync(process.argv[2],'utf8').trim();
const {query}=await import('../worker/growth-function.js');
const account=randomUUID(),other=randomUUID(),player=randomUUID(),otherPlayer=randomUUID();
const refs=new Map();
const tokenEncryption={keyId:'fixture',key:Buffer.alloc(32,11)};
const started=new Date(Date.now()-7200000).toISOString();
const future=new Date(Date.now()+3600000).toISOString();
const past=new Date(Date.now()-3600000).toISOString();
const first=randomUUID(),second=randomUUID(),unknown=randomUUID(),race=randomUUID();
const fingerprint=googlePlayTokenFingerprint;
const bind=auth=>refs.get(auth);
const revision=async token=> (await query('SELECT apply_version::text AS revision FROM google_play_subscription_entitlements WHERE token_fingerprint=$1',[fingerprint(token)])).rows[0]?.revision??'0';

async function apply(auth,token,{state='active',expiry=future,linked=null,rev,environment='Production',ack=true,start=started,binding=bind(auth),confirmed=true}={}) {
  const id=rev??await revision(token);
  const result=await query(`SELECT * FROM pack1_apply_google_play_subscription_state(
    $1::uuid,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,$10::boolean,$11::boolean,$12::bigint,$13::timestamptz,$14::boolean)`,
    [auth,binding,fingerprint(token),encryptGooglePlayToken(token,tokenEncryption),linked?fingerprint(linked):null,
      environment,state,start,expiry,state!=='canceled',ack,id,new Date().toISOString(),confirmed]);
  return result.rows[0].outcome;
}
async function active(auth,provider,token) {
  return Number((await query(`SELECT count(*)::int n FROM entitlement_grants
    WHERE auth_user_id=$1::uuid AND provider=$2 AND revoked_at IS NULL
    AND (expires_at IS NULL OR expires_at>now())
    AND ($3::text IS NULL OR provider_reference=$3)`,[auth,provider,token?fingerprint(token):null])).rows[0].n);
}
try {
  await query('INSERT INTO neon_auth."user"(id,name,email,"emailVerified") VALUES($1::uuid,$2,$3,true),($4::uuid,$5,$6,true)',
    [account,'QA Play billing',`qa-play-${account}@example.invalid`,other,'QA Play billing other',`qa-play-${other}@example.invalid`]);
  await query('INSERT INTO players(id,display_name) VALUES($1::uuid,$2),($3::uuid,$4)',[player,'QA Play billing',otherPlayer,'QA Play billing other']);
  await query('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid),($3::uuid,$4::uuid)',[account,player,other,otherPlayer]);
  refs.set(account,await issueGooglePlayAccountRef(query,account));
  refs.set(other,await issueGooglePlayAccountRef(query,other));
  assert.notEqual(bind(account),bind(other));
  assert.equal(await issueGooglePlayAccountRef(query,account),bind(account));
  assert.equal(await apply(other,randomUUID(),{binding:bind(account)}),'account_mismatch');
  for(const ms of [2000,240000]){
    const skewToken=randomUUID();
    assert.equal(await apply(account,skewToken,{start:new Date(Date.now()+ms).toISOString()}),'applied');
    assert.equal(await apply(account,skewToken,{state:'expired',expiry:past}),'applied');
  }
  assert.equal(await apply(account,randomUUID(),{start:new Date(Date.now()+600000).toISOString()}),'clock_skew');
  await query(`INSERT INTO entitlement_grants(auth_user_id,capability,provider,provider_reference,expires_at)
    VALUES($1::uuid,'custom_corpus','manual','QA',now()+interval '1 day'),
    ($1::uuid,'unlimited_cube_practice','patreon','QA',now()+interval '1 day'),
    ($1::uuid,'custom_corpus','apple-app-store','QA',now()+interval '1 day')`,[account]);

  assert.equal(await apply(account,first,{environment:'Sandbox'}),'test_not_enabled');
  assert.equal(await active(account,'google-play'),0);
  assert.equal(await apply(account,first,{state:'pending',start:null,expiry:null,ack:false}),'applied');
  assert.equal(await active(account,'google-play'),0);

  const observed=await observeAndApplyGooglePlaySubscription({
    query,authUserId:account,purchaseToken:first,tokenEncryption,
    client:{getSubscription:async()=>({observedAt:new Date().toISOString(),purchase:{
      kind:'androidpublisher#subscriptionPurchaseV2',startTime:started,
      subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',
      externalAccountIdentifiers:{obfuscatedExternalAccountId:bind(account)},
      lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
        expiryTime:future,autoRenewingPlan:{autoRenewEnabled:true}}],
    }})},
  });
  assert.deepEqual(observed,{applied:true,outcome:'applied'});
  assert.equal(await active(account,'google-play',first),2);

  const old=await revision(first);
  assert.equal(await apply(account,first,{state:'on_hold'}),'applied');
  assert.equal(await active(account,'google-play'),0);
  assert.equal(await apply(account,first,{rev:old}),'conflict');
  assert.equal(await apply(account,first,{state:'active',confirmed:false}),'confirmation_required');
  assert.equal(await active(account,'google-play'),0);
  assert.equal(await apply(account,first,{state:'grace_period'}),'applied');
  assert.equal(await active(account,'google-play'),2);
  assert.equal(await apply(account,first,{state:'canceled'}),'applied');
  assert.equal(await active(account,'google-play'),2);
  assert.equal(await apply(other,first),'account_mismatch');
  assert.equal(await active(other,'google-play'),0);
  assert.equal(await apply(account,second,{linked:unknown}),'linked_unresolved');
  assert.equal(await apply(other,second,{linked:first}),'account_mismatch');
  assert.equal(await apply(account,second,{linked:first,state:'pending',start:null,expiry:null,ack:false}),'applied');
  assert.equal(await active(account,'google-play',first),2);
  assert.equal(await active(account,'google-play',second),0);
  assert.equal(await apply(account,second,{linked:first,state:'pending_canceled',start:null,expiry:null,ack:false}),'applied');
  assert.equal(await apply(account,second,{linked:first,state:'active'}),'terminal');
  assert.ok((await query('SELECT terminal_at FROM google_play_subscription_entitlements WHERE token_fingerprint=$1',[fingerprint(second)])).rows[0].terminal_at);
  assert.equal(await active(account,'google-play',first),2);

  // Use a separate token for the completed replacement; a pending canceled token
  // must not revoke the still-paid predecessor.
  const replacement=randomUUID();
  assert.equal(await apply(account,replacement,{linked:first}),'applied');
  assert.equal(await active(account,'google-play',first),0);
  assert.equal(await active(account,'google-play',replacement),2);
  assert.equal(await apply(account,first),'superseded');
  assert.equal(await apply(account,replacement,{linked:first,state:'expired',expiry:past}),'applied');
  assert.equal(await apply(account,replacement,{linked:first,state:'active'}),'terminal');
  assert.equal(await active(account,'google-play'),0);
  for(const provider of ['apple-app-store','manual','patreon'])assert.equal(await active(account,provider),1);

  // Reproduce the reviewed failure with an authentic expired response whose
  // offer metadata is outside the strict grant allowlist. Only this token loses
  // access. Unknown states are reversible and never terminal.
  const refundToken=randomUUID();
  assert.equal(await apply(account,refundToken),'applied');
  const refundPurchase={
    kind:'androidpublisher#subscriptionPurchaseV2',startTime:started,
    subscriptionState:'SUBSCRIPTION_STATE_EXPIRED',
    externalAccountIdentifiers:{obfuscatedExternalAccountId:bind(account)},
    lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID,offerId:'unsupported'},
      expiryTime:past,autoRenewingPlan:{autoRenewEnabled:false}}],
  };
  const verifyPurchase=async(token,purchase)=>observeAndApplyGooglePlaySubscription({
    query,authUserId:account,purchaseToken:token,tokenEncryption,
    client:{getSubscription:async()=>({purchase,observedAt:new Date().toISOString()})},
  });
  assert.deepEqual(await verifyPurchase(refundToken,refundPurchase),{applied:true,outcome:'applied',denialReason:'PLAY_EXPIRED'});
  assert.equal(await active(account,'google-play',refundToken),0);
  assert.equal(await apply(account,refundToken),'terminal');
  const unsupportedToken=randomUUID();
  assert.equal(await apply(account,unsupportedToken),'applied');
  const unsupported={...refundPurchase,subscriptionState:'SUBSCRIPTION_STATE_FUTURE_STATE'};
  assert.deepEqual(await verifyPurchase(unsupportedToken,unsupported),{applied:true,outcome:'applied',denialReason:'PLAY_STATE'});
  assert.equal(await active(account,'google-play',unsupportedToken),0);
  assert.equal(await apply(account,unsupportedToken),'applied');
  assert.equal(await active(account,'google-play',unsupportedToken),2);
  assert.equal(await apply(account,unsupportedToken,{state:'expired',expiry:past}),'applied');
  for(const provider of ['apple-app-store','manual','patreon'])assert.equal(await active(account,provider),1);

  const queuedToken=randomUUID();
  const qPurchase={kind:'androidpublisher#subscriptionPurchaseV2',startTime:started,
    subscriptionState:'SUBSCRIPTION_STATE_ACTIVE',acknowledgementState:'ACKNOWLEDGEMENT_STATE_PENDING',
    externalAccountIdentifiers:{obfuscatedExternalAccountId:bind(account)},
    lineItems:[{productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,offerDetails:{basePlanId:GOOGLE_PLAY_ELITE_BASE_PLAN_ID},
      expiryTime:future,autoRenewingPlan:{autoRenewEnabled:true}}]};
  let qReads=0;
  const qResult=await observeAndApplyGooglePlaySubscription({
    query,authUserId:account,purchaseToken:queuedToken,tokenEncryption,
    client:{getSubscription:async()=>({observedAt:new Date().toISOString(),
      purchase:{...qPurchase,subscriptionState:qReads++%2?'SUBSCRIPTION_STATE_ON_HOLD':'SUBSCRIPTION_STATE_ACTIVE'}})},
  });
  assert.deepEqual(qResult,{applied:false,outcome:'reconcile_required',retryable:true,queued:true});
  assert.equal(await active(account,'google-play',queuedToken),0);
  const queue=async(auth,token)=> (await query('SELECT pack1_queue_google_play_reconciliation($1::uuid,$2,$3,$4,$5) AS queued',
    [auth,bind(auth),fingerprint(token),encryptGooglePlayToken(token,tokenEncryption),'provider_retry'])).rows[0].queued;
  const queueVersion=async token=> (await query('SELECT enqueue_version::text AS version FROM google_play_reconcile_queue WHERE token_fingerprint=$1',[fingerprint(token)])).rows[0]?.version;
  assert.equal(await queueVersion(queuedToken),'1');
  assert.ok([true,'t'].includes(await queue(account,queuedToken)));
  assert.equal(await queueVersion(queuedToken),'2');
  assert.ok([false,'f'].includes(await queue(other,queuedToken)));
  assert.equal(await queueVersion(queuedToken),'2');
  assert.equal(await apply(other,queuedToken),'account_mismatch');
  assert.ok([false,'f'].includes(await queue(account,refundToken)));

  // The durable processor's lease/version fence must work across independent
  // Neon sessions, including external enqueue while a worker owns a lease.
  const leaseA=randomUUID(),leaseB=randomUUID();
  const claim=async lease=>(await query('SELECT * FROM pack1_claim_google_play_reconciliation($1::uuid)',[lease])).rows;
  const finish=async(token,lease,version,result)=>(await query('SELECT pack1_finish_google_play_reconciliation($1,$2::uuid,$3::bigint,$4) AS outcome',
    [fingerprint(token),lease,version,result])).rows[0].outcome;
  const claims=await Promise.all([claim(leaseA),claim(leaseB)]);
  assert.equal(claims[0].length+claims[1].length,1);
  const claimed=claims[0][0]??claims[1][0],winningLease=claims[0].length?leaseA:leaseB;
  const losingLease=claims[0].length?leaseB:leaseA;
  assert.equal(claimed.token_fingerprint,fingerprint(queuedToken));
  assert.equal(claimed.enqueue_version,'2');
  assert.equal(await finish(queuedToken,losingLease,'2','complete'),'lease_lost');
  assert.ok([true,'t'].includes(await queue(account,queuedToken)));
  assert.equal(await finish(queuedToken,winningLease,'2','complete'),'newer_request');
  assert.equal(await queueVersion(queuedToken),'3');
  const leaseC=randomUUID();
  assert.equal((await claim(leaseC))[0].enqueue_version,'3');
  assert.equal(await finish(queuedToken,leaseC,'3','provider_failure'),'rescheduled');
  assert.equal((await claim(randomUUID())).length,0);
  await query("UPDATE google_play_reconcile_queue SET next_attempt_at=now()-interval '1 second' WHERE token_fingerprint=$1",[fingerprint(queuedToken)]);
  const leaseD=randomUUID();
  assert.equal((await claim(leaseD))[0].enqueue_version,'3');
  await query("UPDATE google_play_reconcile_queue SET lease_until=now()-interval '1 second' WHERE token_fingerprint=$1",[fingerprint(queuedToken)]);
  const leaseE=randomUUID();
  assert.equal((await claim(leaseE))[0].enqueue_version,'3');
  assert.equal(await finish(queuedToken,leaseD,'3','complete'),'lease_lost');
  assert.equal(await finish(queuedToken,leaseE,'3','complete'),'completed');
  assert.equal(await queueVersion(queuedToken),undefined);

  // Acknowledgement is leased separately from reconciliation and is only
  // available for an eligible, durably granted token. The exact-version
  // preflight and monotonic finish do not create or revive grants.
  const deadToken=randomUUID();
  assert.equal(await apply(account,deadToken),'applied');
  assert.ok([true,'t'].includes(await queue(account,deadToken)));
  await query('UPDATE google_play_reconcile_queue SET attempts=19 WHERE token_fingerprint=$1',[fingerprint(deadToken)]);
  const deadLease=randomUUID(),deadClaim=(await claim(deadLease))[0];
  assert.equal(deadClaim.token_fingerprint,fingerprint(deadToken));
  assert.equal(await finish(deadToken,deadLease,deadClaim.enqueue_version,'internal_failure'),'dead_lettered');
  assert.equal((await claim(randomUUID())).length,0);
  assert.equal(await active(account,'google-play',deadToken),2); // retry exhaustion alone does not revoke
  // A new verified signal (RTDN, voided order, due refresh) reopens dead work
  // as a fresh episode; it must never be accepted and then left unprocessed.
  assert.ok([true,'t'].includes(await queue(account,deadToken)));
  const reopened=(await claim(randomUUID()))[0];
  assert.equal(reopened?.token_fingerprint,fingerprint(deadToken));
  assert.equal(Number((await query('SELECT attempts::int n FROM google_play_reconcile_queue WHERE token_fingerprint=$1',[fingerprint(deadToken)])).rows[0].n),1);
  await query("UPDATE google_play_reconcile_queue SET lease_id=NULL,lease_until=NULL,dead_lettered_at=now()-interval '7 hours' WHERE token_fingerprint=$1",[fingerprint(deadToken)]);
  await query("UPDATE google_play_subscription_entitlements SET updated_at=now()-interval '7 hours' WHERE token_fingerprint=$1",[fingerprint(deadToken)]);
  assert.ok((await queueDueGooglePlaySubscriptions({query,limit:500})).queued>=1); // stale dead work is retried periodically
  assert.equal((await query('SELECT dead_lettered_at FROM google_play_reconcile_queue WHERE token_fingerprint=$1',[fingerprint(deadToken)])).rows[0].dead_lettered_at,null);
  assert.equal(await apply(account,deadToken),'applied');
  // Reopened work is live, so it is drained by one normal reconciliation pass.
  const drainLease=randomUUID(),drainClaim=(await claim(drainLease)).find(r=>r.token_fingerprint===fingerprint(deadToken));
  assert.ok(drainClaim);
  assert.equal(await finish(deadToken,drainLease,drainClaim.enqueue_version,'complete'),'completed');
  assert.equal(await queueVersion(deadToken),undefined);
  const unqueryable={getSubscription:async()=>{throw Object.assign(Error('redacted'),{code:'PLAY_HTTP',providerStatus:410,retryable:false});}};
  // Google no longer serving a token that still has paid time is an anomaly:
  // retry and alert, never permanently revoke a paying subscriber.
  const early=await observeAndApplyGooglePlaySubscription({query,authUserId:account,purchaseToken:deadToken,tokenEncryption,client:unqueryable});
  assert.equal(early.outcome,'reconcile_required');
  assert.equal(await active(account,'google-play',deadToken),2);
  await query('DELETE FROM google_play_reconcile_queue WHERE token_fingerprint=$1',[fingerprint(deadToken)]);
  await query("UPDATE google_play_subscription_entitlements SET expires_at=now()-interval '1 hour' WHERE token_fingerprint=$1",[fingerprint(deadToken)]);
  await query("UPDATE entitlement_grants SET expires_at=now()+interval '1 hour' WHERE provider='google-play' AND provider_reference=$1",[fingerprint(deadToken)]);
  const missing=await observeAndApplyGooglePlaySubscription({query,authUserId:account,purchaseToken:deadToken,tokenEncryption,client:unqueryable});
  assert.equal(missing.denialReason,'PLAY_TOKEN_UNQUERYABLE');
  assert.equal(await active(account,'google-play',deadToken),0);
  assert.equal(await apply(account,deadToken),'terminal');
  const ackToken=randomUUID();
  assert.equal(await apply(account,ackToken,{state:'pending',start:null,expiry:null,ack:false}),'applied');
  const ackClaim=async(lease,token)=>(await query('SELECT * FROM pack1_claim_google_play_ack($1::uuid,$2)',[lease,fingerprint(token)])).rows;
  const ackCheck=async(lease,token,version)=>(await query('SELECT pack1_check_google_play_ack($1::uuid,$2,$3,$4::uuid,$5::bigint) AS outcome',
    [account,bind(account),fingerprint(token),lease,version])).rows[0].outcome;
  const ackFinish=async(lease,token,result)=>(await query('SELECT pack1_finish_google_play_ack($1::uuid,$2,$3,$4::uuid,$5) AS outcome',
    [account,bind(account),fingerprint(token),lease,result])).rows[0].outcome;
  assert.equal((await ackClaim(randomUUID(),ackToken)).length,0);
  assert.equal(await apply(account,ackToken,{ack:false}),'applied');
  const aLease=randomUUID(),bLease=randomUUID();
  const ackClaims=await Promise.all([ackClaim(aLease,ackToken),ackClaim(bLease,ackToken)]);
  assert.equal(ackClaims[0].length+ackClaims[1].length,1);
  const winner=ackClaims[0].length?aLease:bLease,loser=ackClaims[0].length?bLease:aLease;
  const ackVersion=await revision(ackToken);
  assert.equal(await ackCheck(winner,ackToken,ackVersion),'ready');
  assert.equal(await ackCheck(loser,ackToken,ackVersion),'lease_lost');
  assert.equal(await ackCheck(winner,ackToken,'1'),'conflict');
  assert.equal(await ackFinish(loser,ackToken,'acknowledged'),'lease_lost');
  assert.equal(await ackFinish(winner,ackToken,'provider_failure'),'rescheduled');
  assert.equal((await ackClaim(randomUUID(),ackToken)).length,0);
  await query("UPDATE google_play_subscription_entitlements SET ack_next_attempt_at=now()-interval '1 second' WHERE token_fingerprint=$1",[fingerprint(ackToken)]);
  const retryLease=randomUUID();
  assert.equal((await ackClaim(retryLease,ackToken)).length,1);
  assert.equal(await ackCheck(retryLease,ackToken,ackVersion),'ready');
  assert.equal(await ackFinish(retryLease,ackToken,'acknowledged'),'completed');
  assert.equal((await ackClaim(randomUUID(),ackToken)).length,0);
  assert.equal(await active(account,'google-play',ackToken),2);
  assert.equal(await apply(account,ackToken,{state:'expired',expiry:past}),'applied');

  const sameAccountToken=randomUUID();
  const same=await Promise.all([apply(account,sameAccountToken,{rev:'0'}),apply(account,sameAccountToken,{rev:'0'})]);
  assert.deepEqual(same.sort(),['applied','conflict']);
  assert.equal(await active(account,'google-play',sameAccountToken),2);
  assert.equal(await apply(account,sameAccountToken,{state:'expired',expiry:past}),'applied');
  const outcomes=await Promise.all([apply(account,race,{rev:'0'}),apply(other,race,{rev:'0'})]);
  assert.deepEqual(outcomes.sort(),['account_mismatch','applied']);
  assert.equal(await active(account,'google-play',race)+await active(other,'google-play',race),2);

  // Historical out-of-app evidence must resolve to one surviving owner. A
  // prior token is only looked up locally; a current/foreign/unknown token
  // cannot substitute for a verified expired predecessor.
  const resolveRecovery=async(ref,token)=>(await query('SELECT * FROM pack1_resolve_google_play_resubscription($1,$2)',
    [ref,token?fingerprint(token):null])).rows;
  for(const [ref,token] of [[bind(account),refundToken],[bind(account),null],[null,refundToken]]){
    const resolved=await resolveRecovery(ref,token);
    assert.equal(resolved.length,1);assert.equal(resolved[0].auth_user_id,account);
    assert.equal(resolved[0].account_binding,bind(account));
  }
  assert.equal((await resolveRecovery(bind(other),refundToken)).length,0);
  assert.equal((await resolveRecovery(bind(account),randomUUID())).length,0);
  assert.equal((await resolveRecovery(null,randomUUID())).length,0);
  assert.equal((await resolveRecovery(null,null)).length,0);
  // Actual recovery application must atomically recheck historical evidence.
  // A retry is allowed before ACK, but historical-only snapshots may never
  // overwrite an already-confirmed direct binding.
  const recoveredToken=randomUUID();
  const recoveryApply=async(auth,token,prior,ref=bind(auth))=>(await query(
    'SELECT * FROM pack1_apply_google_play_resubscription($1::uuid,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9::boolean,$10::bigint,$11::timestamptz,$12,$13)',
    [auth,bind(auth),fingerprint(token),encryptGooglePlayToken(token,tokenEncryption),null,'active',started,future,true,
      await revision(token),new Date().toISOString(),ref,prior?fingerprint(prior):null])).rows[0].outcome;
  assert.equal(await recoveryApply(other,recoveredToken,refundToken),'account_mismatch');
  assert.equal(await recoveryApply(account,recoveredToken,refundToken),'applied');
  assert.equal(await active(account,'google-play',recoveredToken),2);
  const recoveryLease=randomUUID();
  assert.equal((await ackClaim(recoveryLease,recoveredToken)).length,1);
  assert.equal(await ackCheck(recoveryLease,recoveredToken,await revision(recoveredToken)),'ready_resubscription');
  assert.equal(await ackFinish(recoveryLease,recoveredToken,'acknowledged'),'rescheduled');
  await query("UPDATE google_play_subscription_entitlements SET ack_attempts=19,ack_next_attempt_at=now()-interval '1 second' WHERE token_fingerprint=$1",[fingerprint(recoveredToken)]);
  const failedRecoveryLease=randomUUID();
  assert.equal((await ackClaim(failedRecoveryLease,recoveredToken)).length,1);
  assert.equal(await ackFinish(failedRecoveryLease,recoveredToken,'internal_failure'),'dead_lettered');
  // Ordinary acknowledgements keep retrying through a long outage, and only
  // stop near Google's three-day window measured from the grant time.
  const slowAck=randomUUID();
  assert.equal(await apply(account,slowAck,{ack:false}),'applied');
  await query("UPDATE google_play_subscription_entitlements SET ack_attempts=500,ack_next_attempt_at=now()-interval '1 second' WHERE token_fingerprint=$1",[fingerprint(slowAck)]);
  const slowLease=randomUUID();
  assert.equal((await ackClaim(slowLease,slowAck)).length,1);
  assert.equal(await ackFinish(slowLease,slowAck,'provider_failure'),'rescheduled');
  assert.ok(Number((await query("SELECT extract(epoch from ack_next_attempt_at-now())::int s FROM google_play_subscription_entitlements WHERE token_fingerprint=$1",[fingerprint(slowAck)])).rows[0].s)<=900);
  await query("UPDATE google_play_subscription_entitlements SET starts_at=now()-interval '61 hours',ack_next_attempt_at=now()-interval '1 second' WHERE token_fingerprint=$1",[fingerprint(slowAck)]);
  const lateLease=randomUUID();
  assert.equal((await ackClaim(lateLease,slowAck)).length,1);
  assert.equal(await ackFinish(lateLease,slowAck,'provider_failure'),'dead_lettered');
  assert.equal((await ackClaim(randomUUID(),recoveredToken)).length,0);
  assert.equal(await recoveryApply(account,recoveredToken,refundToken),'applied');
  assert.equal(await apply(account,recoveredToken,{ack:true}),'applied');
  assert.equal(await recoveryApply(account,recoveredToken,refundToken),'conflict');
  assert.equal((await ackClaim(randomUUID(),recoveredToken)).length,0);
  assert.equal(await apply(account,recoveredToken,{state:'expired',expiry:past}),'applied');

  // Multiple refunded renewal orders share a token; each distinct order
  // queues a fresh lookup, never blindly revokes a current paid period.
  const voidToken=randomUUID(),voidOrderA=fingerprint(randomUUID()),voidOrderB=fingerprint(randomUUID());
  assert.equal(await apply(account,voidToken),'applied');
  const recordVoid=async(order,token)=>(await query('SELECT pack1_record_google_play_voided_order($1,$2) AS outcome',
    [order,fingerprint(token)])).rows[0].outcome;
  assert.equal(await recordVoid(voidOrderA,voidToken),'queued');
  assert.equal(await recordVoid(voidOrderA,voidToken),'duplicate');
  assert.equal(await recordVoid(voidOrderB,voidToken),'queued');
  assert.equal(await active(account,'google-play',voidToken),2);
  assert.equal(await recordVoid(fingerprint(randomUUID()),randomUUID()),'ignored');
  assert.ok([true,'t'].includes((await query('SELECT pack1_queue_known_google_play_refresh($1) AS queued',[fingerprint(voidToken)])).rows[0].queued));
  const scanLease=randomUUID();
  const scanClaims=await query('SELECT * FROM pack1_claim_google_play_voided_scan($1::uuid)',[scanLease]);
  assert.equal(scanClaims.rows.length,1);
  assert.equal((await query('SELECT * FROM pack1_claim_google_play_voided_scan($1::uuid)',[randomUUID()])).rows.length,0);
  assert.ok([true,'t'].includes((await query('SELECT pack1_finish_google_play_voided_scan($1::uuid,NULL::bigint) AS finished',[scanLease])).rows[0].finished));

  const liveBeforeDeletion=randomUUID();
  assert.equal(await apply(account,liveBeforeDeletion,{ack:false}),'applied');
  const deletionLease=randomUUID();
  assert.equal((await ackClaim(deletionLease,liveBeforeDeletion)).length,1);
  assert.equal(await ackCheck(deletionLease,liveBeforeDeletion,await revision(liveBeforeDeletion)),'ready');
  const retire=async auth=>(await query('SELECT pack1_retire_google_play_account($1::uuid) AS retired',[auth])).rows[0].retired;
  assert.ok([false,'f'].includes(await retire(account)));
  await query('SELECT * FROM pack1_begin_account_deletion($1::uuid,$2::uuid)',[account,player]);
  assert.equal(await ackCheck(deletionLease,liveBeforeDeletion,await revision(liveBeforeDeletion)),'not_eligible');
  assert.equal(await apply(account,randomUUID()),'account_unavailable');
  await assert.rejects(issueGooglePlayAccountRef(query,account),{code:'PLAY_ACCOUNT_UNAVAILABLE'});
  assert.ok([false,'f'].includes(await queue(account,randomUUID())));
  assert.ok([true,'t'].includes(await retire(account)));
  assert.ok([true,'t'].includes(await retire(account)));
  assert.equal((await resolveRecovery(bind(account),refundToken)).length,0);
  assert.equal((await resolveRecovery(null,refundToken)).length,0);
  assert.equal(await active(account,'google-play'),0);
  assert.equal((await query('SELECT 1 FROM google_play_voided_orders WHERE token_fingerprint=$1',[fingerprint(voidToken)])).rows.length,0);
  assert.equal(await ackFinish(deletionLease,liveBeforeDeletion,'acknowledged'),'lease_lost');
  const retained=await query('SELECT purge_after>now() AS retained FROM google_play_retired_tokens WHERE token_fingerprint=$1',[fingerprint(liveBeforeDeletion)]);
  assert.ok([true,'t'].includes(retained.rows[0]?.retained));
  assert.equal(await apply(other,liveBeforeDeletion),'retired_purchase');
  assert.ok([false,'f'].includes(await queue(other,liveBeforeDeletion)));
  const expiredRef='pa01'+'f'.repeat(32),expiredFingerprint='f'.repeat(64);
  await query("INSERT INTO google_play_retired_refs(account_ref,retired_at,purge_after) VALUES($1,now()-interval '62 days',now()-interval '1 day')",[expiredRef]);
  await query("INSERT INTO google_play_retired_tokens(token_fingerprint,retired_at,purge_after) VALUES($1,now()-interval '62 days',now()-interval '1 day')",[expiredFingerprint]);
  await query('SELECT pack1_sweep_google_play_retired(200)');
  assert.equal((await query('SELECT 1 FROM google_play_retired_refs WHERE account_ref=$1',[expiredRef])).rows.length,0);
  assert.equal((await query('SELECT 1 FROM google_play_retired_tokens WHERE token_fingerprint=$1',[expiredFingerprint])).rows.length,0);
  assert.equal((await query('SELECT 1 FROM google_play_retired_tokens WHERE token_fingerprint=$1',[fingerprint(liveBeforeDeletion)])).rows.length,1);
  console.log('Google Play SQL lifecycle passed: verified grants, ownership, stale reads, replacements, provider isolation, concurrent claims and deletion guard.');
} finally {
  // The subscription fixture runs only on an isolated disposable database.
  await query('DELETE FROM google_play_retired_refs WHERE account_ref=$1',[bind(account)]);
  await query('DELETE FROM entitlement_grants WHERE auth_user_id IN ($1::uuid,$2::uuid)',[account,other]);
  await query('DELETE FROM google_play_reconcile_queue WHERE auth_user_id IN ($1::uuid,$2::uuid)',[account,other]);
  await query('DELETE FROM google_play_subscription_entitlements WHERE auth_user_id IN ($1::uuid,$2::uuid)',[account,other]);
  await query('DELETE FROM google_play_account_refs WHERE auth_user_id IN ($1::uuid,$2::uuid)',[account,other]);
  await query('DELETE FROM account_deletion_operations WHERE auth_user_id IN ($1::uuid,$2::uuid)',[account,other]);
  await query('DELETE FROM account_links WHERE auth_user_id IN ($1::uuid,$2::uuid)',[account,other]);
  await query('DELETE FROM players WHERE id IN ($1::uuid,$2::uuid)',[player,otherPlayer]);
  await query('DELETE FROM neon_auth."user" WHERE id IN ($1::uuid,$2::uuid)',[account,other]);
}
