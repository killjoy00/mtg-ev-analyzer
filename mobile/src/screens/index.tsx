import { Inventory, useInventoryAnchors } from '@/src/components/Inventory';
import { themedStyles, withAppTheme } from '@/src/appearance';
import { ResultsPreferences } from '@/src/components/ResultsPreferences';
import { AdMobDailyBanner, type AdDiagnostic } from '@/src/components/AdMobDailyBanner';
import { DirectSponsor } from '@/src/components/DirectSponsor';
import { loadSponsors, presentingHome, type SponsorCreatives } from '@/src/api/sponsorships';
import { dailyHomePromotion } from '@/src/ads/placement';
import { getAdPrivacyRevision, subscribeAdPrivacyRevision } from '@/src/ads/privacyRevision';
import { isTestFlightEnvironment } from '@/src/ads/isTestFlight';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type TextLayoutEvent } from 'react-native';
import { Text } from '@/src/components/Text';
import { config } from '@/src/config';

import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';

import {
  loadDailyStatus,
  type DailyEnvironment,
  type DailyStatus,
  type PlayableDailyEnvironment,
} from '@/src/api/draftRun';
import { ensureGuestSession } from '@/src/api/guest';
import { loadNativePatreonStatus } from '@/src/api/patreon';
import { useNavigationSession } from '@/src/navigation/session';
import { readSession, subscribeSession, type MobileSession } from '@/src/storage/session';
import { pacificDay, dailyDate, dailyResetCue } from '@/src/dailyClock';
import { useAppResume } from '@/src/hooks/useAppResume';
import { tcgplayerMagicUrl } from '@/src/tcgplayer';
import { colors, spacing } from '@/src/theme';
import { DAILY_ENVIRONMENTS as dailyEnvironments, FLASHBACK_ENVIRONMENT, todayFlashback } from '@/src/dailyOrder';

const brandMarkImage = require('../../assets/images/header-mark.png');

function recordBrandLayout(label: string, event: LayoutChangeEvent) {
  if (config.screenshots.fixtures) console.info('PACKONE_BRAND', JSON.stringify({ label, ...event.nativeEvent.layout }));
}

// Preview-only evidence measures native glyph lines, not just React styles.
function recordHomeScoreLayout(environment: PlayableDailyEnvironment, part: string, event: LayoutChangeEvent) {
  if (config.screenshots.fixtures) console.info('PACKONE_HOME_SCORE', JSON.stringify({ environment, part, kind: 'layout', ...event.nativeEvent.layout }));
}
function recordHomeScoreText(environment: PlayableDailyEnvironment, part: string, event: TextLayoutEvent) {
  if (config.screenshots.fixtures) console.info('PACKONE_HOME_SCORE', JSON.stringify({ environment, part, kind: 'text', lines: event.nativeEvent.lines.map(({ x, y, width, height, text }) => ({ x, y, width, height, text })) }));
}

function Brand() {
  return (
    <View style={styles.brand} onLayout={event => recordBrandLayout('brand', event)}>
      <View accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.brandMark} onLayout={event => recordBrandLayout('mark', event)}>
        <Image source={brandMarkImage} contentFit="contain" style={styles.brandMarkImage} />
      </View>
      <Text style={styles.brandName} onLayout={event => recordBrandLayout('name', event)}>Pack One</Text>
    </View>
  );
}

function completed(status: DailyStatus | null, environment: PlayableDailyEnvironment) {
  if (!status) return false;
  return status.daily_history.some((row) => (
    row.date === status.day && row.mode === 'draft_run' && row.set_id === environment
  ));
}

// Website daily-home.mjs is the source of truth for Daily-home copy.
// Keep home-only titles separate from gameplay, profile, and leaderboard labels.
const HOME_DESCRIPTIONS: Record<DailyEnvironment, string> = { mixed: 'A mix of draft sets.', 'powered-cube': 'Picks from Arena Cube drafts.', latest: '' };
const HOME_TITLES: Record<DailyEnvironment, string> = { mixed: 'Draft Run', 'powered-cube': 'Powered Cube', latest: 'Latest Set' };

