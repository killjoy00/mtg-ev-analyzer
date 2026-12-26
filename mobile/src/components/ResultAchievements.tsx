import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { loadMobileCareer, type ProfileAchievement } from '@/src/api/career';
import { themedStyles } from '@/src/appearance';
import { Text } from '@/src/components/Text';
import type { MobileSession } from '@/src/storage/session';
import { colors, spacing } from '@/src/theme';

// The unlocked set last seen for one player, so a result can name what it just
// earned. Matches progression.mjs on the web.
let seen: { identity: string; ids: Set<string> } | null = null;
const playerIdentity = (session: MobileSession) => `${session.playerToken}:${session.accountToken ?? ''}`;
const unlockedIds = (rows: ProfileAchievement[]) => new Set(rows.filter((row) => row.unlocked).map((row) => row.id));

/** The closest unfinished achievement the player has started. */
export function nextAchievement(rows: ProfileAchievement[]) {
  return rows
    .filter((row) => !row.unlocked && Number(row.target) > 1 && Number(row.current) > 0)
    .sort((a, b) => Number(b.current) / Number(b.target) - Number(a.current) / Number(a.target)
      || Number(a.target) - Number(b.target))[0] ?? null;
}

/** Remember what is already unlocked before the run finishes. */
export async function primeResultAchievements(session: MobileSession) {
  const identity = playerIdentity(session);
  if (!session.accountToken || seen?.identity === identity) return;
  const profile = await loadMobileCareer(session);
  if ((seen as { identity: string } | null)?.identity !== identity) seen = { identity, ids: unlockedIds(profile.achievements ?? []) };
}

export function ResultAchievements({ session, runId }: { session: MobileSession; runId: string }) {
  const [content, setContent] = useState<{ runId: string; unlocked: ProfileAchievement | null; next: ProfileAchievement | null } | null>(null);
  useEffect(() => {
    if (!session.accountToken) return;
    let active = true;
    const identity = playerIdentity(session);
    void loadMobileCareer(session).then((profile) => {
      if (!active) return;
      const rows = profile.achievements ?? [];
      const before = seen;
      const previous = before?.identity === identity ? before.ids : null;
      seen = { identity, ids: unlockedIds(rows) };
      setContent({
        runId,
        unlocked: previous ? rows.find((row) => row.unlocked && !previous.has(row.id)) ?? null : null,
        next: nextAchievement(rows),
      });
    }).catch(() => undefined); // Achievements never block a result.
    return () => { active = false; };
  }, [session, runId]);
  if (content?.runId !== runId || (!content.unlocked && !content.next)) return null;
  return (
    <View style={styles.box}>
      <Text style={styles.label}>Achievements</Text>
      {content.unlocked ? <Text style={styles.title}>{content.unlocked.label} unlocked.</Text> : null}
      {content.next ? (
        <>
          <Text style={styles.title}>Up next: {content.next.label}</Text>
          <Text style={styles.body}>{[content.next.progress_text, content.next.description].filter(Boolean).join(' · ')}</Text>
        </>
      ) : null}
    </View>
  );
}

const styles = themedStyles(StyleSheet.create({
  box: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line, paddingVertical: spacing.md, gap: spacing.xs },
  label: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  title: { color: colors.ink, fontSize: 15, lineHeight: 21, fontWeight: '800' },
  body: { color: colors.muted, fontSize: 13, lineHeight: 19 },
}));
