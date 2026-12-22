import { themedStyles, withAppTheme, themeColor } from '@/src/appearance';
import { cardSizeLabel, useCardSizePreference } from '@/src/cardSize';
import { AdMobPrivacyChoices } from '@/src/components/AdMobPrivacyChoices';
import * as AppleAuthentication from 'expo-apple-authentication';
import { router, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Text } from '@/src/components/Text';
import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';
import { AboutLink } from '@/src/components/AboutLink';

import { ApiError } from '@/src/api/client';
import { config } from '@/src/config';
import {
  finishAppleSignIn,
  finishGoogleSignIn,
  finishNativeAppleSignIn,
  linkMobileAccount,
  requestMobilePasswordReset,
  requestMobileVerificationEmail,
  signInWithEmail,
  signOutMobileAccount,
  signUpWithEmail,
  startAppleSignIn,
  startGoogleSignIn,
  type MobileAuthResponse,
} from '@/src/api/account';
import { updateMobileProfile } from '@/src/api/career';
import { loadNativePatreonStatus, membershipSessionKey, type NativePatreonStatus } from '@/src/api/patreon';
import { resultsRequest } from '@/src/api/results';
import { isDailyEnvironment } from '@/src/api/draftRun';
import { ensureGuestSession } from '@/src/api/guest';
import { useAccountState } from '@/src/hooks/useAccountState';
import { colors, spacing } from '@/src/theme';

WebBrowser.maybeCompleteAuthSession();

type Mode = 'signin' | 'signup';
type PendingAction = 'report' | 'block' | undefined;

function authResult(value: unknown): value is MobileAuthResponse {
  return Boolean(
    value
    && typeof value === 'object'
    && 'session' in value
    && 'linked' in value,
  );
}

function unverified(error: unknown) {
  if (!(error instanceof ApiError) || !error.body || typeof error.body !== 'object') return false;
  return 'code' in error.body && error.body.code === 'EMAIL_NOT_VERIFIED';
}

function displayNameReasonMessage(reason?: string | null) {
  if (reason === 'name_not_allowed') return 'That display name is not allowed. Choose another to join Daily leaderboards.';
  if (reason === 'username_taken') return 'Choose a different display name. That one is already taken.';
  return null;
}

// One settings destination. iOS rows end in a chevron; Material-style rows are
// flat and show the current value on the right when one is useful.
function SettingsRow({ title, detail, value, onPress, danger = false, first = false }: {
  title: string; detail: string; value?: string; onPress: () => void; danger?: boolean; first?: boolean;
}) {
  const android = Platform.OS === 'android';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={value ? `${title}, ${value}` : title} accessibilityHint={detail}
      onPress={onPress} style={({ pressed }) => [styles.settingsRow, !first && styles.settingsRowDivider, pressed && styles.settingsRowPressed]}>
      <View style={styles.rowCopy}>
        <Text style={danger ? styles.dangerTitle : styles.rowTitle}>{title}</Text>
        <Text style={styles.fieldHelp}>{value && !android ? `${detail} · ${value}` : detail}</Text>
      </View>
      {android && value ? <Text style={styles.settingsValue}>{value}</Text> : null}
      {!android ? <Text style={[styles.rowArrow, danger && styles.dangerTitle]} accessible={false}>›</Text> : null}
    </Pressable>
  );
}

