// Initial Play Billing product contract. These identifiers are not secrets.
export const GOOGLE_PLAY_PROVIDER = 'google-play';
export const GOOGLE_PLAY_PACKAGE = 'pro.packone.app';
export const GOOGLE_PLAY_ELITE_PRODUCT_ID = 'pro.packone.app.elite.monthly';
export const GOOGLE_PLAY_ELITE_BASE_PLAN_ID = 'monthly';
export const GOOGLE_PLAY_ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

// The runtime routes are fail-closed unless separately provisioned and enabled.
export function googlePlaySubscriptionAction(path, method) {
  if (method === 'GET' && path === '/v1/google-play-subscriptions/mobile/status') return 'status';
  if (method === 'POST' && path === '/v1/google-play-subscriptions/mobile/verify') return 'verify';
  if (method === 'POST' && path === '/v1/google-play-subscriptions/notifications') return 'notification';
  return null;
}
export function nativeGooglePlaySubscriptionAction(path, method) {
  const action = googlePlaySubscriptionAction(path, method);
  return action === 'status' || action === 'verify' ? action : null;
}

// Tokens are opaque. Bound length and reject control/whitespace, not a speculative
// Google token format. The API client encodes each token as a single path segment.
export function validGooglePlayPurchaseToken(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && !/[\s\u0000-\u001f\u007f]/u.test(value) && value !== '.' && value !== '..';
}
