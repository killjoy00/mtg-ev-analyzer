export type PlayPurchase = {
  productId: string; purchaseToken?: string | null; purchaseState?: string | null;
  obfuscatedAccountIdAndroid?: string | null; store?: string;
};
export type PlayOffer = { price: string; offerToken: string };
export type PlayStoreOptions = { onPurchaseSuccess: (purchase: PlayPurchase) => void; onPurchaseError: (error: {code?: string}) => void };
export type PlayStore = {
  connected: boolean;
  subscriptions: unknown[];
  fetchProducts: (request: {skus: string[]; type: 'subs'}) => Promise<unknown>;
  requestPurchase: (request: {type: 'subs'; request: {google: {skus: string[];
    obfuscatedAccountId: string; subscriptionOffers: {sku: string; offerToken: string}[]}}}) => Promise<unknown>;
};
const unavailable = async () => { throw new Error('Google Play subscriptions are unavailable.'); };
export function useGooglePlayStore(_options: PlayStoreOptions): PlayStore {
  return {connected:false,subscriptions:[],fetchProducts:unavailable,requestPurchase:unavailable};
}
export async function getAvailableGooglePlayPurchases(): Promise<PlayPurchase[]> { return []; }
