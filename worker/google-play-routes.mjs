import {accountCapabilities} from './capabilities.mjs';
import {consumePlayerLimit} from './request-limits.mjs';
import {GOOGLE_PLAY_PROVIDER,GOOGLE_PLAY_ELITE_PRODUCT_ID,GOOGLE_PLAY_ELITE_BASE_PLAN_ID,
  googlePlaySubscriptionAction,validGooglePlayPurchaseToken} from './google-play-subscription-policy.mjs';
import {googlePlayTokenFingerprint,validGooglePlayAccountRef} from './google-play-subscriptions.mjs';
import {issueGooglePlayAccountRef,observeAndApplyGooglePlaySubscription} from './google-play-persistence.mjs';
import {resolveGooglePlayResubscriptionObservation} from './google-play-recovery.mjs';
import {processGooglePlayAcknowledgementBatch} from './google-play-acknowledgement.mjs';
import {processGooglePlayReconcileBatch} from './google-play-reconcile.mjs';
import {discoverGooglePlayVoidedPurchases,queueDueGooglePlaySubscriptions} from './google-play-discovery.mjs';
import {readGooglePlayNotification} from './google-play-rtdn.mjs';
import {PLAY_MAINTENANCE_CAPACITY,maintenanceClient,drainPlayMaintenance} from './google-play-maintenance-capacity.mjs';

const ACTIVE=new Set(['active','grace_period','canceled']);
const TERMINAL=new Set(['expired','pending_canceled']);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bool=value=>value===true||value==='t';
const safe=(code,status,message)=>Object.assign(Error(message),{code,status});
const unavailable=()=>safe('PLAY_UNAVAILABLE',503,'Google Play subscriptions are temporarily unavailable.');
const ack=(query,runtime,fingerprint)=>processGooglePlayAcknowledgementBatch({
  query,client:runtime.client,keyForId:runtime.keyForId,tokenEncryption:runtime.tokenEncryption,
  tokenFingerprint:fingerprint,limit:1,allowHistoricalRecovery:runtime.historicalRecovery===true,
});
const product={product_id:GOOGLE_PLAY_ELITE_PRODUCT_ID,base_plan_id:GOOGLE_PLAY_ELITE_BASE_PLAN_ID};
const empty=()=>({linked:false,active:false,provider:GOOGLE_PLAY_PROVIDER,productId:GOOGLE_PLAY_ELITE_PRODUCT_ID});
function noContent(){return new Response(null,{status:204,headers:{'cache-control':'no-store'}});}

// Only query public-status fields; never return a fingerprint, encrypted
// token, review code, linked purchase token, or provider payload to the app.
export async function googlePlayMobileStatus(query,identity,runtime){
  const auth=identity.auth,owner=identity.owner;
  if(!UUID.test(auth?.user_id||'')||!UUID.test(owner||''))throw unavailable();
  const checked=()=>({account_user_id:auth.user_id,player_id:owner,checked_at:new Date().toISOString()});
  if(!runtime.ready)return {...product,...checked(),configured:false,checkout_allowed:false,account_binding:null,
    subscription:empty(),account_capabilities:await accountCapabilities({auth_user_id:auth.user_id},query)};
  const caps=await accountCapabilities({auth_user_id:auth.user_id},query),binding=await issueGooglePlayAccountRef(query,auth.user_id);
  const result=await query("SELECT status,expires_at,acknowledged,auto_renew_enabled,recovery_binding_pending, "+
    "(status IN ('active','grace_period','canceled') AND expires_at>now() AND review_code IS NULL) AS eligible "+
    "FROM google_play_subscription_entitlements WHERE auth_user_id=$1::uuid AND environment='Production' AND superseded_by IS NULL "+
    "ORDER BY (status IN ('active','grace_period','canceled') AND expires_at>now() AND review_code IS NULL) DESC NULLS LAST, "+
    "(terminal_at IS NULL) DESC,updated_at DESC LIMIT 1",[auth.user_id]);
  const row=result.rows[0];
  const inQueue=bool((await query('SELECT EXISTS(SELECT 1 FROM google_play_reconcile_queue WHERE auth_user_id=$1::uuid) AS pending',
    [auth.user_id])).rows[0]?.pending);
  const hasElite=['custom_corpus','unlimited_cube_practice'].every(c=>caps.includes(c));
  const active=Boolean(row&&ACTIVE.has(row.status)&&bool(row.eligible)&&hasElite);
  // An on-hold, pending, paused or unresolved purchase can resume billing.
  // Do not sell another subscription just because it is not granting access.
  const checkout=runtime.checkout&&!hasElite&&!inQueue&&(!row||TERMINAL.has(row.status));
  return {...product,...checked(),configured:true,checkout_allowed:checkout,account_binding:binding,
    subscription:row?{linked:true,active,provider:GOOGLE_PLAY_PROVIDER,productId:GOOGLE_PLAY_ELITE_PRODUCT_ID,
      status:row.status,expiresAt:row.expires_at||null,acknowledged:bool(row.acknowledged),
      autoRenewEnabled:bool(row.auto_renew_enabled),bindingPending:bool(row.recovery_binding_pending)}:empty(),
    account_capabilities:caps};
}

