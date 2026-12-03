import type { ProductSubscriptionAndroid } from 'expo-iap';

// Compile against the pinned SDK, not a deprecated Google-native wire shape.
// This is a projection of the actual fields the parser consumes. A real
// license-test catalog payload remains a release gate.
type NativeOffer = NonNullable<ProductSubscriptionAndroid['subscriptionOffers']>[number];
type FixtureOffer = Pick<NativeOffer,'id'|'basePlanIdAndroid'|'offerTokenAndroid'|'pricingPhasesAndroid'>;
export const monthly = {
  id:'monthly',basePlanIdAndroid:'monthly',offerTokenAndroid:'offer-token',
  pricingPhasesAndroid:{pricingPhaseList:[{
    billingPeriod:'P1M',recurrenceMode:1,billingCycleCount:0,
    priceAmountMicros:'5990000',priceCurrencyCode:'EUR',formattedPrice:'€5,99',
  }]},
} satisfies FixtureOffer;
export const product = {
  id:'pro.packone.app.elite.monthly',platform:'android',
  subscriptionOffers:[monthly],
} satisfies Pick<ProductSubscriptionAndroid,'id'|'platform'> & {subscriptionOffers:FixtureOffer[]};
