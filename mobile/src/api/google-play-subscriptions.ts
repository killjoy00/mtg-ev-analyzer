import { requestJson } from '@/src/api/client';
import { membershipSessionKey } from '@/src/api/patreon';
import type { MobileSession } from '@/src/storage/session';

export const GOOGLE_PLAY_ELITE_PRODUCT_ID = 'pro.packone.app.elite.monthly';
export const GOOGLE_PLAY_ELITE_BASE_PLAN_ID = 'monthly';
export const GOOGLE_PLAY_MANAGE_URL = 'https://play.google.com/store/account/subscriptions';
export const validPlayReference = (value: unknown): value is string => typeof value === 'string' && /^pa01[0-9a-f]{32}$/.test(value);
export const validPlayToken = (value: unknown): value is string => typeof value === 'string' && value.length > 0 &&
  value.length <= 4096 && !/[\s\u0000-\u001f\u007f]/u.test(value) && value !== '.' && value !== '..';
type PlayState = 'active'|'grace_period'|'canceled'|'pending'|'paused'|'on_hold'|'expired'|'pending_canceled'|'ineligible';
const STATES = new Set<string>(['active','grace_period','canceled','pending','paused','on_hold','expired','pending_canceled','ineligible']);

export type NativeGooglePlayStatus = {
  configured: boolean;
  checkout_allowed: boolean;
  product_id: string;
  base_plan_id: string;
  account_binding: string | null;
  account_user_id: string;
  player_id: string;
  checked_at: string;
  account_capabilities: string[];
  subscription: { linked: boolean; active: boolean; provider: 'google-play'; productId: string;
    status?: PlayState; expiresAt?: string | null; acknowledged?: boolean; autoRenewEnabled?: boolean; bindingPending?: boolean };
  verified?: boolean;
  processing?: boolean;
};
function identity(session: MobileSession) {
  if (!membershipSessionKey(session)) throw new Error('Sign in to your Pack One account before managing your subscription.');
  return { mobileSessionToken: session.playerToken, mobileAccountToken: session.accountToken, credentials: 'omit' as const };
}
export function checkedGooglePlayStatus(value: unknown, session: MobileSession, verifying = false): NativeGooglePlayStatus {
  identity(session);
  if (!value || typeof value !== 'object') throw new Error('Membership status could not be verified.');
  const s = value as Partial<NativeGooglePlayStatus>, sub = s.subscription;
  const caps = s.account_capabilities;
  const elite = Array.isArray(caps) && ['custom_corpus','unlimited_cube_practice'].every(cap => caps.includes(cap));
  if (s.product_id !== GOOGLE_PLAY_ELITE_PRODUCT_ID || s.base_plan_id !== GOOGLE_PLAY_ELITE_BASE_PLAN_ID
    || typeof s.configured !== 'boolean' || typeof s.checkout_allowed !== 'boolean'
    || (s.configured ? !validPlayReference(s.account_binding) : s.account_binding !== null || s.checkout_allowed)
    || s.account_user_id?.toLowerCase() !== session.accountUser?.id.toLowerCase()
    || s.player_id?.toLowerCase() !== session.playerToken.slice(3,39).toLowerCase()
    || typeof s.checked_at !== 'string' || !Number.isFinite(Date.parse(s.checked_at))
    || !Array.isArray(caps) || caps.some(cap => typeof cap !== 'string' || !/^[a-z_]{3,60}$/.test(cap))
    || !caps.includes('account') || !caps.includes('unlimited_regular_practice')
    || !sub || typeof sub.linked !== 'boolean' || typeof sub.active !== 'boolean' || sub.provider !== 'google-play'
    || sub.productId !== GOOGLE_PLAY_ELITE_PRODUCT_ID
    || (sub.linked && (!sub.status || !STATES.has(sub.status) || typeof sub.acknowledged !== 'boolean'
      || typeof sub.autoRenewEnabled !== 'boolean' || typeof sub.bindingPending !== 'boolean'
      || (sub.expiresAt !== null && (typeof sub.expiresAt !== 'string' || !Number.isFinite(Date.parse(sub.expiresAt))))))
    || (sub.active && (!sub.linked || !elite || !sub.expiresAt || !['active','grace_period','canceled'].includes(sub.status || '')))
    || (s.checkout_allowed && (elite || sub.active || (sub.linked && !['expired','pending_canceled'].includes(sub.status || ''))))
    || (verifying && (typeof s.verified !== 'boolean' || typeof s.processing !== 'boolean'))) {
    throw new Error('Membership status did not match your account. Check status again.');
  }
  return s as NativeGooglePlayStatus;
}
export async function loadNativeGooglePlaySubscriptionStatus(session: MobileSession) {
  return checkedGooglePlayStatus(await requestJson<unknown>('/growth/v1/google-play-subscriptions/mobile/status', identity(session)), session);
}
export async function verifyNativeGooglePlaySubscription(session: MobileSession, purchaseToken: string) {
  if (!validPlayToken(purchaseToken)) throw new Error('Google Play did not return a verifiable purchase.');
  return checkedGooglePlayStatus(await requestJson<unknown>('/growth/v1/google-play-subscriptions/mobile/verify', {
    ...identity(session), method: 'POST', body: { purchaseToken }, timeoutMs: 90_000,
  }), session, true);
}
