import type { PlayPurchase, PlayStore, PlayStoreOptions } from './google-play-store';

// Ordinary builds intentionally do not link the module. Do not resolve it at
// import time; only the opted-in billing provider mounts this hook.
function sdk(): typeof import('expo-iap') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('expo-iap') as typeof import('expo-iap');
}
export function useGooglePlayStore(options: PlayStoreOptions): PlayStore {
  const {useIAP} = sdk();
  return useIAP({
    onPurchaseSuccess: purchase => options.onPurchaseSuccess(purchase as unknown as PlayPurchase),
    onPurchaseError: error => options.onPurchaseError(error),
  }) as unknown as PlayStore;
}
export async function getAvailableGooglePlayPurchases(): Promise<PlayPurchase[]> {
  return await sdk().getAvailablePurchases() as unknown as PlayPurchase[];
}
// No finishTransaction on this platform: that method acknowledges the token.
// The backend owns acknowledgement and its durable retries.