async function acceptNotification(request,{query,runtime,parseNotification}){
  if(!runtime.ready||!runtime.rtdn)throw unavailable();
  const notification=await parseNotification(request,runtime.notificationIdentity);
  if(notification.ignored){
    const reason=['malformed_envelope','malformed_payload','wrong_package','unsupported_payload','unsupported_kind'].includes(notification.reason)
      ?notification.reason:'ignored';
    console.warn(JSON.stringify({event:'google_play_rtdn_ignored',reason}));
    return noContent();
  }
  const token=notification.purchaseToken,fp=googlePlayTokenFingerprint(token);
  const existing=(await query("SELECT auth_user_id,terminal_at,superseded_by FROM google_play_subscription_entitlements "+
    "WHERE token_fingerprint=$1 AND environment='Production'",[fp])).rows[0];
  if(existing){
    if(existing.terminal_at||existing.superseded_by)return noContent();
    const queued=(await query('SELECT pack1_queue_known_google_play_refresh($1) AS queued',[fp])).rows[0]?.queued;
    if(bool(queued))return noContent();
    // A concurrent deletion or terminal transition can legitimately remove
    // the row. Otherwise signal retry, not success without durable work.
    const still=(await query("SELECT 1 FROM google_play_subscription_entitlements WHERE token_fingerprint=$1 "+
      "AND terminal_at IS NULL AND superseded_by IS NULL",[fp])).rows.length;
    if(still)throw unavailable();
    return noContent();
  }
  if((await query('SELECT 1 FROM google_play_retired_tokens WHERE token_fingerprint=$1',[fp])).rows.length)return noContent();
  // Unknown notification token: only fresh Google ownership evidence may
  // resolve an existing account. Never attach a new reference on RTDN.
  const {purchase,observedAt}=await runtime.client.getSubscription(token);
  if(Object.hasOwn(purchase,'testPurchase'))return noContent();
  const binding=purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  let owner;
  if(validGooglePlayAccountRef(binding)){
    owner=(await query('SELECT auth_user_id FROM google_play_account_refs WHERE ref=$1',[binding])).rows[0]?.auth_user_id;
  }else if(runtime.historicalRecovery===true&&purchase.outOfAppPurchaseContext){
    try{owner=(await resolveGooglePlayResubscriptionObservation({query,purchaseToken:token,purchase,observedAt})).authUserId;}
    catch(error){if(error?.code==='PLAY_RECOVERY_DB')throw unavailable();return noContent();}
  }
  if(!UUID.test(owner||''))return noContent();
  let result;
  try{result=await observeAndApplyGooglePlaySubscription({query,client:runtime.client,authUserId:owner,
    purchaseToken:token,tokenEncryption:runtime.tokenEncryption,allowHistoricalRecovery:runtime.historicalRecovery===true});}
  catch(error){
    // Unsupported new purchases never create grants. Known production rows
    // use the confirmed deny-only reconciliation path above.
    if(['PLAY_PRODUCT','PLAY_TEST_PURCHASE','PLAY_STATE','PLAY_RECOVERY_UNRESOLVED','PLAY_ACCOUNT_MISMATCH'].includes(error?.code))return noContent();
    throw error;
  }
  if(result.applied||result.queued||['terminal','superseded','retired_purchase','account_unavailable'].includes(result.outcome))return noContent();
  throw unavailable();
}

export async function handleGooglePlaySubscriptions(request,{
  query,json,readJson,mobileAccountIdentity,runtime,parseNotification=readGooglePlayNotification,
  limitPlayer=consumePlayerLimit,
}){
  const action=googlePlaySubscriptionAction(new URL(request.url).pathname,request.method);
  if(!action)throw safe('PLAY_ROUTE',404,'Not found.');
  if(action==='notification'){
    try{return await acceptNotification(request,{query,runtime,parseNotification});}
    catch(error){if(error?.status===401)throw error;
      throw unavailable();}
  }
  if(request.headers.has('cookie')||request.headers.has('x-pack1-auth-session')||!request.headers.has('x-pack1-mobile-account'))
    throw safe('PLAY_NATIVE_AUTH',401,'Sign in to your Pack One account.');
  const identity=await mobileAccountIdentity(request);
  if(action==='status'){
    await limitPlayer(query,identity.owner,'google-play-status',{limit:60,seconds:600});
    try{return json(await googlePlayMobileStatus(query,identity,runtime));}catch{throw unavailable();}
  }
  if(!runtime.ready)throw unavailable();
  await limitPlayer(query,identity.owner,'google-play-verify',{limit:12,seconds:600});
  const body=await readJson(request,16384);
  if(Object.keys(body).length!==1||!validGooglePlayPurchaseToken(body.purchaseToken))
    throw safe('PLAY_TOKEN_INVALID',400,'Google Play did not return a verifiable purchase.');
  const token=body.purchaseToken;
  let result;
  try{result=await observeAndApplyGooglePlaySubscription({query,client:runtime.client,authUserId:identity.auth.user_id,
    purchaseToken:token,tokenEncryption:runtime.tokenEncryption,allowHistoricalRecovery:runtime.historicalRecovery===true});}
  catch(error){
    if(['PLAY_ACCOUNT_MISMATCH','PLAY_RECOVERY_UNRESOLVED','PLAY_ACCOUNT_UNAVAILABLE','PLAY_RECOVERY_DIRECT_BINDING'].includes(error?.code))
      throw safe('PLAY_OWNERSHIP',409,'This purchase could not be linked to this Pack One account. Sign in to the original account or contact support.');
    if(['PLAY_TEST_PURCHASE','PLAY_PRODUCT','PLAY_RECOVERY_NOT_ELIGIBLE'].includes(error?.code))
      throw safe('PLAY_UNSUPPORTED',409,'This purchase is not available for Pack One Elite.');
    throw unavailable();
  }
  if(!result.applied&&!result.queued&&!['terminal','superseded'].includes(result.outcome)){
    if(['account_mismatch','account_unavailable','retired_purchase','invalid'].includes(result.outcome))
      throw safe('PLAY_OWNERSHIP',409,'This purchase could not be linked to this Pack One account. Contact support.');
    throw unavailable();
  }
  // ACK only after committed state, via the targeted durable worker. A network
  // failure cannot undo the verified grant, and the periodic worker retries.
  if(result.applied){
    try{await ack(query,runtime,googlePlayTokenFingerprint(token));}
    catch{ /* the unacknowledged entitlement remains durable */ }
  }
  try{
    const status=await googlePlayMobileStatus(query,identity,runtime);
    return json({...status,verified:result.applied,processing:Boolean(result.queued)},result.queued?202:200);
  }catch{throw unavailable();}
}

