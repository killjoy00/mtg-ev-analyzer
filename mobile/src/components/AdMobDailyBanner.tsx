import { themedStyles } from '@/src/appearance';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '@/src/components/Text';
import { config } from '@/src/config';
import { colors, spacing } from '@/src/theme';

type AdsSdk = typeof import('react-native-google-mobile-ads');
const REQUEST_OPTIONS = { requestNonPersonalizedAdsOnly: true };
const RETRY_DELAYS_MS = [60_000, 120_000, 240_000] as const;
const retryableAdError = (code: string) => /no[-_]?fill|network|timeout|internal/i.test(code);

export type AdDiagnostic = {
  stage: 'starting' | 'consent-checking' | 'consent-ready' | 'consent-blocked' | 'consent-error'
    | 'tracking-checked' | 'tracking-error' | 'sdk-initializing' | 'sdk-error'
    | 'banner-requested' | 'banner-loaded' | 'banner-impression' | 'banner-no-fill' | 'banner-error';
  consent?: 'permitted' | 'reused' | 'blocked';
  tracking?: 'granted' | 'denied' | 'restricted' | 'unavailable';
  code?: string;
};

/** Allow only short SDK error codes; never reveal messages, IDs or consent strings. */
function safeAdErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) return 'unknown';
  const code = String(error.code ?? '');
  return /^(?:[a-z][a-z0-9_-]*\/)?[a-z0-9_-]{1,60}$/i.test(code) ? code : 'unknown';
}

/**
 * No advertising SDK work starts until the server has established ad eligibility
 * (or the player is a guest). The parent unmounts this on a session change.
 */
