import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  GOOGLE_PLAY_PROVIDER, GOOGLE_PLAY_ELITE_PRODUCT_ID, GOOGLE_PLAY_ELITE_BASE_PLAN_ID,
  validGooglePlayPurchaseToken,
} from './google-play-subscription-policy.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
const HEX = /^[0-9a-f]{64}$/;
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

// Return a stable non-PII 64-character identifier for BillingFlowParams.
// The secret must be provisioned independently of store publishing credentials.
// Do not rotate this binding key without a migration for existing purchases.
export function googlePlayAccountBinding(accountId, secret) {
  if (typeof accountId !== 'string' || !UUID.test(accountId)) throw problem('PLAY_ACCOUNT');
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) {
    throw problem('PLAY_BINDING_UNCONFIGURED');
  }
  return createHmac('sha256', secret)
    .update('packone:google-play:account:v1:' + accountId.toLowerCase())
    .digest('hex');
}

export function googlePlayTokenFingerprint(token) {
  if (!validGooglePlayPurchaseToken(token)) throw problem('PLAY_TOKEN_INVALID');
  return createHash('sha256').update(token).digest('hex');
}

function equalBinding(actual, expected) {
  return typeof actual === 'string' && typeof expected === 'string'
    && HEX.test(actual) && HEX.test(expected)
    && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

// This accepts ONLY a server-fetched SubscriptionPurchaseV2. Never call it on
// client-supplied purchase JSON or an RTDN body. It makes no DB changes.
// Missing/mismatched identifiers, unrecognized states and malformed responses
// throw; callers must preserve existing verified grants on verification failure.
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
  if (!state || !ACK.has(purchase.acknowledgementState)) throw problem('PLAY_STATE');
  const test = Object.hasOwn(purchase, 'testPurchase');
  if (test && (!record(purchase.testPurchase) || allowTest !== true)) throw problem('PLAY_TEST_PURCHASE');
  if (!Array.isArray(purchase.lineItems) || purchase.lineItems.length !== 1) throw problem('PLAY_PRODUCT');
  const item = purchase.lineItems[0];
  if (!record(item) || item.productId !== GOOGLE_PLAY_ELITE_PRODUCT_ID
    || item.offerDetails?.basePlanId !== GOOGLE_PLAY_ELITE_BASE_PLAN_ID
    || !record(item.autoRenewingPlan) || typeof item.autoRenewingPlan.autoRenewEnabled !== 'boolean'
    || Object.hasOwn(item, 'prepaidPlan') || Object.hasOwn(item.autoRenewingPlan, 'installmentDetails')
    || item.offerDetails.offerId) throw problem('PLAY_PRODUCT');

  const expiresAt = item.expiryTime == null ? null : iso(item.expiryTime);
  const startAt = purchase.startTime == null ? null : iso(purchase.startTime);
  if (ACTIVE.has(state) && (!expiresAt || !startAt)) throw problem('PLAY_TIMESTAMP');
  if (startAt && (!Number.isFinite(now) || Date.parse(startAt) > now)) throw problem('PLAY_TIMESTAMP');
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
