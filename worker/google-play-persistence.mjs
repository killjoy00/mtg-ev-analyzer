import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {newGooglePlayAccountRef,validGooglePlayAccountRef,googlePlayTokenFingerprint,googlePlayReconciliationObservation} from './google-play-subscriptions.mjs';
import {resolveGooglePlayResubscriptionObservation} from './google-play-recovery.mjs';

const HEX=/^[a-f0-9]{64}$/;
const KEY_ID=/^[A-Za-z0-9_-]{1,32}$/;
const BASE64URL=/^[A-Za-z0-9_-]+$/;
function failure(code) {
  return Object.assign(Error('Google Play subscription persistence failed.'),{code});
}
function checkedKey(key) {
  if (!Buffer.isBuffer(key)||key.length!==32)throw failure('PLAY_TOKEN_KEY');
  return key;
}
function aad(fingerprint,keyId) {
  if(typeof fingerprint!=='string'||!HEX.test(fingerprint)||typeof keyId!=='string'||!KEY_ID.test(keyId))
    throw failure('PLAY_TOKEN_ENVELOPE');
  return Buffer.from('packone:google-play:token:v1:'+keyId+':'+fingerprint);
}
function decode(value,length) {
  if(typeof value!=='string'||!BASE64URL.test(value))throw failure('PLAY_TOKEN_ENVELOPE');
  const bytes=Buffer.from(value,'base64url');
  if(bytes.toString('base64url')!==value||(length!==undefined&&bytes.length!==length))
    throw failure('PLAY_TOKEN_ENVELOPE');
  return bytes;
}
export function encryptGooglePlayToken(token,{keyId,key}={}) {
  const fingerprint=googlePlayTokenFingerprint(token);
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',checkedKey(key),nonce);
  cipher.setAAD(aad(fingerprint,keyId));
  const ciphertext=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
  return ['v1',keyId,nonce.toString('base64url'),cipher.getAuthTag().toString('base64url'),ciphertext.toString('base64url')].join('.');
}
export function decryptGooglePlayToken(envelope,fingerprint,keyForId) {
  try {
    if(typeof envelope!=='string'||envelope.length>8192)throw Error();
    const [version,keyId,nonce,tag,ciphertext,...extra]=envelope.split('.');
    if(version!=='v1'||extra.length||typeof keyForId!=='function')throw Error();
    const associated=aad(fingerprint,keyId);
    const decipher=createDecipheriv('aes-256-gcm',checkedKey(keyForId(keyId)),decode(nonce,12));
    decipher.setAAD(associated);
    decipher.setAuthTag(decode(tag,16));
    const token=Buffer.concat([decipher.update(decode(ciphertext)),decipher.final()]).toString('utf8');
    if(googlePlayTokenFingerprint(token)!==fingerprint)throw Error();
    return token;
  } catch {throw failure('PLAY_TOKEN_DECRYPT');}
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only call with the account UUID established by paired server authentication.
// The SQL takes the shared deletion lock and returns the already-issued reference.
export async function issueGooglePlayAccountRef(query,authUserId) {
  if(typeof authUserId!=='string'||!UUID.test(authUserId))throw failure('PLAY_ACCOUNT');
  let row;
  try {
    row=(await query('SELECT pack1_issue_google_play_account_ref($1::uuid,$2) AS ref',
      [authUserId,newGooglePlayAccountRef()])).rows[0];
  } catch {throw failure('PLAY_DB_REFERENCE');}
  if(!validGooglePlayAccountRef(row?.ref))throw failure('PLAY_ACCOUNT_UNAVAILABLE');
  return row.ref;
}

const OUTCOMES=new Set(['applied','test_not_enabled','invalid','account_unavailable','account_mismatch','superseded','conflict','confirmation_required','terminal','chain_mismatch','linked_unresolved','clock_skew','retired_purchase']);

function canonicalTime(value) {
  if(value===null||value===undefined)return null;
  const ms=Date.parse(value);
  if(!Number.isFinite(ms))throw failure('PLAY_DB_RESPONSE');
  return new Date(ms).toISOString();
}
function accessChanged(previous,state) {
  return state.denyOnly===true||Boolean(state.recoveryEvidence)||previous?.recovery_binding_pending===true||previous?.recovery_binding_pending==='t'||!previous||previous.status!==state.state
    ||canonicalTime(previous.starts_at)!==state.startAt
    ||canonicalTime(previous.expires_at)!==state.expiresAt;
}
function sameAccessObservation(a,b) {
  return Boolean(a.denyOnly)===Boolean(b.denyOnly)&&a.denialReason===b.denialReason
    &&a.state===b.state&&a.startAt===b.startAt&&a.expiresAt===b.expiresAt
    &&a.accountBinding===b.accountBinding&&a.linkedTokenFingerprint===b.linkedTokenFingerprint
    &&a.environment===b.environment&&a.productId===b.productId&&a.basePlanId===b.basePlanId
    &&Boolean(a.recoveryEvidence)===Boolean(b.recoveryEvidence)
    &&a.recoveryEvidence?.expiredRef===b.recoveryEvidence?.expiredRef
    &&a.recoveryEvidence?.expiredTokenFingerprint===b.recoveryEvidence?.expiredTokenFingerprint;
}

// Only authenticated server callers may invoke this helper. No ingress is wired.
// Compare-and-set uses a per-token DB version, not an assumed Google event order.
// On every CAS conflict read a fresh database snapshot AND fresh provider state.
// Confirm access-affecting changes using two sequential authoritative reads.
// Two agreeing reads mitigate ambiguity, not a documented Google consistency guarantee.
// Acknowledgement remains a later durable retry operation, never a client action.
export async function observeAndApplyGooglePlaySubscription({
  query,client,authUserId,purchaseToken,tokenEncryption,queueRetries=true,includeAckEvidence=false,allowHistoricalRecovery=true,visitedFingerprints=[],
}={}) {
  if(typeof authUserId!=='string'||!UUID.test(authUserId))throw failure('PLAY_ACCOUNT');
  let expectedAccountBinding;
  try {
    expectedAccountBinding=(await query('SELECT ref FROM google_play_account_refs WHERE auth_user_id=$1::uuid',[authUserId])).rows[0]?.ref;
  } catch {throw failure('PLAY_DB_REFERENCE');}
  // Verification never creates or changes account references.
  if(!validGooglePlayAccountRef(expectedAccountBinding))throw failure('PLAY_ACCOUNT_UNAVAILABLE');
  const encryptedToken=encryptGooglePlayToken(purchaseToken,tokenEncryption);
  const fingerprint=googlePlayTokenFingerprint(purchaseToken);
  if(!Array.isArray(visitedFingerprints)||visitedFingerprints.length>=4||visitedFingerprints.includes(fingerprint))
    throw failure('PLAY_LINKED_CHAIN_LIMIT');
  const visited=[...visitedFingerprints,fingerprint];
  let verifiedOwner=false,lastLinkedToken=null,attemptedPredecessor=false;
  const read=async previous=>{
    const known=Boolean(previous);
    let response;
    try{response=await client.getSubscription(purchaseToken);}
    catch(error){
      // Only a server-read of an already persisted owned token may prove
      // it is unavailable. Two matching 404/410 observations are required
      // by the deny-only path below. Never infer a grant or ownership here.
      // A token Google stops serving while it still has paid time locally is
      // an anomaly, not proof of revocation: retry and alert instead.
      const lapsed=known&&previous.expires_at!=null&&Date.parse(previous.expires_at)<=Date.now();
      if(known&&error?.code==='PLAY_HTTP'&&[404,410].includes(error.providerStatus)){
        if(!lapsed)throw Object.assign(error,{retryable:true});
        return {denyOnly:true,denialReason:'PLAY_TOKEN_UNQUERYABLE',state:'expired',
          environment:'Production',accountBinding:expectedAccountBinding,
          tokenFingerprint:fingerprint,observedAt:new Date().toISOString()};
      }
      throw error;
    }
    const {purchase,observedAt}=response;
    let state;
    const ids=purchase?.externalAccountIdentifiers;
    const missingDirect=ids===undefined||(ids!==null&&typeof ids==='object'&&!Array.isArray(ids)&&Object.keys(ids).length===0);
    if(allowHistoricalRecovery&&missingDirect&&purchase?.outOfAppPurchaseContext){
      const resolved=await resolveGooglePlayResubscriptionObservation({query,purchaseToken,purchase,observedAt,expectedAuthUserId:authUserId});
      if(resolved.accountBinding!==expectedAccountBinding)throw failure('PLAY_ACCOUNT_MISMATCH');
      state={...resolved.state,recoveryEvidence:{expiredRef:resolved.expiredRef,expiredTokenFingerprint:resolved.expiredTokenFingerprint}};
    }else state=googlePlayReconciliationObservation(purchase,{purchaseToken,expectedAccountBinding,observedAt},{known});
    if(state.environment==='Production')verifiedOwner=true;
    // Only the linkedPurchaseToken in the fresh, successfully verified v2
    // snapshot is usable here. Never query an expired historical token from
    // outOfAppPurchaseContext. Raw tokens stay in this internal closure.
    lastLinkedToken=!state.denyOnly&&state.linkedTokenFingerprint
      &&state.linkedTokenFingerprint!==state.recoveryEvidence?.expiredTokenFingerprint
      ?purchase.linkedPurchaseToken:null;
    return state;
  };
  const queueRetry=async reason=>{
    // Do not persist arbitrary client tokens before proof of ownership.
    // For previously owned tokens the SQL checks ownership again and retains
    // the existing encrypted token. Queue insertion never creates a grant.
    if(!verifiedOwner||!queueRetries)return {applied:false,outcome:'reconcile_required',retryable:true,queued:false};
    let queued;
    try {
      queued=(await query('SELECT pack1_queue_google_play_reconciliation($1::uuid,$2,$3,$4,$5) AS queued',
        [authUserId.toLowerCase(),expectedAccountBinding,fingerprint,encryptedToken,reason])).rows[0]?.queued;
    } catch {throw failure('PLAY_DB_RECONCILE_QUEUE');}
    if(![true,false,'t','f'].includes(queued))throw failure('PLAY_DB_RESPONSE');
    const accepted=queued===true||queued==='t';
    return {applied:false,outcome:accepted?'reconcile_required':'reconcile_not_queued',retryable:accepted,queued:accepted};
  };
  for(let attempt=0;attempt<3;attempt++){
    let previous;
    try {
      previous=(await query(`SELECT apply_version::text AS version,status,starts_at,expires_at,recovery_binding_pending
        FROM google_play_subscription_entitlements WHERE token_fingerprint=$1 AND auth_user_id=$2::uuid`,
      [fingerprint,authUserId])).rows[0];
    } catch {throw failure('PLAY_DB_OBSERVATION');}
    const version=previous?.version??'0';
    if(typeof version!=='string'||!(/^(0|[1-9][0-9]{0,18})$/).test(version))throw failure('PLAY_DB_OBSERVATION');
    if(previous)verifiedOwner=true;
    let state,confirmed;
    try {
      state=await read(previous);
      confirmed=accessChanged(previous,state);
      if(confirmed){
        const again=await read(previous);
        if(!sameAccessObservation(state,again))continue;
        state=again;
      }
    } catch(error) {
      if(verifiedOwner&&error?.retryable===true)return queueRetry(error.code==='PLAY_CLOCK_SKEW'?'clock_skew':'provider_retry');
      throw error;
    }
    let row;
    try {
      if(state.denyOnly){
        row=(await query(`SELECT * FROM pack1_deny_google_play_subscription_state(
          $1::uuid,$2,$3,$4,$5,$6::bigint,$7::timestamptz,$8::boolean)`,[
          authUserId.toLowerCase(),state.accountBinding,state.tokenFingerprint,state.state,
          state.denialReason,version,state.observedAt,confirmed,
        ])).rows[0];
      } else if(state.recoveryEvidence){
        row=(await query(`SELECT * FROM pack1_apply_google_play_resubscription(
          $1::uuid,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9::boolean,$10::bigint,$11::timestamptz,$12,$13)`,[
          authUserId.toLowerCase(),state.accountBinding,state.tokenFingerprint,encryptedToken,state.linkedTokenFingerprint,
          state.state,state.startAt,state.expiresAt,state.autoRenewEnabled,version,state.observedAt,
          state.recoveryEvidence.expiredRef,state.recoveryEvidence.expiredTokenFingerprint,
        ])).rows[0];
      } else row=(await query(`SELECT * FROM pack1_apply_google_play_subscription_state(
        $1::uuid,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,$10::boolean,$11::boolean,$12::bigint,$13::timestamptz,$14::boolean)`,[
        authUserId.toLowerCase(),state.accountBinding,state.tokenFingerprint,encryptedToken,state.linkedTokenFingerprint,
        state.environment,state.state,state.startAt,state.expiresAt,state.autoRenewEnabled,state.acknowledged,version,state.observedAt,confirmed,
      ])).rows[0];
    } catch {throw failure('PLAY_DB_APPLY');}
    if(!row||!OUTCOMES.has(row.outcome)||!['t','f',true,false].includes(row.applied)
      ||((row.applied==='t'||row.applied===true)!==(row.outcome==='applied')))throw failure('PLAY_DB_RESPONSE');
    if(row.outcome==='conflict'||row.outcome==='confirmation_required')continue;
    if(row.outcome==='linked_unresolved'&&confirmed&&!attemptedPredecessor&&lastLinkedToken
      &&state.linkedTokenFingerprint===googlePlayTokenFingerprint(lastLinkedToken)
      &&visited.length<4&&!visited.includes(state.linkedTokenFingerprint)){
      attemptedPredecessor=true;
      let recovered;
      try{
        recovered=await observeAndApplyGooglePlaySubscription({
          query,client,authUserId,purchaseToken:lastLinkedToken,tokenEncryption,
          queueRetries:false,allowHistoricalRecovery:false,visitedFingerprints:visited,
        });
      }catch{
        // Missing, expired-unqueryable, malformed, or differently-owned
        // predecessors require support/reconciliation. Never infer ownership.
        return queueRetry('linked_unresolved');
      }
      if(['applied','terminal','superseded'].includes(recovered.outcome))continue;
      return queueRetry('linked_unresolved');
    }
    if(['linked_unresolved','clock_skew','chain_mismatch'].includes(row.outcome))return queueRetry(row.outcome);
    // No tokens or provider payloads leave the persistence boundary.
    return {applied:row.outcome==='applied',outcome:row.outcome,
      ...(state.denyOnly&&row.outcome==='applied'?{denialReason:state.denialReason}:{}),
      ...(includeAckEvidence&&row.outcome==='applied'&&!state.denyOnly&&state.eligible
        ?{ackApplyVersion:(BigInt(version)+1n).toString(),providerAcknowledged:state.acknowledged===true}:{}),
    };
  }
  // The eventual processor must claim and complete by enqueue_version so a
  // newer retry cannot be discarded by a worker processing an older snapshot.
  return queueRetry('observation_conflict');
}