const AD_STATUS_LABELS: Record<AdDiagnostic['stage'], string> = {
  starting: 'Waiting for ad eligibility',
  'consent-checking': 'Checking Google consent',
  'consent-ready': 'Google consent allows an ad request',
  'consent-blocked': 'Google consent does not allow an ad request',
  'consent-error': 'Google consent could not be verified',
  'tracking-checked': 'Checking advertising setup',
  'tracking-error': 'Could not check iOS tracking preference',
  'sdk-initializing': 'Starting Google ads',
  'sdk-error': 'Google ads could not start',
  'banner-requested': 'Banner requested; waiting for Google',
  'banner-loaded': 'Banner loaded',
  'banner-impression': 'Google recorded an ad impression',
  'banner-no-fill': 'Google returned no ad for this request',
  'banner-error': 'Google could not load the banner',
};

function HomeScreen() {
  const accountState = useNavigationSession();
  const [status, setStatus] = useState<DailyStatus | null>(null);
  const sponsorViewport = useRef<ScrollView>(null);
  const [resolvedSponsorState, setSponsorState] = useState<{ session: MobileSession; creatives: SponsorCreatives } | null>(null);
  const [promotionAllowed, setPromotionAllowed] = useState<boolean | null>(null);
  const [promotionPending, setPromotionPending] = useState(true);
  const sponsorState = promotionPending ? null : resolvedSponsorState;
  const adPrivacy = useSyncExternalStore(subscribeAdPrivacyRevision, getAdPrivacyRevision, getAdPrivacyRevision);
  const inventory = useInventoryAnchors();
  const [homeFocused, setHomeFocused] = useState(false);
  const [foreground, setForeground] = useState(() => !AppState?.currentState || AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState?.addEventListener('change', state => setForeground(state === 'active'));
    return () => subscription?.remove();
  }, []);
  const adSlot = useRef<{ y: number; height: number } | null>(null);
  const viewport = useRef({ offset: 0, height: 0 });
  const [slotVisible, setSlotVisible] = useState(false);
  const [adWidth, setAdWidth] = useState(0);
  const syncAdViewport = useCallback(() => {
    const slot = adSlot.current;
    const { offset, height } = viewport.current;
    setSlotVisible(Boolean(slot && height > 0 && slot.y < offset + height && slot.y + Math.max(slot.height, 1) > offset));
  }, []);
  const onAdSlotLayout = useCallback((event: LayoutChangeEvent) => {
    const { y, height, width } = event.nativeEvent.layout;
    adSlot.current = { y, height };
    setAdWidth(Math.max(0, Math.floor(width)));
    syncAdViewport();
  }, [syncAdViewport]);
  const onHomeLayout = useCallback((event: LayoutChangeEvent) => {
    viewport.current.height = event.nativeEvent.layout.height;
    syncAdViewport();
  }, [syncAdViewport]);
  const onHomeScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    viewport.current = { offset: event.nativeEvent.contentOffset.y, height: event.nativeEvent.layoutMeasurement.height };
    syncAdViewport();
  }, [syncAdViewport]);
  const [promotionError, setPromotionError] = useState<string | null>(null);
  const [adStatusOpen, setAdStatusOpen] = useState(false);
  const [showAdDiagnostics, setShowAdDiagnostics] = useState(false);
  const [adDiagnostic, setAdDiagnostic] = useState<AdDiagnostic>({ stage: 'starting' });
  const onAdStatus = useCallback((event: AdDiagnostic) => setAdDiagnostic(previous => ({ ...previous, code: undefined, ...event })), []);
  useEffect(() => {
    if (Platform?.OS !== 'ios' || config.screenshots?.fixtures) return;
    let active = true;
    void isTestFlightEnvironment().then(allowed => { if (active) setShowAdDiagnostics(allowed); });
    return () => { active = false; };
  }, []);
  const [phase, setPhase] = useState<'checking' | 'ready' | 'unavailable'>('checking');
  const [now, setNow] = useState(() => new Date());
  const [claimed, setClaimed] = useState(false);
  const statusRef = useRef<DailyStatus | null>(null);
  const owner = useRef('');
  const requestId = useRef(0);
  const identity = (session: MobileSession | null) => session ? `${session.playerToken}:${session.accountToken ?? ''}` : '';

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    const day = pacificDay();
    setNow(new Date());
    setPhase('checking');
    // Keep the already-authorized native view mounted, but hide it until
    // both membership and sponsor inventory have been freshly verified.
    setPromotionPending(true);
    try {
      const session = await ensureGuestSession();
      if (id !== requestId.current) return;
      const key = identity(session);
      if (owner.current !== key || statusRef.current?.day !== day) {
        statusRef.current = null;
        setStatus(null);
      }
      if (owner.current !== key) {
        setPromotionAllowed(null);
        setSponsorState(null);
        setAdDiagnostic({ stage: 'starting' });
      }
      owner.current = key;
      setClaimed(Boolean(session.accountToken));
      const isCurrent = async () => {
        const current = await readSession();
        return id === requestId.current && identity(current) === key && day === pacificDay();
      };

      // Resolve ads separately so their requests never delay Daily progress.
      void Promise.allSettled([
        session.accountToken
          ? loadNativePatreonStatus(session).then((membership) => membership.ads_allowed === true && !membership.ad_free
            && !['custom_corpus', 'unlimited_cube_practice'].every(cap => membership.account_capabilities?.includes(cap)))
          : Promise.resolve(true),
        loadSponsors(session, 'home'),
      ]).then(async ([promotionResult, sponsorResult]) => {
        if (!await isCurrent()) return;
        const allowed = promotionResult.status === 'fulfilled' && promotionResult.value === true;
        setPromotionAllowed(allowed);
        // A failed sponsor lookup is unknown inventory, not an empty slot.
        setSponsorState(allowed && sponsorResult.status === 'fulfilled' ? { session, creatives: sponsorResult.value } : null);
        setPromotionPending(false);
      }).catch(() => {
        if (id !== requestId.current) return;
        setPromotionAllowed(null);
        setSponsorState(null);
        setPromotionPending(false);
      });

      const daily = await loadDailyStatus(session).catch(() => null);
      if (!await isCurrent()) return;
      if (daily?.day === day) {
        statusRef.current = daily;
        setStatus(daily);
        setPhase('ready');
      } else setPhase('unavailable');
    } catch {
      if (id !== requestId.current) return;
      setPhase('unavailable');
      setPromotionAllowed(null);
      setSponsorState(null);
      setPromotionPending(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    setHomeFocused(true);
    void refresh();
    return () => { requestId.current += 1; setHomeFocused(false); setPromotionPending(true); };
  }, [refresh]));
  useEffect(() => subscribeSession(() => {
    requestId.current += 1;
    owner.current = '';
    statusRef.current = null;
    setStatus(null);
    setPromotionAllowed(null); setSponsorState(null); setPromotionPending(true);
    setPromotionError(null);
    setAdDiagnostic({ stage: 'starting' });
    void refresh();
  }), [refresh]);
  useAppResume(refresh);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
      if (statusRef.current?.day !== pacificDay()) void refresh();
    }, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const currentStatus = status?.day === pacificDay(now) ? status : null;
  // daily-home.mjs: the Flashback Draft is a fourth card, title only, on its
  // scheduled days. Progress and handoffs count the three standing Dailies.
  const flashbackToday = phase === 'ready' ? todayFlashback(currentStatus) : null;
  // Keep the display order and numbering fixed even after a Daily is completed.
  const dailies: PlayableDailyEnvironment[] = flashbackToday ? [...dailyEnvironments, FLASHBACK_ENVIRONMENT] : [...dailyEnvironments];
  const completedCount = currentStatus ? dailyEnvironments.filter((environment) => completed(currentStatus, environment)).length : null;
  const showHomeStatus = phase === 'ready' && claimed && Boolean(currentStatus?.player?.claimed) && completedCount === 3;
  const rankingReason = currentStatus?.ranking_identity?.reason;
  const openPromotion = async () => {
    setPromotionError(null);
    try {
      await Linking.openURL(tcgplayerMagicUrl());
    } catch {
      setPromotionError('Could not open TCGplayer. Try the affiliate link again.');
    }
  };
  const displayNameAttention = ['username_taken', 'username_required', 'name_not_allowed'].includes(rankingReason || '');
  const nativeAdMobEnabled = Platform?.OS === 'ios' ? config.adMob?.iosEnabled === true : config.adMob?.androidEnabled === true;
  const homeSponsor = sponsorState?.creatives.home_banner;
  const presentingSponsor = sponsorState ? presentingHome(sponsorState.creatives) : undefined;
  const promotion = dailyHomePromotion(promotionAllowed, nativeAdMobEnabled,
    Platform?.OS === 'ios' ? 'ios' : 'android',
    resolvedSponsorState ? Boolean(resolvedSponsorState.creatives.home_banner) : null);
  const promotionVisible = homeFocused && foreground && !promotionPending;
  useEffect(() => {
    if (promotion === 'admob') return;
    adSlot.current = null;
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      setSlotVisible(false);
      setAdWidth(0);
    });
    return () => { active = false; };
  }, [promotion]);

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView ref={sponsorViewport} contentContainerStyle={styles.page} onLayout={onHomeLayout} onScroll={onHomeScroll} scrollEventThrottle={100}>
        <ResultsPreferences />
        <View onLayout={event => recordBrandLayout('row', event)} style={styles.brandRow}><Brand /></View>

        <View style={styles.hero}>
          <Text style={styles.title}>Eight picks. What would you take?</Text>
          <Text style={styles.lede}>
            Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took.
          </Text>
        </View>

        {accountState.message ? <Pressable accessibilityRole="button" onPress={() => void accountState.refresh()} style={styles.warning}>
          <Text style={styles.warningBody}>{accountState.message}</Text><Text style={styles.cardAction}>Try again</Text>
        </Pressable> : accountState.status === 'checking' ? <Text style={styles.statusText}>Checking account…</Text> : null}
        {phase === 'unavailable' ? <View style={styles.warning}>
          <Text accessibilityRole="alert" style={styles.warningBody}>Couldn’t load your progress. You can still resume your Daily.</Text>
          <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.helpLink}><Text style={styles.cardAction}>Retry</Text></Pressable>
        </View> : null}

        {displayNameAttention ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/account-profile')}
            style={styles.warning}
          >
            <Text style={styles.warningTitle}>
              {rankingReason === 'name_not_allowed'
                ? 'That display name is not allowed. Choose another to join Daily leaderboards.'
                : rankingReason === 'username_taken'
                  ? 'Choose a different display name. That one is already taken.'
                  : 'Choose a display name to join the leaderboard.'}
            </Text>
            <Text style={styles.warningBody}>
              Your Daily scores need a unique display name to appear on the leaderboard.
            </Text>
            <Text style={styles.cardAction}>Change display name</Text>
          </Pressable>
        ) : null}

        <View style={styles.dailySection}>
          <View style={styles.dailyHeading}>
            <Inventory surface="home" nodes={inventory.nodes}/>
            <View ref={inventory.anchor("presenting_home")} collapsable={false} style={styles.dailyDateCredit}>
              <Text style={styles.today}>{dailyDate(pacificDay(now))} Dailies</Text>
              {sponsorState && presentingSponsor ? <DirectSponsor key={presentingSponsor.view_id} creative={presentingSponsor} session={sponsorState.session} viewport={sponsorViewport}/> : null}
            </View>
            {showHomeStatus ? <View style={styles.dailyCue}>
              <Text style={styles.resetCue}>{dailyResetCue(now)}</Text>
              {currentStatus && currentStatus.daily_streak > 0
                ? <Text style={styles.statusText}>{currentStatus.daily_streak}-day streak</Text> : null}
            </View> : null}
          </View>
          {dailies.map((environment, index) => {
            const verifiedName = typeof currentStatus?.latest_daily_set_name === 'string' ? currentStatus.latest_daily_set_name.trim() : '';
            const latestName = verifiedName.toLowerCase() === 'latest set' ? '' : verifiedName;
            const flashbackCard = environment === FLASHBACK_ENVIRONMENT;
            const title = environment === FLASHBACK_ENVIRONMENT ? flashbackToday?.title ?? '' : HOME_TITLES[environment];
            const description = environment === FLASHBACK_ENVIRONMENT ? '' : environment === 'latest' ? latestName : HOME_DESCRIPTIONS[environment];
            const formatSponsor = flashbackCard ? undefined : sponsorState?.creatives['format_home:'+environment];
            const isComplete = completed(currentStatus, environment);
            const result = currentStatus?.daily_history.find((row) => row.date === currentStatus.day && row.mode === 'draft_run' && row.set_id === environment);
            const startHere = currentStatus && !claimed && completedCount === 0 && environment === 'mixed';
            return (
              <View
                key={environment}
                ref={flashbackCard ? undefined : inventory.anchor('format_home:'+environment)} collapsable={false}
                style={[
                  index === 0 && !isComplete ? styles.primaryCard : styles.dailyCard,
                  environment === 'powered-cube' && styles.cubeAccent,
                  environment === 'latest' && styles.latestAccent,
                  isComplete && styles.completeCard,
                ]}
              >
                <View style={styles.dailyCardContent}>
                  <Text style={[styles.cardIndex, environment === 'powered-cube' && styles.cardIndexCube, environment === 'latest' && styles.cardIndexLatest]}>
                    {String(index + 1).padStart(2, '0')}
                  </Text>
                  <View style={styles.dailyCardCopy}>
                    {startHere ? <Text style={styles.cardKicker}>START HERE</Text> : null}
                    <Text style={styles.dailyTitle}>{title}</Text>
                    {isComplete ? (
                      <View style={styles.completionMeta} onLayout={event => recordHomeScoreLayout(environment, 'meta', event)}>
                        <Text style={[styles.cardBody, styles.completionLabel]}>
                          {`${environment === 'latest' && latestName ? `${latestName} · ` : ''}Complete${result?.score != null ? ' ·' : ''}`}
                        </Text>
                        {result?.score != null ? (
                          <View style={styles.completionScore} onLayout={event => recordHomeScoreLayout(environment, 'group', event)}>
                            <Text style={styles.dailyScore}
                              onLayout={event => recordHomeScoreLayout(environment, 'number', event)}
                              onTextLayout={event => recordHomeScoreText(environment, 'number', event)}>{result.score}</Text>
                            <Text style={styles.cardBody}
                              onLayout={event => recordHomeScoreLayout(environment, 'suffix', event)}
                              onTextLayout={event => recordHomeScoreText(environment, 'suffix', event)}>/100</Text>
                          </View>
                        ) : null}
                      </View>
                    ) : description ? <Text style={styles.cardBody}>{description}</Text> : null}
                    {startHere ? <Text style={styles.statusText}>Free · No account required</Text> : null}
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${isComplete ? 'View result for' : 'Play'} ${flashbackCard ? title : `Daily ${title}`}`}
                    onPress={() => router.push({ pathname: '/draft-run', params: { environment } })}
                    style={({ pressed }) => [
                      isComplete ? styles.secondaryButton : styles.primaryButton,
                      styles.dailyButton,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={isComplete ? styles.secondaryButtonText : styles.primaryButtonText}
                      onLayout={isComplete && config.screenshots.fixtures ? event => recordHomeScoreLayout(environment, 'action', event) : undefined}
                      onTextLayout={isComplete && config.screenshots.fixtures ? event => recordHomeScoreText(environment, 'action', event) : undefined}>
                      {isComplete ? 'View result' : 'Play'}
                    </Text>
                  </Pressable>
                </View>
                {sponsorState && formatSponsor ? <DirectSponsor key={formatSponsor.view_id} creative={formatSponsor} session={sponsorState.session} viewport={sponsorViewport} compact /> : null}
              </View>
            );
          })}
        </View>

        {completedCount === 3 ? (
          <View style={styles.practiceHandoff}>
            <Text style={styles.cardKicker}>DAILIES COMPLETE</Text>
            <Text style={styles.utilityTitle}>Practice</Text>
            <Text style={styles.cardBody}>
              {claimed
                ? 'Play unlimited regular Draft Runs. With Elite, practice Powered Cube or choose your own sets.'
                : 'A free account lets you play unlimited regular Draft Runs.'}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push(claimed ? '/practice' : '/account')}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>{claimed ? 'Go to Practice' : 'Create a free account'}</Text>
            </Pressable>
          </View>
        ) : null}

        {homeSponsor && sponsorState ? (
          <View ref={inventory.anchor('home_banner')} collapsable={false}>
            <DirectSponsor key={homeSponsor.view_id} creative={homeSponsor} session={sponsorState.session} viewport={sponsorViewport} />
          </View>
        ) : null}
        {promotion === 'admob' ? (
          <View ref={inventory.anchor('home_banner')} onLayout={onAdSlotLayout} collapsable={false}>
            <AdMobDailyBanner key={adPrivacy.revision} eligible={promotionAllowed === true} visible={promotionVisible && !adPrivacy.changing}
              slotVisible={slotVisible} width={adWidth} onStatus={onAdStatus} />
          </View>
        ) : null}
        {promotion === 'affiliate' && promotionVisible ? (
          <View ref={inventory.anchor('home_banner')} collapsable={false} style={styles.affiliatePromo}>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="Shop Magic on TCGplayer, affiliate link"
              onPress={() => void openPromotion()}
              style={({ pressed }) => [styles.affiliateLink, pressed && styles.pressed]}
            >
              <Image
                source="https://packone.pro/assets/tcgplayer-logo-primary-stroke.webp"
                style={styles.affiliateLogo}
                contentFit="contain"
                accessibilityLabel="TCGplayer"
              />
              <View style={styles.affiliateCopy}>
                <Text style={styles.affiliateTitle}>Shop Magic on TCGplayer</Text>
                <Text style={styles.affiliateDetail}>Singles, sealed product, and more</Text>
              </View>
              <Text style={styles.affiliateAction}>Shop TCGplayer →</Text>
            </Pressable>
            <Text style={styles.affiliateDisclosure}>Affiliate link. Pack One may earn a commission from purchases.</Text>
            {promotionError ? <Text accessibilityRole="alert" style={styles.promotionError}>{promotionError}</Text> : null}
          </View>
        ) : null}

        {showAdDiagnostics && Platform?.OS === 'ios' && !config.screenshots?.fixtures ? (
          <View style={styles.adSupport}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Check ad status"
              accessibilityState={{ expanded: adStatusOpen }}
              onPress={() => setAdStatusOpen(open => !open)}
              style={styles.adStatusButton}
            >
              <Text style={styles.adStatusLink}>Check ad status</Text>
            </Pressable>
            {adStatusOpen ? <View style={styles.adStatusDetails}>
              <Text style={styles.statusText}>Ad configuration: {nativeAdMobEnabled ? 'enabled' : 'unavailable'}</Text>
              <Text style={styles.statusText}>Account eligibility: {promotionAllowed === null ? 'checking' : promotionAllowed ? 'allowed' : 'not allowed or unavailable'}</Text>
              {promotionAllowed === true && nativeAdMobEnabled ? <>
                <Text style={styles.statusText}>Google: {AD_STATUS_LABELS[adDiagnostic.stage]}</Text>
                {adDiagnostic.consent ? <Text style={styles.statusText}>Consent: {adDiagnostic.consent}</Text> : null}
                {adDiagnostic.tracking ? <Text style={styles.statusText}>iOS tracking: {adDiagnostic.tracking}</Text> : null}
                {adDiagnostic.code ? <Text style={styles.statusText}>Error code: {adDiagnostic.code}</Text> : null}
              </> : null}
              <Text style={styles.statusText}>No personal details or consent strings are shown.</Text>
            </View> : null}
          </View>
        ) : null}

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = themedStyles(StyleSheet.create({
  brandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  helpLink: { minHeight: 44, justifyContent: 'center' },
  dailyHeading: { borderTopWidth: 2, borderBottomWidth: 1, borderColor: colors.lineStrong, paddingVertical: spacing.sm, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.md, rowGap: spacing.xs },
  dailyDateCredit: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, maxWidth: '100%', flexShrink: 1 },
  dailyCue: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  statusText: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xxl, gap: 9, alignSelf: 'center', width: '100%', maxWidth: 860 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1, minWidth: 0, maxWidth: '100%' },
  brandMark: {
    width: 30,
    height: 32,
    flexShrink: 0,
  },
  brandMarkImage: { width: 30, height: 32 },
  brandName: { color: colors.ink, fontSize: 22, fontWeight: '600', letterSpacing: 0.2, flexShrink: 1, minWidth: 0 },
  removedBrandSub: { color: colors.muted, fontSize: 9, fontWeight: '800', letterSpacing: 1.2, marginTop: 2 },
  hero: { gap: spacing.xs },
  title: { color: colors.ink, fontSize: 30, lineHeight: 33, fontWeight: '800', letterSpacing: -0.8 },
  lede: { color: colors.muted, fontSize: 14, lineHeight: 20, maxWidth: 640 },
  today: { color: colors.muted, fontSize: 13, fontWeight: '800' },
  dailySection: { gap: 0 },
  dailyCardContent: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' },
  dailyCardCopy: { flex: 1, minWidth: 108, gap: 2 },
  // Let the action wrap below the score as one unit before wrapping its label.
  dailyButton: { minWidth: 112, maxWidth: '100%', flexShrink: 0, alignSelf: 'center', paddingHorizontal: 8 },
  cardIndex: { minWidth: 26, flexShrink: 0, color: colors.accentDark, fontSize: 24, fontWeight: '700' },
  cardIndexCube: { color: colors.cube },
  cardIndexLatest: { color: colors.latest },
  cubeAccent: { borderLeftColor: colors.cube },
  latestAccent: { borderLeftColor: colors.latest },
  primaryCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderTopWidth: 3,
    borderLeftWidth: 3,
    borderColor: colors.line,
    borderTopColor: colors.accent,
    borderLeftColor: colors.accent,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    gap: spacing.xs,
  },
  dailyCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderLeftWidth: 3,
    borderColor: colors.line,
    borderLeftColor: colors.accent,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    gap: spacing.xs,
  },
  completeCard: { backgroundColor: colors.surfaceSoft, borderLeftColor: colors.lineStrong },
  cardHeading: { flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  pressed: { opacity: 0.78 },
  warning: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderLeftWidth: 4,
    borderColor: colors.accent,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  warningTitle: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  warningBody: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  practiceHandoff: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderTopWidth: 3,
    borderColor: colors.line,
    borderTopColor: colors.accent,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  resetCue: { color: colors.accentDark, fontSize: 13, fontWeight: '800', flexShrink: 1 },
  affiliatePromo: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md, gap: spacing.xs },
  affiliateLink: { minHeight: 72, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md },
  affiliateLogo: { width: 92, height: 42 },
  affiliateCopy: { flex: 1, minWidth: 150, gap: 2 },
  affiliateTitle: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  affiliateDetail: { color: colors.muted, fontSize: 12 },
  affiliateAction: { color: colors.accentDark, fontSize: 12, fontWeight: '800' },
  affiliateDisclosure: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  promotionError: { color: colors.danger, fontSize: 12, lineHeight: 17 },
  adSupport: { paddingTop: spacing.sm, paddingBottom: spacing.lg },
  adStatusButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  adStatusLink: { color: colors.muted, fontSize: 13, textDecorationLine: 'underline' },
  adStatusDetails: { padding: spacing.md, gap: spacing.sm, backgroundColor: colors.surfaceSoft, borderRadius: 6 },
  utilityCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  utilityTitle: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  cardKicker: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 0.8, flexShrink: 1 },
  // Measure the score in its own native text layout. A larger Barlow glyph
  // nested in the body font's fixed line height clips on iOS.
  completionMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 4 },
  completionLabel: { flexShrink: 1, maxWidth: '100%' },
  completionScore: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', maxWidth: '100%' },
  dailyScore: { color: colors.ink, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  dailyTitle: { color: colors.ink, fontSize: 21, fontWeight: '800' },
  cardBody: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  cardAction: { color: colors.accentDark, fontSize: 15, fontWeight: '800', marginTop: spacing.sm },
  primaryButton: {
    minHeight: 48,
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: { color: '#fff', fontSize: 15, lineHeight: 21, fontWeight: '800', textAlign: 'center' },
  secondaryButton: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.accent,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: { alignSelf: 'stretch', flexShrink: 0, color: colors.accentDark, fontSize: 15, fontWeight: '800', textAlign: 'center' },
}));

export default withAppTheme(HomeScreen);