// This internal handler is deliberately separate from public ingress. The
// scheduler caller must be authenticated by the host platform before entry.
// Independent batches continue if another operation fails; no token/owner
// diagnostics are returned. A small batch bounds function time.
export async function runGooglePlayMaintenance({query,runtime,mode='fast'}){
  if(!runtime.ready||!runtime.maintenance)return {ok:false,configured:false};
  if(!['fast','discovery'].includes(mode))throw unavailable();
  const counts={},failures=[];
  const run=async(name,fn)=>{try{counts[name]=await fn();}catch{failures.push(name);}};
  const started=Date.now(),deadline=started+PLAY_MAINTENANCE_CAPACITY.softBudgetMs;
  const deps={query,client:maintenanceClient(runtime.client,deadline),keyForId:runtime.keyForId,tokenEncryption:runtime.tokenEncryption,limit:1,
    allowHistoricalRecovery:runtime.historicalRecovery===true};
  let budgetReached=false;
  if(mode==='fast'){
    const drained=await drainPlayMaintenance({deadline,
      acknowledge:()=>processGooglePlayAcknowledgementBatch(deps),
      reconcile:()=>processGooglePlayReconcileBatch(deps)});
    Object.assign(counts,drained.counts);failures.push(...drained.failures);budgetReached=drained.budgetReached;
  }else{
    await run('due',()=>queueDueGooglePlaySubscriptions({query,limit:100}));
    await run('voided',()=>discoverGooglePlayVoidedPurchases({query,client:deps.client,maxPages:4}));
    await run('retention',async()=>Number((await query('SELECT pack1_sweep_google_play_retired(200) AS swept')).rows[0]?.swept||0));
  }
  // Counts only. The operator must alert on sustained backlog/failed retries.
  const attention=(await query("SELECT "+
    "(SELECT count(*) FROM google_play_subscription_entitlements WHERE environment='Production' AND NOT acknowledged "+
    "AND terminal_at IS NULL AND superseded_by IS NULL AND status IN ('active','grace_period','canceled') AND expires_at>now() "+
    "AND (ack_attempts>=5 OR created_at<now()-interval '15 minutes'))::int AS acknowledgement, "+
    "(SELECT count(*) FROM google_play_reconcile_queue WHERE attempts>=5 OR created_at<now()-interval '1 hour')::int AS reconciliation, "+
    "(SELECT count(*) FROM google_play_subscription_entitlements WHERE review_code IS NOT NULL AND status<>'expired')::int AS review, "+
    "(SELECT count(*) FROM google_play_reconcile_queue WHERE dead_lettered_at IS NOT NULL)::int AS dead_reconciliation, "+
    "(SELECT count(*) FROM google_play_subscription_entitlements WHERE ack_review_at IS NOT NULL AND NOT acknowledged AND terminal_at IS NULL)::int AS dead_acknowledgement, "+
    "(SELECT count(*) FROM google_play_subscription_entitlements WHERE review_code='PLAY_TOKEN_UNQUERYABLE' AND expires_at>now())::int AS unqueryable_before_expiry")).rows[0];
  const alert=Object.fromEntries(Object.entries(attention||{}).map(([k,v])=>[k,Number(v)]));
  return {configured:true,ok:failures.length===0&&!counts.voided?.gap&&!counts.voided?.malformed&&!Object.values(alert).some(v=>v>0),
    counts,failures,attention:alert,budgetReached,elapsedMs:Math.max(0,Date.now()-started)};
}
