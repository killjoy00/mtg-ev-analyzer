import { GOOGLE_PLAY_ELITE_BASE_PLAN_ID, GOOGLE_PLAY_ELITE_PRODUCT_ID } from '@/src/api/google-play-subscriptions';
import type { PlayOffer, PlayPurchase } from './google-play-store';

type Row = Record<string, unknown>;
function row(value: unknown): Row | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
}

// Never select the first offer or derive price from a hard-coded USD value.
// Only the reviewed monthly auto-renewing base plan, with no promo/trial
// phases, may be sold. Missing/ambiguous SDK metadata fails closed.
export function monthlyPlayOffer(products: unknown[]): PlayOffer | null {
  const matches = products.map(row).filter(p => p?.id === GOOGLE_PLAY_ELITE_PRODUCT_ID && p.platform === 'android');
  if (matches.length !== 1) return null;
  const offers = matches[0]?.subscriptionOfferDetailsAndroid;
  if (!Array.isArray(offers)) return null;
  const valid: PlayOffer[] = [];
  for (const value of offers) {
    const offer = row(value);
    if (!offer || offer.basePlanId !== GOOGLE_PLAY_ELITE_BASE_PLAN_ID || (offer.offerId != null && offer.offerId !== '')
      || typeof offer.offerToken !== 'string' || !offer.offerToken.length) continue;
    const phases = row(offer.pricingPhases)?.pricingPhaseList;
    if (!Array.isArray(phases) || phases.length !== 1) continue;
    const phase = row(phases[0]);
    if (!phase || phase.billingPeriod !== 'P1M' || Number(phase.recurrenceMode) !== 1
      || !Number.isFinite(Number(phase.priceAmountMicros)) || Number(phase.priceAmountMicros) <= 0
      || typeof phase.formattedPrice !== 'string' || !phase.formattedPrice.trim()) continue;
    valid.push({price:phase.formattedPrice,offerToken:offer.offerToken});
  }
  return valid.length === 1 ? valid[0] : null;
}
export function elitePlayPurchases(purchases: PlayPurchase[]) {
  return purchases.filter(p => p.productId === GOOGLE_PLAY_ELITE_PRODUCT_ID);
}
export function playPurchaseCanVerify(purchase: PlayPurchase, binding: string, allowUnbound: boolean) {
  const supplied = purchase.obfuscatedAccountIdAndroid;
  return purchase.productId === GOOGLE_PLAY_ELITE_PRODUCT_ID
    && (supplied == null || supplied === '' ? allowUnbound : supplied === binding);
}
