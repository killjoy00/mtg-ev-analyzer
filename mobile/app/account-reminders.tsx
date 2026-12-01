import { themedStyles, withAppTheme, themeColor } from '@/src/appearance';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/src/components/Text';
import { ResultsPreferences } from '@/src/components/ResultsPreferences';
import { AdMobPrivacyChoices } from '@/src/components/AdMobPrivacyChoices';
import { router } from 'expo-router';
import { updateMobileProfile, type CareerProfile } from '@/src/api/career';
import type { MobileSession } from '@/src/storage/session';
import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';
import { useAccountState } from '@/src/hooks/useAccountState';
import { requestMobileVerificationEmail } from '@/src/api/account';
import {
  loadNativeReminders, saveNativeReminders, unregisterReminderDevice,
  reminderDeviceEnabled, assertReminderAccount, type ReminderSnapshot,
} from '@/src/api/reminders';
import { colors, spacing } from '@/src/theme';

function nextEmailText(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function ProfileVisibility({ session, profile, adoptProfile }: { session: MobileSession; profile: CareerProfile; adoptProfile: (profile: CareerProfile) => void }) {
  const [edited, setEdited] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const value = edited ?? Boolean(profile.player.profile_public);
  const locked = Boolean(profile.player.public_identity_hidden);
  const save = async () => {
    if (saving || locked) return;
    setSaving(true); setStatus('Saving…');
    try {
      await assertReminderAccount(session);
      const updated = await updateMobileProfile(session, { profilePublic: value, acceptPublicIdentityTerms: true });
      await assertReminderAccount(session);
      adoptProfile(updated); setEdited(null); setStatus('Privacy preference saved.');
    } catch (error: unknown) {
      try { await assertReminderAccount(session); setStatus(error instanceof Error ? error.message : 'Couldn’t save your privacy preference. Try again.'); } catch { /* A different account owns the UI. */ }
    } finally { setSaving(false); }
  };
  return <View style={styles.panel}>
    <Text style={styles.heading}>Profile visibility</Text>
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: value, disabled: saving || locked }} disabled={saving || locked}
      onPress={() => { setEdited(!value); setStatus(''); }} style={styles.visibilityRow}>
      <View style={{ flex: 1 }}><Text style={styles.heading}>Public profile</Text><Text style={styles.help}>Let players view your Pack One record from leaderboards and shared links.</Text></View>
      <Text style={styles.buttonLabel}>{value ? 'On' : 'Off'}</Text>
    </Pressable>
    {!locked ? <>
      <Text style={styles.help}>Public profiles follow the Pack One Public Identity rules.</Text>
      <Pressable accessibilityRole="link" onPress={() => router.push('/terms')}><Text style={styles.buttonLabel}>Public Identity rules</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={saving} onPress={() => void save()} style={[styles.button, saving && { opacity: .5 }]}><Text style={styles.buttonLabel}>Save privacy preference</Text></Pressable>
    </> : <Text style={styles.help}>Profile visibility is restricted by moderation.</Text>}
    {status ? <Text accessibilityRole="alert" style={styles.help}>{status}</Text> : null}
  </View>;
}

