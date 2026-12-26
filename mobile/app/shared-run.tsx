import { themedStyles, withAppTheme } from '@/src/appearance';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/src/components/Text';
import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';

import DraftRunScreen from './draft-run';
import {
  createDraftRunShare,
  loadDraftRun,
  loadSharedDraftRunInfo,
  startSharedDraftRun,
  submitDraftRunPick,
  type DraftRunState,
  type SharedDraftRunInfo,
} from '@/src/api/draftRun';
import { ApiError } from '@/src/api/client';
import { draftRunTitle } from '@/src/dailyShare';
import { ensureGuestSession } from '@/src/api/guest';
import { useAppResume } from '@/src/hooks/useAppResume';
import { createSharedRunRecovery, SharedRunIdentityChangedError } from '@/src/state/sharedRunRecovery';
import type { SharedRunSurface } from '@/src/state/sharedRunSurface';
import { readSession, subscribeSession, type MobileSession } from '@/src/storage/session';
import { readSharedRunContinuation, writeSharedRunContinuation } from '@/src/storage/sharedRun';
import { colors, spacing } from '@/src/theme';

type State =
  | { status: 'loading' }
  | { status: 'invite'; info: SharedDraftRunInfo; session: MobileSession }
  | { status: 'ready'; session: MobileSession; surface: SharedRunSurface; epoch: number }
  | { status: 'error'; message: string; title?: string };

function sameSession(left: MobileSession, right: MobileSession | null) {
  return Boolean(right
    && left.playerToken === right.playerToken
    && left.accountToken === right.accountToken
    && left.subjectId === right.subjectId
    && left.accountUser?.id === right.accountUser?.id);
}

