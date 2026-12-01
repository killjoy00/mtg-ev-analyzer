import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import { router } from 'expo-router';
import { Text } from '@/src/components/Text';
import { updateMobileProfile, type CareerProfile } from '@/src/api/career';
import { assertReminderAccount } from '@/src/api/reminders';
import type { MobileSession } from '@/src/storage/session';
import { colors, spacing } from '@/src/theme';
import { themedStyles } from '@/src/appearance';

export function ProfileVisibilitySettings({ session, profile, adoptProfile }: { session: MobileSession; profile: CareerProfile; adoptProfile: (profile: CareerProfile) => void }) {
  const [edited, setEdited] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [status, setStatus] = useState('');
  const value = edited ?? Boolean(profile.player.profile_public);
  const locked = Boolean(profile.player.public_identity_hidden);
  const save = async () => {
    if (inFlight.current || locked) return;
    inFlight.current = true;
    setSaving(true); setStatus('Saving…');
    try {
      await assertReminderAccount(session);
      const updated = await updateMobileProfile(session, { profilePublic: value, acceptPublicIdentityTerms: true });
      await assertReminderAccount(session);
      adoptProfile(updated); setEdited(null); setStatus('Privacy preference saved.');
    } catch (error: unknown) {
      try { await assertReminderAccount(session); setStatus(error instanceof Error ? error.message : 'Couldn’t save your privacy preference. Try again.'); } catch { /* A different account owns the UI. */ }
    } finally { inFlight.current = false; setSaving(false); }
  };
  return <View style={styles.panel}>
    <Text style={styles.heading}>Profile visibility</Text>
    <View style={styles.visibilityRow}>
      <View style={{ flex: 1 }}><Text style={styles.heading}>Public profile</Text><Text style={styles.help}>Let players view your Pack One record from leaderboards and shared links.</Text></View>
      <Switch accessibilityLabel="Public profile" value={value} disabled={saving || locked} onValueChange={next => { setEdited(next); setStatus(''); }} />
    </View>
    {!locked ? <>
      <Text style={styles.help}>Public profiles follow the Pack One Public Identity rules.</Text>
      <Pressable accessibilityRole="link" onPress={() => router.push('/terms')}><Text style={styles.buttonLabel}>Public Identity rules</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={saving} onPress={() => void save()} style={[styles.button, saving && { opacity: .5 }]}><Text style={styles.buttonLabel}>Save privacy preference</Text></Pressable>
    </> : <Text style={styles.help}>Profile visibility is restricted by moderation.</Text>}
    {status ? <Text accessibilityRole="alert" style={styles.help}>{status}</Text> : null}
  </View>;
}

const styles = themedStyles(StyleSheet.create({
  visibilityRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 48 },
  heading: { color: colors.ink, fontSize: 18, fontWeight: '800' },
  help: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  panel: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md, gap: spacing.md },
  button: { minHeight: 50, borderWidth: 1, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  buttonLabel: { color: colors.accentDark, fontSize: 15, fontWeight: '800' },
}));
