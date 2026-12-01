import { themedStyles, withAppTheme, themeColor } from '@/src/appearance';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { Text } from '@/src/components/Text';
import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';

import {
  deleteMobileAccount,
  finishAppleDeletion,
  startAppleDeletionVerification,
  startDeletionVerification,
} from '@/src/api/account';
import { loadNativeAppleSubscriptionStatus } from '@/src/api/apple-subscriptions';
import { ensureGuestSession } from '@/src/api/guest';
import { useAccountState } from '@/src/hooks/useAccountState';
import { openAppleSubscriptionManagement } from '@/src/iap/apple-store';
import { colors, spacing } from '@/src/theme';

const billingProvider = Platform.OS === 'ios' ? 'Apple or Patreon' : Platform.OS === 'android' ? 'Google Play or Patreon' : 'your subscription provider';
const BILLING_WARNING = `Deleting your Pack One account does not cancel subscriptions. Manage or cancel billing through ${billingProvider}. If you subscribed elsewhere, use your original subscription provider or contact support.`;

function AccountDeleteScreen() {
  const { session, account, busy, message: loadMessage, refresh, clearAccount } = useAccountState({ requireAccount: true });
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteCode, setDeleteCode] = useState('');
  const [deleteCodeSent, setDeleteCodeSent] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [appleActive, setAppleActive] = useState(false);

  useEffect(() => {
    let active = true;
    if (Platform.OS !== 'ios' || !session?.accountToken || !session.accountUser?.id) {
      return () => { active = false; };
    }
    void loadNativeAppleSubscriptionStatus(session)
      .then((status) => {
        if (active) setAppleActive(Boolean(status.subscription.linked && status.subscription.active));
      })
      .catch(() => {
        if (active) setAppleActive(false);
      });
    return () => { active = false; };
  }, [session]);

  const sendDeleteCode = async () => {
    if (!session || actionBusy) return;
    setActionBusy(true);
    setMessage(null);
    try {
      const result = await startDeletionVerification(session);
      setDeleteCodeSent(true);
      setMessage(`Deletion code sent. It expires in about ${Math.ceil(result.expiresInSeconds / 60)} minutes.`);
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Could not send a deletion code.');
    } finally {
      setActionBusy(false);
    }
  };

  const performDelete = async () => {
    if (!session || actionBusy || !account?.deletion.method) return;
    setActionBusy(true);
    setMessage(null);
    try {
      if (account.deletion.method === 'apple') {
        const start = await startAppleDeletionVerification(session);
        const result = await WebBrowser.openAuthSessionAsync(start.url, 'packone://account');
        if (result.type !== 'success') {
          throw new Error(result.type === 'cancel' ? 'Verification was cancelled.' : 'Verification did not finish.');
        }
        const callback = new URL(result.url);
        if (callback.searchParams.get('appleDelete') === 'error') throw new Error('Verification did not finish.');
        const handoff = callback.searchParams.get('appleDeleteHandoff');
        if (!handoff) throw new Error('Verification did not finish.');
        await finishAppleDeletion(session, handoff);
      } else {
        await deleteMobileAccount(
          session,
          account.deletion.method === 'password'
            ? { currentPassword: deletePassword }
            : { code: deleteCode },
        );
      }
      const fresh = await ensureGuestSession();
      clearAccount(fresh);
      router.dismissTo('/');
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Could not delete the account.');
    } finally {
      setActionBusy(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert(
      'Permanently delete Pack One account?',
      `This permanently deletes your Pack One profile, career, scores and Draft Runs. It does not cancel ${billingProvider} billing or subscriptions purchased elsewhere. This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete permanently', style: 'destructive', onPress: () => void performDelete() },
      ],
    );
  };

  const manageSubscription = async () => {
    setMessage(null);
    try {
      if (Platform.OS === 'ios') await openAppleSubscriptionManagement();
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Apple subscription management could not be opened.');
    }
  };

  if (busy) return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.center}>
        <ActivityIndicator color={themeColor('accentDark')} />
        <Text style={styles.body}>Loading deletion options...</Text>
      </View>
    </SafeAreaView>
  );

  if (!account) return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.center}>
        <Text accessibilityRole="alert" style={styles.message}>{loadMessage || 'Could not load deletion options.'}</Text>
        <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>Retry</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );

  const disabled = actionBusy;
  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive">
        <Text style={styles.title}>Delete your Pack One account</Text>
        <Text style={styles.body}>Deleting your account permanently removes your Pack One profile, career and scores. This cannot be undone.</Text>

        <View style={styles.panel}>
          {!account.deletion.enabled ? (
            <Text style={styles.body}>Account deletion is temporarily unavailable.</Text>
          ) : account.deletion.method === 'password' ? (
            <TextInput
              accessibilityLabel="Current password for account deletion"
              autoCapitalize="none"
              autoComplete="current-password"
              onChangeText={setDeletePassword}
              placeholder="Current password"
              placeholderTextColor={themeColor('faint')}
              secureTextEntry
              style={styles.input}
              value={deletePassword}
            />
          ) : account.deletion.method === 'apple' ? (
            <Text style={styles.body}>{Platform.OS === 'ios' ? 'Verify with Apple again to confirm permanent deletion. No email code is required.' : 'Verify your sign-in again to confirm permanent deletion. No email code is required.'}</Text>
          ) : account.deletion.method === 'email' ? (
            <>
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void sendDeleteCode()}
                style={[styles.secondaryButton, disabled && styles.disabled]}>
                <Text style={styles.secondaryButtonText}>{deleteCodeSent ? 'Send a new deletion code' : 'Email me a deletion code'}</Text>
              </Pressable>
              {deleteCodeSent ? (
                <TextInput
                  accessibilityLabel="Account deletion code"
                  keyboardType="number-pad"
                  maxLength={8}
                  onChangeText={setDeleteCode}
                  placeholder="8-digit deletion code"
                  placeholderTextColor={themeColor('faint')}
                  style={styles.input}
                  value={deleteCode}
                />
              ) : null}
            </>
          ) : (
            <Text style={styles.body}>A verified account email is required before this account can be deleted.</Text>
          )}

          {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}

          <View style={styles.warning}>
            {Platform.OS === 'ios' && session?.accountToken && session.accountUser?.id && appleActive ? (
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void manageSubscription()}
                style={[styles.secondaryButton, disabled && styles.disabled]}>
                <Text style={styles.secondaryButtonText}>Manage subscription</Text>
              </Pressable>
            ) : null}
            <Text style={styles.warningText}>{BILLING_WARNING}</Text>
            {Platform.OS === 'android' ? <Pressable accessibilityRole="link" disabled={disabled}
              onPress={() => void Linking.openURL('https://play.google.com/store/account/subscriptions').catch(() => setMessage('Open Google Play and choose Payments & subscriptions.'))}
              style={[styles.secondaryButton, disabled && styles.disabled]}>
              <Text style={styles.secondaryButtonText}>Manage Google Play subscriptions</Text>
            </Pressable> : null}
            <Pressable accessibilityRole="link" disabled={disabled}
              onPress={() => void Linking.openURL('mailto:admin@packone.pro').catch(() => setMessage('Email admin@packone.pro for help.'))}>
              <Text style={styles.secondaryButtonText}>Contact support</Text>
            </Pressable>
          </View>

          {account.deletion.enabled && account.deletion.method ? (
            <Pressable
              accessibilityRole="button"
              disabled={disabled
                || (account.deletion.method === 'password' && !deletePassword)
                || (account.deletion.method === 'email' && (!deleteCodeSent || !/^\d{8}$/.test(deleteCode)))}
              onPress={confirmDelete}
              style={[
                styles.dangerButton,
                (disabled
                  || (account.deletion.method === 'password' && !deletePassword)
                  || (account.deletion.method === 'email' && (!deleteCodeSent || !/^\d{8}$/.test(deleteCode)))) && styles.disabled,
              ]}
            >
              <Text style={styles.dangerButtonText}>
                {account.deletion.method === 'apple' ? Platform.OS === 'ios' ? 'Verify with Apple and delete account' : 'Verify and delete account' : 'Permanently delete account'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = themedStyles(StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xxl, gap: spacing.md, alignSelf: 'center', width: '100%', maxWidth: 760 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
  eyebrow: { color: colors.danger, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
  title: { color: colors.ink, fontSize: 30, lineHeight: 35, fontWeight: '800' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  panel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md, gap: spacing.md },
  input: { minHeight: 52, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, color: colors.ink, paddingHorizontal: spacing.md, fontSize: 16 },
  warning: { borderWidth: 1, borderColor: colors.lineStrong, padding: spacing.md, gap: spacing.md },
  warningText: { color: colors.ink, fontSize: 14, lineHeight: 21, fontWeight: '700' },
  secondaryButton: { minHeight: 48, borderWidth: 1, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  secondaryButtonText: { color: colors.accentDark, fontSize: 15, fontWeight: '800' },
  dangerButton: { minHeight: 50, borderWidth: 1, borderColor: colors.danger, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  dangerButtonText: { color: colors.danger, fontSize: 15, fontWeight: '800' },
  message: { color: colors.danger, fontSize: 14, lineHeight: 21 },
  disabled: { opacity: 0.42 },
}));

export default withAppTheme(AccountDeleteScreen);
