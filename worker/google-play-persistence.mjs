import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {newGooglePlayAccountRef,validGooglePlayAccountRef,googlePlayTokenFingerprint,normalizeGooglePlaySubscription} from './google-play-subscriptions.mjs';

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

const OUTCOMES=new Set(['applied','test_not_enabled','invalid','account_unavailable','account_mismatch','superseded','stale','chain_mismatch','linked_unresolved','clock_skew']);

// Only authenticated server callers may invoke this helper. No ingress is wired.
// Allocate a database-issued revision before the fresh provider request. Never
// use a client revision or notification delivery timestamp as state authority.
// The SQL atomically verifies ownership and projects only google-play grants.
// Acknowledgement remains a later durable retry operation, never a client action.
export async function observeAndApplyGooglePlaySubscription({
  query,client,authUserId,purchaseToken,tokenEncryption,
}={}) {
  if(typeof authUserId!=='string'||!UUID.test(authUserId))throw failure('PLAY_ACCOUNT');
  let expectedAccountBinding;
  try {
    expectedAccountBinding=(await query('SELECT ref FROM google_play_account_refs WHERE auth_user_id=$1::uuid',[authUserId])).rows[0]?.ref;
  } catch {throw failure('PLAY_DB_REFERENCE');}
  // Verification never creates or changes account references.
  if(!validGooglePlayAccountRef(expectedAccountBinding))throw failure('PLAY_ACCOUNT_UNAVAILABLE');
  const encryptedToken=encryptGooglePlayToken(purchaseToken,tokenEncryption);
  let revision;
  try {
    revision=(await query("SELECT nextval('pack1_google_play_observation_seq')::text AS revision")).rows[0]?.revision;
  } catch {throw failure('PLAY_DB_OBSERVATION');}
  if(typeof revision!=='string'||!(/^[1-9][0-9]{0,18}$/).test(revision))throw failure('PLAY_DB_OBSERVATION');
  const {purchase,observedAt}=await client.getSubscription(purchaseToken);
  const state=normalizeGooglePlaySubscription(purchase,{purchaseToken,expectedAccountBinding,observedAt});
  let row;
  try {
    row=(await query(`SELECT * FROM pack1_apply_google_play_subscription_state(
      $1::uuid,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,$10::boolean,$11::boolean,$12::bigint,$13::timestamptz)`,[
      authUserId.toLowerCase(),state.accountBinding,state.tokenFingerprint,encryptedToken,state.linkedTokenFingerprint,
      state.environment,state.state,state.startAt,state.expiresAt,state.autoRenewEnabled,state.acknowledged,revision,state.observedAt,
    ])).rows[0];
  } catch {throw failure('PLAY_DB_APPLY');}
  if(!row||!OUTCOMES.has(row.outcome)||!['t','f',true,false].includes(row.applied)
    ||((row.applied==='t'||row.applied===true)!==(row.outcome==='applied')))throw failure('PLAY_DB_RESPONSE');
  // No tokens, fingerprints, provider payloads, binding IDs, or encrypted
  // envelopes in this result. A caller must read actual account capability
  // authority rather than interpreting a stale/rejected write as success.
  return {applied:row.outcome==='applied',outcome:row.outcome};
}
