/** One home banner slot. A direct sponsor wins; an unresolved sponsor lookup
 * must not request a fallback ad. Membership eligibility always wins over ads.
 * No promotion on gameplay, card review, or results. */
export type DailyPromotion = 'none' | 'direct' | 'admob' | 'affiliate';

export function dailyHomePromotion(
  eligible: boolean | null,
  adMobEnabled: boolean,
  platform: 'ios' | 'android' = 'ios',
  hasHomeSponsor: boolean | null = false,
): DailyPromotion {
  if (eligible !== true || hasHomeSponsor === null) return 'none';
  if (hasHomeSponsor) return 'direct';
  if (adMobEnabled) return 'admob';
  return platform === 'android' ? 'affiliate' : 'none';
}