function AccountScreen() {
  const params = useLocalSearchParams<{
    validateDailyRunId?: string;
    environment?: string;
    returnTo?: string;
    shared?: string;
    creator?: string;
    profileKey?: string;
    pendingAction?: string;
    reportReason?: string;
    notice?: string;
    emailVerified?: string;
  }>();
  const validateDailyRunId = typeof params.validateDailyRunId === 'string'
    ? params.validateDailyRunId
    : undefined;
  const requestedEnvironment = typeof params.environment === 'string' ? params.environment : 'mixed';
  const returnEnvironment = requestedEnvironment === 'flashback' || isDailyEnvironment(requestedEnvironment) ? requestedEnvironment : 'mixed';
  const returnToPractice = params.returnTo === 'practice';
  const returnShared = params.returnTo === 'shared' && typeof params.shared === 'string' && /^[a-f0-9]{24}$/.test(params.shared) ? params.shared : null;
  const returnCreator = params.returnTo === 'creator' && typeof params.creator === 'string' && /^(?:[a-f0-9-]{36}|[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/.test(params.creator) ? params.creator : null;
  const returnSharedRecovery = params.returnTo === 'shared-recovery';
  const returnProfileKey = typeof params.profileKey === 'string' && /^[a-f0-9]{16}$/.test(params.profileKey)
    ? params.profileKey
    : null;
  const pendingAction: PendingAction = params.pendingAction === 'report' || params.pendingAction === 'block'
    ? params.pendingAction
    : undefined;
  const reportReason = typeof params.reportReason === 'string' ? params.reportReason : undefined;
  const routeNotice = typeof params.notice === 'string' ? params.notice : null;

  const {
    session,
    account,
    profile,
    busy,
    message,
    enrichmentWarning,
    setMessage,
    adoptSession,
    clearAccount,
  } = useAccountState({ loadProfile: true });
  const [membership, setMembership] = useState<{ owner: string; data: NativePatreonStatus | null } | null>(null);
  const membershipOwner = membershipSessionKey(session);
  useEffect(() => {
    let active = true;
    if (!session || !membershipOwner || !account) return;
    void loadNativePatreonStatus(session).then(data => {
      if (active) setMembership({ owner: membershipOwner, data });
    }).catch(() => { if (active) setMembership({ owner: membershipOwner, data: null }); });
    return () => { active = false; };
  }, [session, membershipOwner, account]);
  const access = membershipOwner && membership?.owner === membershipOwner ? membership.data : null;
  const membershipLabel = access
    ? access.account_capabilities.includes('custom_corpus') && access.account_capabilities.includes('unlimited_cube_practice') ? 'Elite'
      : !access.configured ? 'Status unavailable' : access.ad_free ? 'Supporter' : access.connected ? 'Patreon connected' : 'Free'
    : membership?.owner === membershipOwner ? 'Status unavailable' : 'Checking membership…';

  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [verificationPending, setVerificationPending] = useState(false);
  const [signinNeedsVerification, setSigninNeedsVerification] = useState(false);
  const [promptDisplayName, setPromptDisplayName] = useState(false);
  const [pendingClaimValidatedDaily, setPendingClaimValidatedDaily] = useState(false);
  const [readyInitialName, setReadyInitialName] = useState('');
  const [readyDisplayName, setReadyDisplayName] = useState('');
  const [readyError, setReadyError] = useState<string | null>(null);
  const [readyNameOptionalHint, setReadyNameOptionalHint] = useState(false);
  const [readyNewsChoice, setReadyNewsChoice] = useState<'on'|'off'|null>(null);
  const [readyWeeklyEmail, setReadyWeeklyEmail] = useState(false);
  const [readyNameSaved, setReadyNameSaved] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const verificationReturnHandled = useRef(false);

  const returnAfterAccount = useCallback((fallbackToCareer = false, validatedDailyScore = false) => {
    if (returnShared) {
      router.dismissTo({ pathname: '/shared-run', params: { shared: returnShared } });
      return;
    }
    if (returnCreator) {
      router.dismissTo({ pathname: '/creator-run', params: { creator: returnCreator } });
      return;
    }
    if (returnSharedRecovery) {
      router.dismissTo('/resume-shared-run');
      return;
    }
    if (validateDailyRunId) {
      router.dismissTo({
        pathname: '/draft-run',
        params: { environment: returnEnvironment, ...(validatedDailyScore?{confirmedScore:validateDailyRunId}:{}) },
      });
      return;
    }
    if (returnToPractice) {
      router.dismissTo('/practice');
      return;
    }
    if (returnProfileKey) {
      router.dismissTo({
        pathname: '/profile',
        params: {
          key: returnProfileKey,
          ...(pendingAction ? { pendingAction } : {}),
          ...(reportReason ? { reportReason } : {}),
        },
      });
      return;
    }
    if (fallbackToCareer) router.dismissTo('/career');
  }, [validateDailyRunId, returnEnvironment, returnToPractice, returnShared, returnCreator, returnSharedRecovery, returnProfileKey, pendingAction, reportReason]);

  const continueAfterDisplayNamePrompt = useCallback((validatedDailyScore = pendingClaimValidatedDaily) => {
    setPromptDisplayName(false);
    setPendingClaimValidatedDaily(false);
    returnAfterAccount(true, validatedDailyScore);
    return validatedDailyScore;
  }, [pendingClaimValidatedDaily, returnAfterAccount]);

  const finish = useCallback(async (next: Parameters<typeof adoptSession>[0], result: MobileAuthResponse) => {
    setPassword('');
    setSigninNeedsVerification(false);
    const newlyClaimed = result.linked.newlyClaimed === true;
    if (newlyClaimed) {
      const displayNameReason = result.linked.rankingIdentity?.reason;
      const initialDisplayName = displayNameReason === 'username_required' ? '' : (result.linked.displayName || '');
      setReadyInitialName(initialDisplayName);
      setReadyDisplayName(initialDisplayName);
      setReadyError(displayNameReasonMessage(displayNameReason));
      setReadyNameOptionalHint(displayNameReason === 'username_required');
      setPromptDisplayName(true);
      setReadyNewsChoice(null);
      setReadyWeeklyEmail(false);
      setReadyNameSaved(false);
      setPendingClaimValidatedDaily(Boolean(result.linked.validatedDailyScore));
      setMessage(null);
    } else {
      setMessage(result.linked.validatedDailyScore
        ? returnEnvironment === 'flashback' ? 'Score added to the Flashback leaderboard' : "Score added to today's leaderboard"
        : result.linked.rankingIdentity?.eligible === false
          ? 'Signed in. Choose an available display name in Profile before joining Daily leaderboards.'
          : 'Signed in to your Pack One account.');
    }
    await adoptSession(next);
    if (!newlyClaimed) {
      returnAfterAccount(true, Boolean(result.linked.validatedDailyScore));
    }
  }, [adoptSession, returnAfterAccount, returnEnvironment, setMessage]);

  const submitEmail = async () => {
    if (!session || actionBusy) return;
    setActionBusy(true);
    setMessage(null);
    setSigninNeedsVerification(false);
    try {
      if (mode === 'signin') {
        const next = await signInWithEmail(session, email.trim(), password, validateDailyRunId);
        await finish(next.session, next.result);
      } else {
        const next = await signUpWithEmail(session, email.trim(), password, validateDailyRunId);
        if (!next.session || !authResult(next.result)) {
          setVerificationPending(true);
        } else {
          await finish(next.session, next.result);
        }
      }
    } catch (error: unknown) {
      if (mode === 'signin' && unverified(error)) setSigninNeedsVerification(true);
      setMessage(error instanceof Error ? error.message : 'Account request failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const openGoogle = async () => {
    if (!session || actionBusy) return;
    setActionBusy(true);
    setMessage(null);
    try {
      const start = await startGoogleSignIn(session);
      const result = await WebBrowser.openAuthSessionAsync(start.url, 'packone://account');
      if (result.type !== 'success') {
        throw new Error(result.type === 'cancel' ? 'Google sign in was cancelled.' : 'Google sign in did not finish. Please try again.');
      }
      const callback = new URL(result.url);
      if (callback.searchParams.get('google') === 'error') throw new Error('Google sign in did not finish. Please try again.');
      const handoff = callback.searchParams.get('googleHandoff');
      if (!handoff) throw new Error('Google sign in did not finish. Please try again.');
      const next = await finishGoogleSignIn(session, handoff, validateDailyRunId);
      await finish(next.session, next.result);
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Google sign in failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const openApple = async () => {
    if (!session || actionBusy) return;
    setActionBusy(true);
    setMessage(null);
    try {
      const start = await startAppleSignIn(session);
      if (Platform.OS === 'ios') {
        if (!await AppleAuthentication.isAvailableAsync()) {
          throw new Error('Sign in with Apple is not available on this device.');
        }
        const credential = await AppleAuthentication.signInAsync({
          requestedScopes: [
            AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
            AppleAuthentication.AppleAuthenticationScope.EMAIL,
          ],
          state: start.flowToken,
          nonce: start.flowToken,
        });
        if (credential.state !== start.flowToken) throw new Error('Apple sign in could not be verified.');
        if (!credential.identityToken || !credential.authorizationCode) {
          throw new Error('Apple sign in did not return the required information.');
        }
        const next = await finishNativeAppleSignIn(session, {
          flowToken: start.flowToken,
          identityToken: credential.identityToken,
          authorizationCode: credential.authorizationCode,
          firstName: credential.fullName?.givenName ?? null,
          lastName: credential.fullName?.familyName ?? null,
        }, validateDailyRunId);
        await finish(next.session, next.result);
      } else {
        const result = await WebBrowser.openAuthSessionAsync(start.url, 'packone://account');
        if (result.type !== 'success') {
          throw new Error(result.type === 'cancel' ? 'Apple sign in was cancelled.' : 'Apple sign in did not finish. Please try again.');
        }
        const callback = new URL(result.url);
        if (callback.searchParams.get('apple') === 'error') {
          const code = callback.searchParams.get('appleErrorCode');
          throw new Error(code === 'APPLE_EXISTING_ACCOUNT_UNVERIFIED'
            ? 'An unverified Pack One account already uses this email. Reset its password from that inbox, then try Apple again.'
            : 'Apple sign in did not finish. Please try again.');
        }
        const handoff = callback.searchParams.get('appleHandoff');
        if (!handoff) throw new Error('Apple sign in did not finish. Please try again.');
        const next = await finishAppleSignIn(session, handoff, validateDailyRunId);
        await finish(next.session, next.result);
      }
    } catch (error: unknown) {
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
      setMessage(code === 'ERR_REQUEST_CANCELED'
        ? 'Apple sign in was cancelled.'
        : error instanceof Error ? error.message : 'Apple sign in failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const signOut = async () => {
    if (!session || actionBusy) return;
    setActionBusy(true);
    setMessage(null);
    try {
      await signOutMobileAccount(session);
      const fresh = await ensureGuestSession();
      clearAccount(fresh);
      setPromptDisplayName(false);
      setPendingClaimValidatedDaily(false);
      setMessage('Signed out.');
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Could not sign out.');
    } finally {
      setActionBusy(false);
    }
  };

  const forgotPassword = async () => {
    if (!session || actionBusy) return;
    if (!email.trim()) {
      setMessage('Enter your account email first.');
      return;
    }
    setActionBusy(true);
    setMessage(null);
    try {
      const result = await requestMobilePasswordReset(session, email.trim());
      setMessage(result.message);
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Couldn’t send a password reset link. Try again.');
    } finally {
      setActionBusy(false);
    }
  };

  const resendVerification = async () => {
    if (!session || actionBusy || !email.trim()) return;
    setActionBusy(true);
    setMessage(null);
    try {
      const result = await requestMobileVerificationEmail(session, email.trim());
      setMessage(result.message);
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Email verification is temporarily unavailable.');
    } finally {
      setActionBusy(false);
    }
  };

  // A saved display name still validates a pending Daily, whichever button finishes the step.
  const completeReady = async (nameSaved: boolean) => {
    let validatedDailyScore = pendingClaimValidatedDaily;
    if (session && validateDailyRunId && !validatedDailyScore && nameSaved) {
      const linked = await linkMobileAccount(session, validateDailyRunId);
      validatedDailyScore = Boolean(linked.validatedDailyScore);
    }
    continueAfterDisplayNamePrompt(validatedDailyScore);
  };

  const skipReady = async () => {
    if (actionBusy) return;
    setActionBusy(true);
    try { await completeReady(readyNameSaved); }
    catch (error: unknown) { setReadyError(error instanceof Error ? error.message : 'Could not continue. Try again.'); }
    finally { setActionBusy(false); }
  };

  // The display name and the email choices are independent: a name saves without
  // answering the email question, and an email failure never discards a saved name.
  const saveReadyDisplayName = async () => {
    if (!session?.accountToken || actionBusy) return;
    const nextName = readyDisplayName.trim();
    const nameChanged = nextName !== readyInitialName.trim();
    if (nameChanged && nextName.length < 2) {
      setReadyError('Display name must be 2-24 characters.');
      return;
    }
    // Announcements are saved only after an explicit Yes or No. Weekly results are a separate opt-in.
    const emailAction = readyNewsChoice
      ? 'signup:' + readyNewsChoice + ':' + (readyWeeklyEmail ? 'on' : 'off')
      : readyWeeklyEmail ? 'weekly:on' : null;
    setActionBusy(true);
    setReadyError(null);
    let nameSaved = readyNameSaved;
    try {
      if (nameChanged) {
        try {
          const updated = await updateMobileProfile(session, {
            displayName: nextName,
            acceptPublicIdentityTerms: true,
          });
          if (updated.player.username_owned === false) {
            setReadyError(updated.player.display_name_reason === 'name_not_allowed'
              ? 'That display name is not allowed. Choose another to join Daily leaderboards.'
              : 'Choose a different display name. That one is already taken.');
            return;
          }
        } catch (error: unknown) {
          setReadyError(error instanceof Error ? error.message : 'Could not save your display name. Try again.');
          return;
        }
        nameSaved = true;
        setReadyNameSaved(true);
        setReadyInitialName(nextName);
      }
      if (emailAction) {
        try {
          await resultsRequest(session, emailAction);
        } catch (error: unknown) {
          setReadyError((nameSaved ? 'Your display name is saved. ' : '') + 'Could not save your email choices'
            + (error instanceof Error && error.message ? ': ' + error.message : '.') + ' Try again, or skip for now.');
          return;
        }
      }
      await completeReady(nameSaved);
    } catch (error: unknown) {
      setReadyError(error instanceof Error ? error.message : 'Could not continue. Try again.');
    } finally {
      setActionBusy(false);
    }
  };

  useEffect(() => {
    if (params.emailVerified !== '1' || account || busy || verificationReturnHandled.current) return;
    verificationReturnHandled.current = true;
    void (async () => {
      await Promise.resolve();
      if (verificationPending && session && email.trim() && password) {
        setActionBusy(true);
        setMessage('Email verified. Finishing your account…');
        try {
          const next = await signInWithEmail(session, email.trim(), password, validateDailyRunId);
          await finish(next.session, next.result);
        } catch (error: unknown) {
          setVerificationPending(false);
          setMode('signin');
          setMessage(error instanceof Error
            ? `Email verified. ${error.message}`
            : 'Email verified. Sign in to finish setting up your account.');
        } finally {
          setActionBusy(false);
        }
        return;
      }
      setVerificationPending(false);
      setMode('signin');
      setMessage('Email verified. Sign in to finish setting up your account on this device.');
    })();
  }, [params.emailVerified, account, busy, verificationPending, session, email, password, validateDailyRunId, finish, setMessage]);

  const signedInLabel = profile?.player.display_name || 'Pack One player';
  const initial = (profile?.player.display_name || account?.user.email || 'P').trim().charAt(0).toUpperCase() || 'P';
  const { size: cardSize } = useCardSizePreference();
  const disabled = actionBusy || busy;

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        onLayout={() => {
          if (config.screenshots.fixtures) console.info('PACKONE_ACCOUNT_READY');
        }}
        contentContainerStyle={styles.page}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
      >
        {!account || promptDisplayName ? <Text style={styles.eyebrow}>PACK ONE ACCOUNT</Text> : null}

        {busy && !session ? <ActivityIndicator color={themeColor('accentDark')} /> : null}

        {account && promptDisplayName ? (
          <>
            <Text style={styles.title}>Your account is ready.</Text>
            <Text style={styles.body}>Your progress is saved across devices.</Text>
            <View style={styles.panel}>
              <Text style={styles.fieldLabel}>Display name</Text>
              <TextInput
                accessibilityLabel="Display name"
                autoCapitalize="words"
                autoComplete="nickname"
                maxLength={24}
                onChangeText={(value) => {
                  setReadyDisplayName(value);
                  if (value.trim() !== readyInitialName.trim()) setReadyError(null);
                }}
                placeholder="Display name"
                placeholderTextColor={themeColor('faint')}
                style={styles.input}
                value={readyDisplayName}
              />
              <Text style={styles.fieldHelp}>Shown on Daily leaderboards and your public profile.</Text>
              {readyNameOptionalHint ? (
                <Text style={styles.fieldHelp}>Optional. Choose a display name if you want to join Daily leaderboards.</Text>
              ) : null}
              <View style={styles.termsBox}>
                <Text style={styles.fieldHelp}>Display names and public profiles follow the Pack One Public Identity rules.</Text>
                <Pressable accessibilityRole="link" onPress={() => router.push('/terms')}>
                  <Text style={styles.linkText}>Public Identity rules</Text>
                </Pressable>
              </View>
              <View style={styles.newsChoices}>
                <Text style={styles.fieldLabel}>GET PACK ONE NEWS</Text>
                <Text style={styles.body}>Hear about new sets, features, events, and occasional offers.</Text>
                <Pressable accessibilityRole="radio" accessibilityLabel="Yes, send me Pack One news"
                  accessibilityState={{checked:readyNewsChoice==='on',disabled}} disabled={disabled}
                  style={styles.choiceRow} onPress={()=>{setReadyNewsChoice('on');setReadyError(null);}}>
                  <Text style={styles.choiceSymbol}>{readyNewsChoice==='on'?'◉':'◯'}</Text>
                  <Text style={styles.choiceText}>Yes, send me Pack One news</Text>
                </Pressable>
                <Pressable accessibilityRole="radio" accessibilityLabel="No thanks to Pack One news"
                  accessibilityState={{checked:readyNewsChoice==='off',disabled}} disabled={disabled}
                  style={styles.choiceRow} onPress={()=>{setReadyNewsChoice('off');setReadyError(null);}}>
                  <Text style={styles.choiceSymbol}>{readyNewsChoice==='off'?'◉':'◯'}</Text>
                  <Text style={styles.choiceText}>No thanks</Text>
                </Pressable>
                <Pressable accessibilityRole="checkbox" accessibilityState={{checked:readyWeeklyEmail,disabled}}
                  disabled={disabled} style={styles.choiceRow} onPress={()=>setReadyWeeklyEmail(v=>!v)}>
                  <Text style={styles.choiceSymbol}>{readyWeeklyEmail?'☑':'☐'}</Text>
                  <Text style={styles.choiceText}>Also email me Pack One Weekly (results and recap) and season standings</Text>
                </Pressable>
                <Text style={styles.fieldHelp}>Unsubscribe anytime.</Text>
              </View>
              {readyError ? <Text accessibilityRole="alert" style={styles.error}>{readyError}</Text> : null}
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void saveReadyDisplayName()}
                style={[styles.primaryButton, disabled && styles.disabled]}>
                {actionBusy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>Save and continue</Text>}
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Skip display name for now" disabled={disabled}
                onPress={() => void skipReady()} style={styles.textButton}>
                <Text style={styles.textButtonText}>Skip for now</Text>
              </Pressable>
            </View>
          </>
        ) : account ? (
          <>
            <View style={styles.identity}>
              <View style={styles.avatar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Text style={styles.avatarText}>{initial}</Text></View>
              <View style={styles.rowCopy}>
                <Text style={styles.panelTitle}>{signedInLabel}</Text>
                {account.user.email ? <Text style={styles.fieldHelp}>{account.user.email}</Text> : null}
              </View>
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void signOut()} style={styles.signOutButton}>
                <Text style={styles.signOutText}>Sign out</Text>
              </Pressable>
            </View>
            <View style={styles.settingsList}>
              <SettingsRow title="Profile" detail="Personalize your Pack One experience" onPress={() => router.push('/account-profile')} first />
              <SettingsRow title="Membership" detail={membershipLabel} onPress={() => router.push('/membership')} />
              <SettingsRow title="Email & privacy preferences" detail="Communications and visibility" onPress={() => router.push('/account-reminders')} />
              <SettingsRow title="Account & security" detail="Manage your account" onPress={() => router.push('/account-security')} />
              <SettingsRow title="About Pack One" detail="About, credits, privacy and terms" onPress={() => router.push('/about')} />
            </View>
          </>
        ) : verificationPending ? (
          <>
            <Text style={styles.title}>Check your email</Text>
            <View style={styles.panel}>
              <Text style={styles.body}>We sent a verification link to {email.trim()}. Open it to finish creating your Pack One account. Links expire after 15 minutes.</Text>
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void resendVerification()} style={styles.secondaryButton}>
                <Text style={styles.secondaryButtonText}>Send a new verification link</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => {
                setVerificationPending(false);
                setMode('signin');
                setMessage(null);
              }} style={styles.textButton}>
                <Text style={styles.textButtonText}>Back to sign in</Text>
              </Pressable>
            </View>
          </>
        ) : (
          <>
            <Text style={styles.title}>{mode === 'signup' ? 'Create your Pack One account.' : 'Sign in to Pack One.'}</Text>
            <Text style={styles.body}>
              {validateDailyRunId
                ? 'Sign in to save this Daily score to your Pack One career and add it to the leaderboard when eligible.'
                : 'Use the same Pack One account on the website and in the mobile apps.'}
            </Text>
            <View style={styles.panel}>
              {Platform.OS === 'ios' ? (
                <AppleAuthentication.AppleAuthenticationButton
                  buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
                  buttonType={mode === 'signup'
                    ? AppleAuthentication.AppleAuthenticationButtonType.SIGN_UP
                    : AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
                  cornerRadius={6}
                  onPress={() => void openApple()}
                  style={[styles.appleButton, disabled && styles.disabled]}
                />
              ) : (
                <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void openApple()} style={[styles.appleWebButton, disabled && styles.disabled]}>
                  <Text style={styles.appleWebButtonText}>{mode === 'signup' ? 'Create with Apple' : 'Sign in with Apple'}</Text>
                </Pressable>
              )}

              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void openGoogle()} style={[styles.googleButton, disabled && styles.disabled]}>
                <Text style={styles.googleButtonText}>{mode === 'signup' ? 'Create with Google' : 'Sign in with Google'}</Text>
              </Pressable>

              {mode === 'signup' ? (
                <View style={styles.termsBox}>
                  <Text style={styles.fieldHelp}>By creating an account, you agree to the Pack One Terms.</Text>
                  <Pressable accessibilityRole="link" onPress={() => router.push('/terms')}>
                    <Text style={styles.linkText}>Pack One Terms</Text>
                  </Pressable>
                </View>
              ) : null}

              <View style={styles.dividerRow}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>or</Text>
                <View style={styles.dividerLine} />
              </View>

              <View style={styles.modeRow}>
                <Pressable accessibilityRole="button" onPress={() => { setMode('signin'); setSigninNeedsVerification(false); }}
                  style={[styles.modeButton, mode === 'signin' && styles.modeButtonActive]}>
                  <Text style={[styles.modeText, mode === 'signin' && styles.modeTextActive]}>Sign in</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={() => { setMode('signup'); setSigninNeedsVerification(false); }}
                  style={[styles.modeButton, mode === 'signup' && styles.modeButtonActive]}>
                  <Text style={[styles.modeText, mode === 'signup' && styles.modeTextActive]}>Create account</Text>
                </Pressable>
              </View>

              <TextInput
                accessibilityLabel="Email"
                autoCapitalize="none"
                autoComplete="username"
                keyboardType="email-address"
                onChangeText={(value) => { setEmail(value); setSigninNeedsVerification(false); }}
                placeholder="Email"
                placeholderTextColor={themeColor('faint')}
                style={styles.input}
                textContentType={Platform.OS === 'ios' ? 'username' : undefined}
                value={email}
              />
              <TextInput
                accessibilityLabel="Password"
                autoCapitalize="none"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                onChangeText={setPassword}
                placeholder="Password"
                placeholderTextColor={themeColor('faint')}
                secureTextEntry
                style={styles.input}
                value={password}
              />
              <Pressable accessibilityRole="button" disabled={disabled || !email.trim() || !password}
                accessibilityLabel={mode === 'signin' ? 'Sign in with email' : 'Create account with email'}
                onPress={() => void submitEmail()}
                style={[styles.primaryButton, (disabled || !email.trim() || !password) && styles.disabled]}>
                {actionBusy ? <ActivityIndicator color="#fff" /> : (
                  <Text style={styles.primaryButtonText}>{mode === 'signin' ? 'Sign in' : 'Create account'}</Text>
                )}
              </Pressable>
              {mode === 'signin' ? (
                <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void forgotPassword()} style={styles.textButton}>
                  <Text style={styles.textButtonText}>Forgot password?</Text>
                </Pressable>
              ) : null}
              {signinNeedsVerification ? (
                <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void resendVerification()} style={styles.secondaryButton}>
                  <Text style={styles.secondaryButtonText}>Send a new verification link</Text>
                </Pressable>
              ) : null}
            </View>
          </>
        )}

        {message || routeNotice ? <Text accessibilityRole="alert" style={styles.message}>{message || routeNotice}</Text> : null}
        {enrichmentWarning ? <Text accessibilityRole="alert" style={styles.enrichmentWarning}>{enrichmentWarning}</Text> : null}
        {!account ? <View style={styles.settingsList}>
          <SettingsRow title="Appearance" detail="Card size" value={cardSizeLabel(cardSize)} onPress={() => router.push('/account-appearance')} first />
        </View> : null}
        {!account ? <AdMobPrivacyChoices /> : null}
        {account ? null : <AboutLink />}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = themedStyles(StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xxl, gap: spacing.md, alignSelf: 'center', width: '100%', maxWidth: 760 },
  eyebrow: { color: colors.accent, fontSize: 12, fontWeight: '800', letterSpacing: 0.8 },
  title: { color: colors.ink, fontSize: 30, lineHeight: 35, fontWeight: '800', letterSpacing: -0.8 },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  panel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md, gap: spacing.md },
  panelTitle: { color: colors.ink, fontSize: 17, fontWeight: '800' },
  appleButton: { width: '100%', height: 52 },
  appleWebButton: { minHeight: 52, backgroundColor: colors.appleBlack, alignItems: 'center', justifyContent: 'center' },
  appleWebButtonText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  googleButton: { minHeight: 52, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  googleButtonText: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dividerLine: { flex: 1, height: 1, backgroundColor: colors.line },
  dividerText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  modeRow: { flexDirection: 'row', borderBottomWidth: 1, borderColor: colors.line },
  modeButton: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  modeButtonActive: { borderBottomWidth: 3, borderColor: colors.accent },
  modeText: { color: colors.muted, fontSize: 14, fontWeight: '700' },
  modeTextActive: { color: colors.ink },
  input: {
    minHeight: 52,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    color: colors.ink,
    paddingHorizontal: spacing.md,
    fontSize: 16,
  },
  primaryButton: { minHeight: 52, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  secondaryButton: { minHeight: 48, borderWidth: 1, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  secondaryButtonText: { color: colors.accentDark, fontSize: 15, fontWeight: '800' },
  disabled: { opacity: 0.42 },
  message: { color: colors.accentDark, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  error: { color: colors.danger, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  enrichmentWarning: { color: colors.muted, fontSize: 13, lineHeight: 19, fontWeight: '700' },
  fieldLabel: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  fieldHelp: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  termsBox: { gap: spacing.sm },
  newsChoices: { gap: spacing.sm, borderTopWidth: 1, borderColor: colors.line, paddingTop: spacing.md },
  choiceRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  choiceSymbol: { color: colors.accent, fontSize: 22, width: 28 },
  choiceText: { flex: 1, color: colors.ink, fontSize: 15, lineHeight: 21 },
  linkText: { color: colors.accentDark, fontSize: 13, fontWeight: '700', textDecorationLine: 'underline' },
  textButton: { minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  textButtonText: { color: colors.accentDark, fontSize: 14, fontWeight: '800', textDecorationLine: 'underline' },
  row: { minHeight: 60, borderTopWidth: 1, borderColor: colors.line, paddingVertical: spacing.sm, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowCopy: { flex: 1, gap: 4 },
  rowTitle: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  rowArrow: { color: colors.muted, fontSize: 26, lineHeight: 30 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.surfaceSoft, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: colors.accentDark, fontSize: 20, fontWeight: '800' },
  identity: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md },
  signOutButton: { minHeight: 44, minWidth: 88, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.lineStrong },
  signOutText: { color: colors.accentDark, fontSize: 15, fontWeight: '800' },
  settingsList: { backgroundColor: colors.surface, borderWidth: Platform.OS === 'android' ? 0 : 1, borderColor: colors.line, borderRadius: Platform.OS === 'ios' ? 10 : 0, overflow: 'hidden' },
  settingsRow: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
  settingsRowDivider: { borderTopWidth: 1, borderColor: colors.line },
  settingsRowPressed: { backgroundColor: colors.surfaceSoft },
  settingsValue: { color: colors.muted, fontSize: 14, fontWeight: '600' },
  dangerList: { marginTop: spacing.xs, borderColor: colors.danger },
  dangerRow: { marginTop: spacing.sm },
  dangerTitle: { color: colors.danger, fontSize: 16, fontWeight: '800' },
}));

export default withAppTheme(AccountScreen);
