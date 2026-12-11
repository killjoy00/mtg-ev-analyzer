import { themedStyles, withAppTheme, themeColor } from '@/src/appearance';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Settings,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { Text } from '@/src/components/Text';

import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';

import {
  loadPracticeCapabilities,
} from '@/src/api/draftRun';
import { loadCurrentPracticeSet } from '@/src/api/catalog';
import { ensureGuestSession } from '@/src/api/guest';
import { readSession, subscribeSession } from '@/src/storage/session';
import { SharedRunRecovery } from '@/src/components/SharedRunRecovery';
import { useAppResume } from '@/src/hooks/useAppResume';
import { colors, spacing } from '@/src/theme';
import { config } from '@/src/config';

type PracticeState =
  | { status: 'loading' }
  | { status: 'signin-required' }
  | { status: 'ready'; capabilities: string[] }
  | { status: 'error'; message: string };

function PracticeScreen() {
  const params = useLocalSearchParams<{ screenshot?: string }>();
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const tablet = windowWidth >= 840 && fontScale <= 1.35;
  const screenshotFocusModes = config.screenshots.fixtures && (Settings?.get?.('packoneScreenshotScene') === 'acceptance:elite:practice' || params.screenshot === 'store');
  const [state, setState] = useState<PracticeState>({ status: 'loading' });
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [currentSet, setCurrentSet] = useState<string | null>(null);
  const generation = useRef(0);
  const owner = useRef('');
  const refresh = useCallback(async () => {
    const id = ++generation.current;
    setCurrentSet(null);
    void loadCurrentPracticeSet().then(name=>{if(id===generation.current)setCurrentSet(name);}).catch(()=>undefined);
    try {
      const session = await ensureGuestSession();
      if (id !== generation.current) return;
      const key = `${session.playerToken}:${session.accountToken ?? ''}`;
      if (key !== owner.current) {
        owner.current = key;
        setState({ status: 'loading' });
      }
      if (!session.accountToken) { setState({ status: 'signin-required' }); return; }
      const { capabilities } = await loadPracticeCapabilities(session);
      const current = await readSession();
      if (id !== generation.current || key !== `${current?.playerToken}:${current?.accountToken ?? ''}`) return;
      setState({ status: 'ready', capabilities });
      setRefreshError(null);
    } catch {
      if (id !== generation.current) return;
      const message = 'Couldn’t update practice. Try again.';
      setRefreshError(message);
      setState((current) => current.status === 'ready' ? current : { status: 'error', message });
    }
  }, []);
  useFocusEffect(useCallback(() => { void refresh(); return () => { generation.current += 1; }; }, [refresh]));
  useEffect(() => subscribeSession(() => {
    generation.current += 1;
    owner.current = '';
    setState({ status: 'loading' });
    setRefreshError(null);
    void refresh();
  }), [refresh]);
  useAppResume(refresh);
  const retry = refresh;

  if (state.status === 'loading') {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <ActivityIndicator color={themeColor('accentDark')} />
          <Text style={styles.centerBody}>Loading practice…</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (state.status === 'error') {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <Text style={styles.centerTitle}>Couldn&apos;t load practice.</Text>
          <Text style={styles.centerBody}>{state.message}</Text>
          <Pressable accessibilityRole="button" onPress={() => void retry()} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>Try again</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  // Guests see the same Practice page as the web (#1298): sign-in is the
  // primary action on the free card, and premium cards stay plainly locked.
  // Keep purchasing inside native Membership, never web checkout.
  const guest = state.status === 'signin-required';
  const capabilities = state.status === 'ready' ? state.capabilities : [];
  const regularUnlocked = capabilities.includes('unlimited_regular_practice');
  const cubeUnlocked = capabilities.includes('unlimited_cube_practice');
  const customUnlocked = capabilities.includes('custom_corpus');
  const elite = cubeUnlocked && customUnlocked;
  const upgradeAvailable=Platform?.OS==='ios'||(Platform?.OS==='android'&&config.googlePlayBilling?.enabled===true);
  const openMembership=()=>router.push('/membership');
  const signIn = () => router.push({ pathname: '/account', params: { returnTo: 'practice' } });

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={[styles.page, tablet && styles.tabletPage]}
        contentOffset={screenshotFocusModes && !tablet ? { x: 0, y: 150 } : undefined}>
        <View style={[styles.hero, tablet && styles.tabletHero]}>
          <Text style={[styles.title, tablet && styles.tabletTitle]}>Practice</Text>
          <Text style={[styles.body, tablet && styles.tabletBody]}>
            Play as many regular Draft Runs as you want with a free account. Elite adds custom set practice and unlimited Powered Cube runs.
          </Text>
        </View>

        {guest ? (
          <View style={[styles.optionCard, tablet && styles.tabletOptionCard]}>
            <Text style={styles.cardKicker}>FREE ACCOUNT</Text>
            <Text style={[styles.cardTitle, tablet && styles.tabletCardTitle]}>Regular Draft Run</Text>
            <Text style={[styles.body, tablet && styles.tabletBody]}>Unlimited eight-pick runs from real trophy drafts.</Text>
            <Pressable accessibilityRole="button" onPress={signIn} style={styles.primaryButton}>
              <Text style={styles.primaryButtonText}>Sign in to practice</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Start regular Draft Run practice"
            accessibilityState={{ disabled: !regularUnlocked }}
            disabled={!regularUnlocked}
            onPress={() => router.push({
              pathname: '/draft-run',
              params: { mode: 'practice', environment: 'mixed' },
            })}
            style={({ pressed }) => [
              styles.optionCard,
              tablet && styles.tabletOptionCard,
              !regularUnlocked && styles.lockedCard,
              pressed && regularUnlocked && styles.pressed,
            ]}
          >
            <Text style={styles.cardKicker}>FREE ACCOUNT</Text>
            <Text style={[styles.cardTitle, tablet && styles.tabletCardTitle]}>Regular Draft Run</Text>
            <Text style={[styles.body, tablet && styles.tabletBody]}>Unlimited eight-pick runs from real trophy drafts.</Text>
            <Text style={regularUnlocked ? styles.cardAction : styles.lockedText}>
              {regularUnlocked ? 'Start Draft Run →' : 'Sign in again'}
            </Text>
          </Pressable>
        )}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={cubeUnlocked?'Start Powered Cube practice':upgradeAvailable?'Upgrade to Elite for Powered Cube':'Powered Cube requires Elite'}
          accessibilityState={{ disabled: !cubeUnlocked && !upgradeAvailable }}
          disabled={!cubeUnlocked && !upgradeAvailable}
          onPress={() => cubeUnlocked ? router.push({
            pathname: '/draft-run',
            params: { mode: 'practice', environment: 'powered-cube' },
          }) : openMembership()}
          style={({ pressed }) => [
            styles.optionCard,
            !cubeUnlocked && styles.lockedCard,
            pressed && cubeUnlocked && styles.pressed,
          ]}
        >
          <Text style={styles.cardKicker}>PACK ONE ELITE</Text>
          <Text style={[styles.cardTitle, tablet && styles.tabletCardTitle]}>Powered Cube</Text>
          <Text style={[styles.body, tablet && styles.tabletBody]}>Unlimited Powered Cube practice.</Text>
          <Text style={cubeUnlocked ? styles.cardAction : styles.lockedText}>
            {cubeUnlocked ? 'Start Powered Cube →' : upgradeAvailable ? 'Upgrade to Elite' : 'Pack One Elite required'}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={customUnlocked?'Custom Practice: choose your sets':upgradeAvailable?'Upgrade to Elite for Custom Practice':'Custom Practice requires Elite'}
          accessibilityState={{ disabled: !customUnlocked && !upgradeAvailable }}
          disabled={!customUnlocked && !upgradeAvailable}
          onPress={() => customUnlocked ? router.push('/custom-practice') : openMembership()}
          style={({ pressed }) => [
            styles.optionCard,
            !customUnlocked && styles.lockedCard,
            pressed && customUnlocked && styles.pressed,
          ]}
        >
          <Text style={styles.cardKicker}>PACK ONE ELITE</Text>
          <Text style={[styles.cardTitle, tablet && styles.tabletCardTitle]}>Choose your sets</Text>
          <Text style={[styles.body, tablet && styles.tabletBody]}>Choose one set or mix several, then filter by rarity, pick, difficulty and more.</Text>
          {currentSet ? <Text style={styles.currentSet}>Now includes {currentSet}.</Text> : null}
          <Text style={customUnlocked || upgradeAvailable ? styles.cardAction : styles.lockedText}>
            {customUnlocked ? 'Choose your sets →' : upgradeAvailable ? 'Upgrade to Elite' : 'Pack One Elite required'}
          </Text>
        </Pressable>

        {guest ? null : <SharedRunRecovery />}
        {refreshError ? <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.note}><Text style={[styles.body, tablet && styles.tabletBody]}>{refreshError}</Text><Text style={styles.cardAction}>Retry</Text></Pressable> : null}
        <View style={styles.note}>
          <Text style={styles.noteTitle}>Membership</Text>
          <Text accessibilityRole="text" style={styles.body}>
            {guest
              ? 'Sign in for unlimited regular Draft Runs. Elite also lets you practice Cube and choose your sets.'
              : elite
                ? 'Elite is active.'
                : 'Your free account includes unlimited regular Draft Runs. Elite adds Cube and a choice of sets.'}
          </Text>
          <Pressable accessibilityRole="button" onPress={() => router.push('/membership')} style={styles.secondaryButton}><Text style={styles.cardAction}>Membership →</Text></Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = themedStyles(StyleSheet.create({
  secondaryButton: { minHeight: 48, justifyContent: 'center' },
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xxl, gap: 12, alignSelf: 'center', width: '100%', maxWidth: 860 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
  hero: { gap: spacing.xs },
  tabletPage: { maxWidth: 980, padding: spacing.lg, gap: spacing.md },
  tabletHero: { gap: spacing.sm, paddingVertical: spacing.sm },
  tabletTitle: { fontSize: 34, lineHeight: 40 },
  tabletBody: { fontSize: 16, lineHeight: 23 },
  tabletCardTitle: { fontSize: 26 },
  tabletOptionCard: { minHeight: 188, padding: spacing.lg, gap: spacing.md, justifyContent: 'center' },
  title: { color: colors.ink, fontSize: 30, lineHeight: 34, fontWeight: '800', letterSpacing: -0.7 },
  centerTitle: { color: colors.ink, fontSize: 30, lineHeight: 34, fontWeight: '800', textAlign: 'center' },
  body: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  centerBody: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  optionCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.md,
    gap: spacing.sm,
  },
  lockedCard: { opacity: 0.7 },
  pressed: { opacity: 0.78 },
  currentSet: { color: colors.accentDark, fontSize: 13, fontWeight: '700' },
  cardKicker: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  cardTitle: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  cardAction: { color: colors.accentDark, fontSize: 15, fontWeight: '800', marginTop: spacing.xs },
  lockedText: { color: colors.muted, fontSize: 14, fontWeight: '800', marginTop: spacing.xs },
  primaryButton: {
    minHeight: 48,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  disabled: { opacity: 0.42 },
  note: { borderTopWidth: 1, borderColor: colors.line, paddingTop: spacing.md, gap: spacing.xs },
  noteTitle: { color: colors.ink, fontSize: 15, fontWeight: '800' },
}));

export default withAppTheme(PracticeScreen);