function AccountRemindersScreen() {
  const { session, account, profile, busy: accountBusy, enrichmentBusy, message: loadMessage, refresh, adoptProfile } = useAccountState({ requireAccount: true, loadProfile: true });
  const [snapshot, setSnapshot] = useState<ReminderSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deviceEnabled, setDeviceEnabled] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const ownerId = session?.accountUser?.id || null;

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(async () => {
      if (!active) return;
      setSnapshot(null);
      setLoading(true);
      setSaving(false);
      setDeviceEnabled(false);
      setNotice(null);
      if (!session?.accountToken) {
        setLoadedFor(null);
        setLoading(false);
        return;
      }
      try {
        const [value, registered] = await Promise.all([
          loadNativeReminders(session), reminderDeviceEnabled(session),
        ]);
        if (!active) return;
        setSnapshot(value);
        setDeviceEnabled(registered);
      } catch (error) {
        if (active) setNotice(error instanceof Error ? error.message : 'Could not load reminders.');
      } finally {
        if (active) {
          setLoadedFor(session.accountUser?.id || null);
          setLoading(false);
        }
      }
    });
    return () => { active = false; };
  }, [session]);

  const save = async (channel: 'email' | 'push', enabled: boolean) => {
    if (!session?.accountToken || !snapshot || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      // The server owns the one shared 23:05 UTC schedule. Do not send editable
      // frequency, weekday, local-time, or timezone options that it ignores.
      const updated = await saveNativeReminders(session, channel, enabled);
      if (channel === 'push' && !enabled) await unregisterReminderDevice(session);
      const registered = await reminderDeviceEnabled(session);
      await assertReminderAccount(session);
      setSnapshot(updated);
      setDeviceEnabled(registered);
      setNotice(channel === 'email'
        ? enabled ? 'Email reminders turned on.' : 'Email reminders turned off.'
        : 'Push reminders turned off.');
    } catch (error) {
      try { await assertReminderAccount(session); } catch { return; }
      setNotice(error instanceof Error ? error.message : 'Reminder settings could not be saved.');
    } finally {
      try { await assertReminderAccount(session); setSaving(false); } catch { /* Current account owns its state. */ }
    }
  };

  const disableThisDevice = async () => {
    if (!session?.accountToken || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      await unregisterReminderDevice(session);
      await assertReminderAccount(session);
      setDeviceEnabled(false);
      setNotice('Reminders are off on this device. Other devices are unchanged.');
    } catch (error) {
      try {
        await assertReminderAccount(session);
        setNotice(error instanceof Error ? error.message : 'Could not unregister this device.');
      } catch { /* Avoid cross-account messages. */ }
    } finally {
      try { await assertReminderAccount(session); setSaving(false); } catch { /* Current account owns its state. */ }
    }
  };

  const sendVerification = async () => {
    const email = account?.user?.email;
    if (!session || !email || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      await requestMobileVerificationEmail(session, email);
      await assertReminderAccount(session);
      setNotice('Verification requested. Check your account email.');
    } catch (error) {
      try {
        await assertReminderAccount(session);
        setNotice(error instanceof Error ? error.message : 'Could not request verification.');
      } catch { /* Avoid cross-account messages. */ }
    } finally {
      try { await assertReminderAccount(session); setSaving(false); } catch { /* Current account owns its state. */ }
    }
  };

  const disabled = saving || loading || accountBusy;
  if (accountBusy || loading || (Boolean(session?.accountToken) && loadedFor !== ownerId)) {
    return <SafeAreaView style={styles.safe}><View style={styles.center}>
      <ActivityIndicator color={themeColor('accentDark')} /><Text style={styles.body}>Loading reminders…</Text>
    </View></SafeAreaView>;
  }
  if (!account || !session?.accountToken) {
    return <SafeAreaView style={styles.safe}><View style={styles.center}>
      <Text accessibilityRole="alert" style={styles.alert}>{loadMessage || 'Sign in to manage reminders.'}</Text>
      <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.button}>
        <Text style={styles.buttonLabel}>Try again</Text>
      </Pressable>
    </View></SafeAreaView>;
  }

  const email = snapshot?.email;
  const canEnable = Boolean(email?.eligible && !email.suppressed);
  const nextEmail = nextEmailText(snapshot?.nextAt);

  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.page}>
    <Text accessibilityRole="header" style={styles.title}>Email preferences</Text>

    {email ? <View style={styles.panel}>
      <Text style={styles.heading}>Daily reminders</Text>
      <Text style={styles.help}>Get one email reminder a day. If you’ve already finished all three Dailies, we won’t send one.</Text>
      <Text style={styles.body}>
        {email.enabled
          ? 'On' + (nextEmail ? ' · Next email: ' + nextEmail : ' · Email reminders are on.')
          : 'Off · No reminder emails.'}
      </Text>
      {email.addressChanged ? <Text accessibilityRole="alert" style={styles.help}>
        Your sign-in email changed. Turn reminders off and on again to send them to the new address.
      </Text> : null}
      {email.suppressed ? <Text accessibilityRole="alert" style={styles.help}>
        Email reminders are paused after a bounce or complaint. Contact support to turn them back on.
      </Text> : null}
      {!email.eligible ? <View style={styles.verifyRow}>
        <Text style={styles.help}>Verify your sign-in email to turn on email reminders.</Text>
        {account.user?.email ? <Pressable accessibilityRole="button" disabled={disabled} onPress={() => void sendVerification()} style={styles.secondary}>
          <Text style={styles.buttonLabel}>Send verification email</Text>
        </Pressable> : null}
      </View> : null}
      {email.enabled && email.deliveryActive === false ? <Text style={styles.help}>Email reminders aren’t being sent yet. Your choice is saved.</Text> : null}
      {(email.enabled || canEnable) ? <Pressable
        accessibilityRole="button" disabled={disabled}
        onPress={() => void save('email', !email.enabled)}
        style={[styles.button, disabled && styles.disabled]}
      ><Text style={styles.buttonLabel}>{email.enabled ? 'Turn off' : 'Turn on'}</Text></Pressable> : null}
    </View> : null}

    {(snapshot?.push.enabled || deviceEnabled) ? <View style={styles.panel}>
      <Text style={styles.heading}>Previously enabled push reminders</Text>
      <Text style={styles.help}>Push reminders are not currently offered. You can still turn off any existing opt-in.</Text>
      {deviceEnabled ? <Pressable accessibilityRole="button" disabled={disabled}
        onPress={() => void disableThisDevice()} style={styles.secondary}>
        <Text style={styles.buttonLabel}>Turn off this device</Text>
      </Pressable> : null}
      {snapshot?.push.enabled ? <Pressable accessibilityRole="button" disabled={disabled}
        onPress={() => void save('push', false)} style={styles.secondary}>
        <Text style={styles.buttonLabel}>Turn push off on all devices</Text>
      </Pressable> : null}
    </View> : null}

    {notice ? <Text accessibilityRole="alert" style={styles.alert}>{notice}</Text> : null}
    <ResultsPreferences settings section="emails" />
    <Text accessibilityRole="header" style={styles.title}>Privacy preferences</Text>
    {profile ? <ProfileVisibility key={ownerId || ''} session={session} profile={profile} adoptProfile={adoptProfile} /> :
      <View style={styles.panel}><Text style={styles.help}>{enrichmentBusy ? 'Loading profile visibility…' : 'Couldn’t load profile visibility.'}</Text>
      {!enrichmentBusy ? <Pressable accessibilityRole="button" onPress={() => void refresh()} style={styles.button}><Text style={styles.buttonLabel}>Retry</Text></Pressable> : null}</View>}
    <ResultsPreferences settings section="privacy" />
    <AdMobPrivacyChoices />
  </ScrollView></SafeAreaView>;
}

const styles = themedStyles(StyleSheet.create({
  visibilityRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48 },
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xxl, gap: spacing.md, alignSelf: 'center', width: '100%', maxWidth: 760 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.lg },
  title: { color: colors.ink, fontSize: 30, lineHeight: 35, fontWeight: '800' },
  heading: { color: colors.ink, fontSize: 18, fontWeight: '800' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  help: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  panel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md, gap: spacing.md },
  verifyRow: { gap: spacing.sm },
  button: { minHeight: 50, borderWidth: 1, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  secondary: { minHeight: 45, alignItems: 'center', justifyContent: 'center', padding: spacing.sm, borderWidth: 1, borderColor: colors.lineStrong },
  buttonLabel: { color: colors.accentDark, fontSize: 15, fontWeight: '800' },
  alert: { color: colors.danger, fontSize: 14, lineHeight: 21 },
  disabled: { opacity: 0.4 },
}));

export default withAppTheme(AccountRemindersScreen);