function SharedRunGate({ shareId }: { shareId: string }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const stateRef = useRef<State>(state);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  const epoch = useRef(0);
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  const recovery = useMemo(() => createSharedRunRecovery({
    readSession,
    readContinuation: readSharedRunContinuation,
    writeContinuation: writeSharedRunContinuation,
    loadRun: loadDraftRun,
    startRun: (id, session) => startSharedDraftRun(session, id),
  }), []);

  const commit = useCallback((next: State) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const invalidate = useCallback(() => {
    generation.current += 1;
    epoch.current += 1;
    busyRef.current = false;
    setBusy(false);
    setMessage(null);
    commit({ status: 'loading' });
  }, [commit]);

  const makeSurface = useCallback((run: DraftRunState, session: MobileSession): SharedRunSurface => {
    const boundEpoch = epoch.current;
    const assertCurrent = async () => {
      if (!mounted.current || epoch.current !== boundEpoch) throw new SharedRunIdentityChangedError();
      const current = await readSession();
      if (!mounted.current || epoch.current !== boundEpoch) throw new SharedRunIdentityChangedError();
      if (!sameSession(session, current)) {
        invalidate();
        void reloadRef.current();
        throw new SharedRunIdentityChangedError();
      }
    };
    const checked = (value: DraftRunState) => {
      if (value.id !== run.id || value.day !== null) throw new Error('Couldn’t open this shared run. Open your friend’s link again.');
      return value;
    };
    return {
      initialRun: run,
      session,
      async loadRun() {
        await assertCurrent();
        const loaded = checked(await loadDraftRun(run.id, session));
        await assertCurrent();
        return loaded;
      },
      async submitPick(currentRun, cardId) {
        checked(currentRun);
        await assertCurrent();
        const updated = checked(await submitDraftRunPick(currentRun, cardId, session));
        await assertCurrent();
        return updated;
      },
      async createShare() {
        await assertCurrent();
        const result = await createDraftRunShare(run.id, session);
        await assertCurrent();
        return result;
      },
    };
  }, [invalidate]);

  const reload = useCallback(async () => {
    if (!shareId || busyRef.current) return;
    const request = ++generation.current;
    const isCurrent = () => mounted.current && request === generation.current;
    try {
      const session = await ensureGuestSession();
      if (!isCurrent()) return;
      const previous = stateRef.current;
      if ('session' in previous && sameSession(previous.session, session)) {
        // Focus/share-sheet returns must not recreate gameplay or reset feedback.
        if (previous.status === 'ready') { setMessage(null); return; }
      } else if ('session' in previous) {
        epoch.current += 1;
        commit({ status: 'loading' });
      }
      const run = await recovery.resume(shareId, session);
      if (!isCurrent()) return;
      if (run) {
        commit({ status: 'ready', session, surface: makeSurface(run, session), epoch: epoch.current });
        setMessage(null);
        return;
      }
      let info: SharedDraftRunInfo;
      try {
        info = await loadSharedDraftRunInfo(shareId, session);
      } catch (error: unknown) {
        // A link that is gone can't be retried. Same copy as the web.
        if (!(error instanceof ApiError) || ![404, 410].includes(error.status)) throw error;
        if (isCurrent()) commit({ status: 'error', title: 'This challenge is no longer available.',
          message: 'Ask your friend for a new challenge link. You can still play today’s Daily Runs.' });
        return;
      }
      if (!isCurrent()) return;
      const persisted = await readSession();
      if (!isCurrent()) return;
      if (!sameSession(session, persisted)) throw new SharedRunIdentityChangedError();
      if (info.id !== shareId) throw new Error('The invitation did not match this shared run.');
      commit({ status: 'invite', info, session });
      setMessage(null);
    } catch (error: unknown) {
      if (!isCurrent()) return;
      const detail = error instanceof Error ? error.message : 'This shared run is unavailable.';
      if (stateRef.current.status === 'ready') setMessage(detail);
      else commit({ status: 'error', message: detail });
    }
  }, [commit, makeSurface, recovery, shareId]);

  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeSession((next) => {
      // Account owns its explicit return destination so profile/verification
      // continuation can finish before navigating back to this invitation.
      const current = stateRef.current;
      if ('session' in current && sameSession(current.session, next)) return;
      invalidate();
      void reloadRef.current();
    });
    return () => {
      unsubscribe();
      mounted.current = false;
      generation.current += 1;
      epoch.current += 1;
    };
  }, [invalidate, shareId]);

  useFocusEffect(useCallback(() => {
    void reload();
    return () => {
      generation.current += 1;
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    };
  }, [reload]));
  useAppResume(reload);

  const accept = async () => {
    const invitation = stateRef.current;
    if (invitation.status !== 'invite' || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    const request = ++generation.current;
    try {
      const run = await recovery.start(shareId, invitation.session);
      if (!mounted.current || request !== generation.current) return;
      if (!run) throw new Error('The shared run could not be recovered.');
      commit({ status: 'ready', session: invitation.session, surface: makeSurface(run, invitation.session), epoch: epoch.current });
    } catch (error: unknown) {
      if (!mounted.current || request !== generation.current) return;
      if (error instanceof SharedRunIdentityChangedError) {
        invalidate();
        void reloadRef.current();
      } else setMessage(error instanceof Error ? error.message : 'This shared run could not be started.');
    } finally {
      if (mounted.current && request === generation.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  if (!shareId) return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.page}><Text accessibilityRole="alert" style={styles.title}>This challenge link is invalid.</Text><Text style={styles.body}>Check that you copied the full link, or ask your friend to send it again.</Text></View>
    </SafeAreaView>
  );

  if (state.status === 'ready') return (
    <View style={styles.safe}>
      {message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null}
      <DraftRunScreen key={state.epoch} shared={state.surface} />
    </View>
  );

  if (state.status === 'loading') return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.page}><ActivityIndicator /><Text style={styles.body}>Loading your run…</Text></View>
    </SafeAreaView>
  );

  if (state.status === 'error') return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.page}>
        <Text style={styles.title}>{state.title ?? 'Couldn’t load this shared run.'}</Text>
        <Text accessibilityRole="alert" style={styles.body}>{state.message}</Text>
        {state.title ? null : <Pressable accessibilityRole="button" onPress={() => void reload()} style={styles.button}>
          <Text style={styles.buttonText}>Try again</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" onPress={() => router.dismissTo('/')} style={styles.button}>
          <Text style={styles.buttonText}>Back to Dailies</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page}>
        <Text style={styles.eyebrow}>{`A friend’s ${draftRunTitle(state.info.environment)}`.toUpperCase()}</Text>
        <Text style={styles.title}>Can you beat their score?</Text>
        <Text style={styles.body}>{state.info.name} sent you {state.info.run_length} picks from trophy drafts. You’ll see the same packs and earlier picks.</Text>
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void accept()} style={[styles.button, styles.primary, busy && styles.disabled]}>
          <Text style={[styles.buttonText, styles.primaryText]}>{busy ? 'Loading your run…' : 'Play this run'}</Text>
        </Pressable>
        <Text style={styles.body}>This shared run is free to play. No account or Elite membership required.</Text>
        {state.info.scores.length ? <View style={styles.scores}>
          <Text style={styles.heading}>Players on this run</Text>
          {state.info.scores.map((entry, index) => <View key={`${index}:${entry.name}`} style={styles.row}>
            <Text style={styles.body}>{entry.name}</Text><Text style={styles.heading}>{entry.score}/100</Text>
          </View>)}
        </View> : null}
        {message ? <Text accessibilityRole="alert" style={styles.error}>{message}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function SharedRunScreen() {
  const params = useLocalSearchParams<{ shared?: string }>();
  const shareId = typeof params.shared === 'string' && /^[a-f0-9]{24}$/.test(params.shared) ? params.shared : '';
  return <SharedRunGate key={shareId || 'invalid'} shareId={shareId} />;
}

const styles = themedStyles(StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.page },
  page: { alignSelf: 'center', width: '100%', maxWidth: 760, padding: spacing.md, gap: spacing.md },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1.2 },
  title: { color: colors.ink, fontSize: 28, lineHeight: 34, fontWeight: '800' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 23, flexShrink: 1 },
  heading: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  scores: { gap: spacing.md, padding: spacing.md, backgroundColor: colors.surface },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  button: { minHeight: 50, padding: spacing.md, borderWidth: 1, borderColor: colors.accent, justifyContent: 'center', alignItems: 'center' },
  buttonText: { color: colors.accentDark, fontSize: 15, fontWeight: '800' },
  primary: { backgroundColor: colors.accent },
  primaryText: { color: '#ffffff' },
  disabled: { opacity: 0.5 },
  error: { color: colors.danger, fontSize: 14, lineHeight: 21 },
}));

export default withAppTheme(SharedRunScreen);