export function AdMobDailyBanner({ eligible, visible = true, slotVisible = true, width, onStatus }: {
  eligible: boolean;
  visible?: boolean;
  slotVisible?: boolean;
  width?: number;
  onStatus?: (event: AdDiagnostic) => void;
}) {
  const enabled = Platform?.OS === 'ios' ? config.adMob?.iosEnabled : config.adMob?.androidEnabled;
  const unitId = Platform?.OS === 'ios' ? config.adMob?.iosBannerUnitId : config.adMob?.androidBannerUnitId;
  const [sdk, setSdk] = useState<AdsSdk | null>(null);
  const [privacyRequired, setPrivacyRequired] = useState(false);
  const [consentVerified, setConsentVerified] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryable, setRetryable] = useState(false);
  const [bannerStarted, setBannerStarted] = useState(false);
  const [prepareEpoch, setPrepareEpoch] = useState(0);
  const prepared = useRef(false);
  const preparing = useRef(false);
  const retryCount = useRef(0);
  const canStart = eligible && visible && slotVisible && (width === undefined || width > 0);
  const report = useCallback((event: AdDiagnostic) => onStatus?.(event), [onStatus]);

  useEffect(() => {
    if (eligible && enabled && unitId) return;
    prepared.current = false;
    retryCount.current = 0;
    let active = true;
    // Eligibility already hides the native view synchronously in render.
    // Clear stale state after the current commit, cancel on a new visit.
    void Promise.resolve().then(() => {
      if (!active) return;
      setSdk(null);
      setBannerStarted(false);
      setFailed(false);
      setRetryable(false);
      setPrivacyRequired(false);
      setConsentVerified(false);
    });
    return () => { active = false; };
  }, [eligible, enabled, unitId]);

  useEffect(() => {
    let active = true;
    // Revalidation and offscreen navigation must not start another SDK
    // preparation or native ad request. Cancel late work before showing a view.
    if (!canStart || !enabled || !unitId || config.screenshots?.fixtures ||
        prepared.current || preparing.current) return () => { active = false; };
    preparing.current = true;
    report({ stage: 'consent-checking' });
    void (async () => {
      let failureStage: AdDiagnostic['stage'] = 'consent-error';
      try {
        const ads = await import('react-native-google-mobile-ads');
        if (!active) return;

        // UMP refreshes consent and shows required forms. Google allows an
        // existing permitted state to be reused after a failed refresh.
        // Never request ads unless UMP explicitly reports canRequestAds=true.
        let consent: { canRequestAds: boolean; privacyOptionsRequirementStatus?: string } | null = null;
        let reused = false;
        try {
          const updated = await ads.AdsConsent.gatherConsent();
          consent = { canRequestAds: updated.canRequestAds, privacyOptionsRequirementStatus: updated.privacyOptionsRequirementStatus };
        } catch {
          reused = true;
          try {
            const previous = await ads.AdsConsent.getConsentInfo();
            consent = { canRequestAds: previous.canRequestAds, privacyOptionsRequirementStatus: previous.privacyOptionsRequirementStatus };
          } catch {
            if (active) { prepared.current = true; report({ stage: 'consent-error', code: 'unavailable' }); }
            return;
          }
        }
        if (!active) return;
        setPrivacyRequired(consent.privacyOptionsRequirementStatus === 'REQUIRED');
        if (!consent.canRequestAds) {
          prepared.current = true;
          report({ stage: reused ? 'consent-error' : 'consent-blocked', consent: 'blocked' });
          return;
        }
        report({ stage: 'consent-ready', consent: reused ? 'reused' : 'permitted' });

        // ATT determines access to IDFA independently of UMP. Read the
        // existing status for diagnostics, but never proactively ask for
        // tracking authorization. The native startup plugin enables RDP.
        failureStage = 'tracking-error';
        if (Platform.OS === 'ios') {
          const tracking = await import('expo-tracking-transparency');
          if (!active) return;
          const permission = await tracking.getTrackingPermissionsAsync();
          if (!active) return;
          const value = String(permission.status);
          report({ stage: 'tracking-checked', tracking: value === 'granted' || value === 'denied' || value === 'restricted'
            ? value : 'unavailable' });
        }

        failureStage = 'sdk-error';
        report({ stage: 'sdk-initializing' });
        await ads.default().setRequestConfiguration({ maxAdContentRating: ads.MaxAdContentRating.G });
        if (!active) return;
        await ads.default().initialize();
        if (active) {
          prepared.current = true;
          setConsentVerified(true);
          setSdk(ads);
        }
      } catch (error: unknown) {
        // Never block the Daily or expose raw SDK errors.
        if (active) {
          prepared.current = true;
          report({ stage: failureStage, code: safeAdErrorCode(error) });
          setFailed(true);
        }
      } finally {
        preparing.current = false;
        // A new visible visit may have arrived while the previous native
        // consent call was still settling. Never run two calls concurrently.
        if (!active) setPrepareEpoch(value => value + 1);
      }
    })();
    return () => { active = false; };
  }, [canStart, enabled, unitId, report, prepareEpoch]);

  useEffect(() => {
    if (!visible) {
      let active = true;
      void Promise.resolve().then(() => {
        if (active) setConsentVerified(false);
      });
      return () => { active = false; };
    }
    if (!sdk || consentVerified) return;
    let active = true;
    // On a retained view, recheck the current UMP permission before revealing
    // the old banner or attempting a new request.
    void (async () => {
      try {
        const info = await sdk.AdsConsent.getConsentInfo();
        if (!active) return;
        setPrivacyRequired(info.privacyOptionsRequirementStatus === 'REQUIRED');
        if (info.canRequestAds) {
          setConsentVerified(true);
        } else {
          setBannerStarted(false);
          setSdk(null);
          report({ stage: 'consent-blocked', consent: 'blocked' });
        }
      } catch {
        if (active) {
          setBannerStarted(false);
          setSdk(null);
          report({ stage: 'consent-error', code: 'unavailable' });
        }
      }
    })();
    return () => { active = false; };
  }, [visible, sdk, consentVerified, report]);

  useEffect(() => {
    if (!sdk || !canStart || !consentVerified || failed || bannerStarted) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      report({ stage: 'banner-requested' });
      setBannerStarted(true);
    });
    return () => { active = false; };
  }, [sdk, canStart, consentVerified, failed, bannerStarted, report]);

  useEffect(() => {
    if (!failed || !retryable || !sdk || !canStart || !consentVerified || retryCount.current >= RETRY_DELAYS_MS.length) return;
    let active = true;
    // The failed native view has been removed. Only then retry, with backoff,
    // leaving Google's optimized refresh in charge of healthy banners.
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const consent = await sdk.AdsConsent.getConsentInfo();
          if (!active) return;
          if (!consent.canRequestAds) {
            setRetryable(false);
            report({ stage: 'consent-blocked', consent: 'blocked' });
            return;
          }
          retryCount.current += 1;
          setFailed(false);
        } catch {
          if (active) {
            setRetryable(false);
            report({ stage: 'consent-error', code: 'unavailable' });
          }
        }
      })();
    }, RETRY_DELAYS_MS[retryCount.current]);
    return () => { active = false; clearTimeout(timer); };
  }, [failed, retryable, sdk, canStart, consentVerified, report]);

  const privacyChoices = async () => {
    if (!sdk) return;
    setSdk(null);
    setConsentVerified(false);
    setBannerStarted(false);
    setRetryable(false);
    setFailed(false);
    retryCount.current = 0;
    try {
      await sdk.AdsConsent.showPrivacyOptionsForm();
      const status = await sdk.AdsConsent.getConsentInfo();
      setPrivacyRequired(status.privacyOptionsRequirementStatus === 'REQUIRED');
      if (eligible && enabled && status.canRequestAds) {
        report({ stage: 'consent-ready', consent: 'permitted' });
        setConsentVerified(true);
        setSdk(sdk);
      } else report({ stage: 'consent-blocked', consent: 'blocked' });
    } catch {
      report({ stage: 'consent-error', code: 'unavailable' });
      setFailed(true);
    }
  };

  const Banner = bannerStarted ? sdk?.BannerAd : undefined;
  if (!eligible || !enabled || !unitId || (!Banner && !privacyRequired) || failed) return null;
  // Keep an already-started native view across a same-session home refresh.
  // Hidden views cannot display an ad while membership/sponsor checks are pending.
  const reveal = visible && consentVerified;
  return <View style={[styles.slot, !reveal && styles.hidden]} accessibilityLabel="Advertisement"
    accessibilityElementsHidden={!reveal} importantForAccessibility={reveal ? 'auto' : 'no-hide-descendants'}>
    {Banner ? <>
      <Text style={styles.label}>Advertisement</Text>
      <Banner
        unitId={unitId}
        size={sdk!.BannerAdSize.ANCHORED_ADAPTIVE_BANNER}
        width={width}
        requestOptions={REQUEST_OPTIONS}
        onAdLoaded={() => {
          retryCount.current = 0;
          report({ stage: 'banner-loaded' });
        }}
        onAdImpression={() => report({ stage: 'banner-impression' })}
        onAdFailedToLoad={(error) => {
          const code = safeAdErrorCode(error);
          report({ stage: /no[-_]?fill/i.test(code) ? 'banner-no-fill' : 'banner-error', code });
          setBannerStarted(false);
          setRetryable(retryableAdError(code));
          setFailed(true);
        }}
      />
    </> : null}
    {privacyRequired && sdk ? <Pressable
      accessibilityRole="button"
      accessibilityLabel="Ad privacy choices"
      onPress={() => void privacyChoices()}
      style={styles.privacyButton}
    ><Text style={styles.privacyText}>Ad privacy choices</Text></Pressable> : null}
  </View>;
}

const styles = themedStyles(StyleSheet.create({
  slot: { alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  hidden: { display: 'none' },
  label: { color: colors.muted, fontSize: 12 },
  privacyButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
  privacyText: { color: colors.accentDark, fontSize: 13, textDecorationLine: 'underline' },
}));
