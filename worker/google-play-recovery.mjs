import {googlePlayTokenFingerprint,normalizeGooglePlaySubscription,validGooglePlayAccountRef} from './google-play-subscriptions.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function failure(code){return Object.assign(Error('Google Play purchase recovery requires verified ownership.'),{code});}
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);

// Internal evidence resolver only. Never consume client-provided purchase
// JSON or trust an RTDN body. This performs no grant, token attachment,
// acknowledgement or account transfer; the atomic apply revalidates this
// evidence, then the acknowledgement worker confirms Google's direct binding.
export async function resolveGooglePlayResubscription({
  query,client,purchaseToken,expectedAuthUserId=null,
}={}){
  if(typeof query!=='function'||typeof client?.getSubscription!=='function'
    ||(expectedAuthUserId!==null&&(typeof expectedAuthUserId!=='string'||!UUID.test(expectedAuthUserId))))
    throw failure('PLAY_RECOVERY_CONFIG');
  const {purchase,observedAt}=await client.getSubscription(purchaseToken);
  return resolveGooglePlayResubscriptionObservation({query,purchaseToken,purchase,observedAt,expectedAuthUserId});
}

// Only a server-fetched snapshot may enter this internal helper.
export async function resolveGooglePlayResubscriptionObservation({query,purchaseToken,purchase,observedAt,expectedAuthUserId=null}){
  const fingerprint=googlePlayTokenFingerprint(purchaseToken);
  if(!record(purchase)||purchase.kind!=='androidpublisher#subscriptionPurchaseV2')throw failure('PLAY_RESPONSE');
  if(Object.hasOwn(purchase,'testPurchase'))throw failure('PLAY_TEST_PURCHASE');
  // A present direct identifier (even malformed) is not a missing identifier.
  // Never fall back to a historical owner to override current Google evidence.
  if(purchase.externalAccountIdentifiers!==undefined
    &&(!record(purchase.externalAccountIdentifiers)
      ||Object.keys(purchase.externalAccountIdentifiers).length>0))
    throw failure('PLAY_RECOVERY_DIRECT_BINDING');
  if(purchase.acknowledgementState!=='ACKNOWLEDGEMENT_STATE_PENDING')
    throw failure('PLAY_RECOVERY_ACK_STATE');
  const context=purchase.outOfAppPurchaseContext;
  if(!record(context))throw failure('PLAY_RECOVERY_UNRESOLVED');
  let expiredRef=null,expiredFingerprint=null;
  if(Object.hasOwn(context,'expiredExternalAccountIdentifiers')){
    const ids=context.expiredExternalAccountIdentifiers;
    if(!record(ids)||!validGooglePlayAccountRef(ids.obfuscatedExternalAccountId))
      throw failure('PLAY_RECOVERY_UNRESOLVED');
    expiredRef=ids.obfuscatedExternalAccountId;
  }
  if(Object.hasOwn(context,'expiredPurchaseToken')){
    expiredFingerprint=googlePlayTokenFingerprint(context.expiredPurchaseToken);
    if(expiredFingerprint===fingerprint)throw failure('PLAY_RECOVERY_UNRESOLVED');
  }
  if(expiredRef===null&&expiredFingerprint===null)throw failure('PLAY_RECOVERY_UNRESOLVED');
  let row;
  try {
    const result=await query('SELECT * FROM pack1_resolve_google_play_resubscription($1,$2,$3)',[expiredRef,expiredFingerprint,fingerprint]);
    if(!Array.isArray(result.rows)||result.rows.length>1)throw Error();
    row=result.rows[0];
  }catch{throw failure('PLAY_RECOVERY_DB');}
  if(typeof row?.auth_user_id!=='string'||!UUID.test(row.auth_user_id)
    ||!validGooglePlayAccountRef(row.account_binding)
    ||(expiredRef!==null&&expiredRef!==row.account_binding)
    ||(expectedAuthUserId!==null&&expectedAuthUserId.toLowerCase()!==row.auth_user_id.toLowerCase()))
    throw failure('PLAY_RECOVERY_UNRESOLVED');
  // Use the same strict product/state/timestamp validator. Only an explicitly
  // resolved historical binding substitutes for the missing direct identifier.
  const state=normalizeGooglePlaySubscription({
    ...purchase,externalAccountIdentifiers:{obfuscatedExternalAccountId:row.account_binding},
  },{purchaseToken,expectedAccountBinding:row.account_binding,observedAt});
  if(!state.eligible||!state.needsAcknowledgement)throw failure('PLAY_RECOVERY_NOT_ELIGIBLE');
  return {authUserId:row.auth_user_id,accountBinding:row.account_binding,
    expiredRef,expiredTokenFingerprint:expiredFingerprint,tokenFingerprint:fingerprint,state};
}
