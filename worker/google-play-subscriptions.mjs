import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  GOOGLE_PLAY_PROVIDER, GOOGLE_PLAY_ELITE_PRODUCT_ID, GOOGLE_PLAY_ELITE_BASE_PLAN_ID,
  validGooglePlayPurchaseToken,
} from './google-play-subscription-policy.mjs';

const ACCOUNT_REF = /^pa01[0-9a-f]{32}$/;
export const GOOGLE_PLAY_CLOCK_SKEW_MS = 5 * 60 * 1000;
const STATES = Object.freeze({
  SUBSCRIPTION_STATE_PENDING: 'pending',
  SUBSCRIPTION_STATE_ACTIVE: 'active',
  SUBSCRIPTION_STATE_PAUSED: 'paused',
  SUBSCRIPTION_STATE_IN_GRACE_PERIOD: 'grace_period',
  SUBSCRIPTION_STATE_ON_HOLD: 'on_hold',
  SUBSCRIPTION_STATE_CANCELED: 'canceled',
  SUBSCRIPTION_STATE_EXPIRED: 'expired',
  SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED: 'pending_canceled',
});
const ACTIVE = new Set(['active', 'grace_period', 'canceled']);
const ACK = new Set(['ACKNOWLEDGEMENT_STATE_PENDING', 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED']);
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function problem(code) {
  return Object.assign(new Error('Google Play subscription could not be verified.'), {code});
}
function iso(value) {
  if (typeof value !== 'string' || !TIMESTAMP.test(value) || !Number.isFinite(Date.parse(value))) {
    throw problem('PLAY_TIMESTAMP');
  }
  return new Date(value).toISOString();
}
function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Opaque, non-secret reference; generated only on the server and persisted before
// it is sent to Google. Never derive it from PII or a rotating signing key.
export function newGooglePlayAccountRef() {
  return 'pa01' + randomBytes(16).toString('hex');
}
export function validGooglePlayAccountRef(value) {
  return typeof value === 'string' && ACCOUNT_REF.test(value);
}

export function googlePlayTokenFingerprint(token) {
  if (!validGooglePlayPurchaseToken(token)) throw problem('PLAY_TOKEN_INVALID');
  return createHash('sha256').update(token).digest('hex');
}

function equalBinding(actual, expected) {
  return typeof actual === 'string' && typeof expected === 'string'
    && validGooglePlayAccountRef(actual) && validGooglePlayAccountRef(expected)
    && timingSafeEqual(Buffer.from(actual, 'ascii'), Buffer.from(expected, 'ascii'));
}

// This accepts ONLY a server-fetched SubscriptionPurchaseV2. Never call it on
// client-supplied purchase JSON or an RTDN body. It makes no DB changes.
// Strict grant validator: malformed and unsupported responses throw. The
// reconciliation-only adapter below can derive a confirmed, deny-only state
// for a previously verified token without trusting new product metadata.
// Initial release intentionally supports just one monthly auto-renewing item.
export function normalizeGooglePlaySubscription(purchase, {
  purchaseToken, expectedAccountBinding, observedAt, now = Date.now(), allowTest = false,
} = {}) {
  const tokenFingerprint = googlePlayTokenFingerprint(purchaseToken);
  if (!record(purchase) || purchase.kind !== 'androidpublisher#subscriptionPurchaseV2') {
    throw problem('PLAY_RESPONSE');
  }
  const actualBinding = purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  if (!equalBinding(actualBinding, expectedAccountBinding)) throw problem('PLAY_ACCOUNT_MISMATCH');

  const state = Object.hasOwn(STATES, purchase.subscriptionState) ? STATES[purchase.subscriptionState] : null;
  if (!state) throw problem('PLAY_STATE');
  const test = Object.hasOwn(purchase, 'testPurchase');
  if (test && (!record(purchase.testPurchase) || allowTest !== true)) throw problem('PLAY_TEST_PURCHASE');
  if (!Array.isArray(purchase.lineItems) || purchase.lineItems.length !== 1) throw problem('PLAY_PRODUCT');
  const item = purchase.lineItems[0];
  if (!record(item) || item.productId !== GOOGLE_PLAY_ELITE_PRODUCT_ID
    || item.offerDetails?.basePlanId !== GOOGLE_PLAY_ELITE_BASE_PLAN_ID
    || !record(item.autoRenewingPlan) || typeof item.autoRenewingPlan.autoRenewEnabled !== 'boolean'
    || Object.hasOwn(item, 'prepaidPlan') || Object.hasOwn(item.autoRenewingPlan, 'installmentDetails')
    || item.offerDetails.offerId) throw problem('PLAY_PRODUCT');

  if (!ACK.has(purchase.acknowledgementState)) throw problem('PLAY_STATE');
  const expiresAt = item.expiryTime == null ? null : iso(item.expiryTime);
  const startAt = purchase.startTime == null ? null : iso(purchase.startTime);
  if (ACTIVE.has(state) && (!expiresAt || !startAt)) throw problem('PLAY_TIMESTAMP');
  if (startAt && (!Number.isFinite(now) || Date.parse(startAt) > now + GOOGLE_PLAY_CLOCK_SKEW_MS)) {
    throw Object.assign(problem('PLAY_CLOCK_SKEW'), {retryable: true});
  }
  if (startAt && expiresAt && Date.parse(expiresAt) < Date.parse(startAt)) throw problem('PLAY_TIMESTAMP');
  const verifiedAt = iso(observedAt);
  if (!Number.isFinite(now) || Date.parse(verifiedAt) > now) throw problem('PLAY_TIMESTAMP');

  let linkedTokenFingerprint = null;
  if (Object.hasOwn(purchase, 'linkedPurchaseToken')) {
    linkedTokenFingerprint = googlePlayTokenFingerprint(purchase.linkedPurchaseToken);
    if (linkedTokenFingerprint === tokenFingerprint) throw problem('PLAY_LINKED_TOKEN');
  }
  const acknowledged = purchase.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED';
  const eligible = ACTIVE.has(state) && Date.parse(expiresAt) > now;
  return {
    provider: GOOGLE_PLAY_PROVIDER,
    productId: GOOGLE_PLAY_ELITE_PRODUCT_ID,
    basePlanId: GOOGLE_PLAY_ELITE_BASE_PLAN_ID,
    environment: test ? 'Sandbox' : 'Production',
    accountBinding: actualBinding,
    tokenFingerprint, linkedTokenFingerprint,
    state, startAt, expiresAt, observedAt: verifiedAt,
    autoRenewEnabled: item.autoRenewingPlan.autoRenewEnabled,
    acknowledged, eligible,
    needsAcknowledgement: eligible && !acknowledged,
    // A linked old token is only a candidate for supersession. The atomic
    // persistence layer must prove matching ownership and completed replacement.
    replacementCancellation: Object.hasOwn(purchase.canceledStateContext || {}, 'replacementCancellation'),
  };
}

/**
 * Denial-only interpretation of an authenticated provider snapshot for a token
 * already owned by this account. No untrusted identity or test purchase can
 * become evidence for revoking a production grant. Unknown/unsupported state
 * is reversible ineligible, never terminal; only confirmed EXPIRED is terminal.
 * Strict verification is still required for first claims and every grant.
 */
export function googlePlayReconciliationObservation(purchase, options, {known = false} = {}) {
  if (!known) return normalizeGooglePlaySubscription(purchase, options);
  const {purchaseToken,expectedAccountBinding,observedAt,now=Date.now()}=options;
  const tokenFingerprint=googlePlayTokenFingerprint(purchaseToken);
  if(!record(purchase)||purchase.kind!=='androidpublisher#subscriptionPurchaseV2')throw problem('PLAY_RESPONSE');
  const actualBinding=purchase.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  if(!equalBinding(actualBinding,expectedAccountBinding))throw problem('PLAY_ACCOUNT_MISMATCH');
  // Sandbox responses must never revoke production access, even if malformed.
  if(Object.hasOwn(purchase,'testPurchase'))throw problem('PLAY_TEST_PURCHASE');
  const verifiedAt=iso(observedAt);
  if(!Number.isFinite(now)||Date.parse(verifiedAt)>now)throw problem('PLAY_TIMESTAMP');
  const rawState=purchase.subscriptionState;
  if(typeof rawState!=='string'||!rawState.length)throw problem('PLAY_STATE');
  const state=Object.hasOwn(STATES,rawState)?STATES[rawState]:null;
  const deny=(status,reason)=>({
    provider:GOOGLE_PLAY_PROVIDER,environment:'Production',accountBinding:actualBinding,
    tokenFingerprint,state:status,observedAt:verifiedAt,denyOnly:true,denialReason:reason,
    eligible:false,needsAcknowledgement:false,
  });
  // Google explicitly defines EXPIRED as revocation/expiry. Do not depend on
  // ancillary product, acknowledgement, expiry, or replacement-link metadata.
  // This path only revokes this known token; it cannot supersede a predecessor.
  if(state==='expired')return deny('expired','PLAY_EXPIRED');
  if(!state)return deny('ineligible','PLAY_STATE');
  try{return normalizeGooglePlaySubscription(purchase,options);}
  catch(error){
    if(error?.code==='PLAY_PRODUCT'){
      return deny(ACTIVE.has(state)?'ineligible':state,'PLAY_PRODUCT');
    }
    // A documented non-entitling state remains non-entitling even when
    // ancillary fields are unusable. Preserve grant state on unverified errors.
    if(!ACTIVE.has(state)&&['PLAY_STATE','PLAY_TIMESTAMP','PLAY_LINKED_TOKEN','PLAY_CLOCK_SKEW'].includes(error?.code)){
      return deny(state,'PLAY_METADATA');
    }
    throw error;
  }
}
