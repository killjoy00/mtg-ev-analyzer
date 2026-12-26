import { themedStyles, withAppTheme } from '@/src/appearance';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@/src/components/Text';

import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';

import setDisplayNames from '../../data/set-display-names.json';
import { setArchive } from '@/src/content/setArchives';
import { colors, spacing } from '@/src/theme';

function formatNumber(value: number) {
  return value.toLocaleString();
}

function SetArchiveScreen() {
  const params = useLocalSearchParams<{ setId?: string }>();
  const setId = typeof params.setId === 'string' ? params.setId.toLowerCase() : '';
  const archive = setArchive(setId);

  if (!archive) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <Text style={styles.kicker}>SET ARCHIVE</Text>
          <Text style={styles.title}>This page isn’t available.</Text>
          <Text style={styles.body}>We don’t have a detailed write-up for this set yet.</Text>
          <Pressable accessibilityRole="button" onPress={() => router.replace('/sets')} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>Back to Sets</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const name = (setDisplayNames.names as Record<string, string>)[archive.setId] ?? archive.setId.toUpperCase();
  const drafts = formatNumber(archive.replaySeats);
  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.hero}>
          <Text style={styles.kicker}>SET ARCHIVE</Text>
          <Text style={styles.title}>{name} first picks</Text>
          <Text style={styles.deck}>
            I looked at {drafts} {name} drafts to see which first picks were close calls and which ones the model thought were obvious.
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>What’s in this sample?</Text>
          <Text style={styles.body}>
            This page covers {drafts} drafts. The model for this set learned from {formatNumber(archive.trainingPicks)} picks across {formatNumber(archive.trainingDrafts)} drafts, taken from a pool of {formatNumber(archive.experiencedCohortDrafts)} drafts by players with at least a {archive.winRateCutoff} win rate.
          </Text>
          <View style={styles.metrics}>
            <View style={styles.metric}><Text style={styles.metricValue}>{archive.averageTopSupport}</Text><Text style={styles.metricLabel}>Average support for the model’s top card</Text></View>
            <View style={styles.metric}><Text style={styles.metricValue}>{archive.withinTenPoints}</Text><Text style={styles.metricLabel}>First picks within 10 points</Text></View>
            <View style={styles.metric}><Text style={styles.metricValue}>{archive.historicalTopMatch}</Text><Text style={styles.metricLabel}>Drafter took the model’s top card</Text></View>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>How close were the first picks?</Text>
          <Text style={styles.body}>
            On average, the model’s top card had {archive.averageGap.replace('%', '')} points more support than its second choice. In {archive.withinTenPoints} of packs the gap was 10 points or less, and in {archive.thirtyPointGap} it was 30 or more. That matters when you miss one. Losing a coin flip isn’t the same as passing the card the model thought was clearly best.
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Cards the model liked best most often</Text>
          <Text style={styles.body}>
            This isn’t a pick order. These are the cards that came out on top most often in these {drafts} drafts, which also depends on how often each card showed up in a pack.
          </Text>
          <View style={styles.cardGrid}>
            {archive.topCards.map((card) => (
              <View key={card.name} style={styles.marketCard}>
                <Image source={card.imageUrl} style={styles.cardImage} contentFit="cover" cachePolicy="memory-disk" accessibilityLabel={card.name} />
                <Text style={styles.cardName}>{card.name}</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>The three closest first picks</Text>
          <Text style={styles.body}>In these packs the model’s top two cards were nearly tied. They’re good ones to test yourself on, since even the model couldn’t separate them.</Text>
          <View style={styles.closeList}>
            {archive.closeDecisions.map((decision, index) => (
              <View key={`${decision.first}:${decision.second}`} style={styles.closeRow}>
                <Text style={styles.closeIndex}>{index + 1}</Text>
                <View style={styles.closeCopy}>
                  <Text style={styles.closeTitle}>{decision.first}</Text>
                  <Text style={styles.closeMeta}>{decision.firstSupport} support</Text>
                  <Text style={styles.closeVersus}>vs. {decision.second} · {decision.secondSupport}</Text>
                </View>
                <Text style={styles.gap}>{decision.gap} gap</Text>
              </View>
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>How to use this page</Text>
          <Text style={styles.body}>
            If a set has lots of close first picks, expect to disagree with the model more often. That doesn’t mean you drafted badly. These numbers only describe these {drafts} drafts and this version of the model, not every card or every possible pack.
          </Text>
        </View>

        <View style={styles.cta}>
          <Text style={styles.kicker}>TRY A PRACTICE RUN</Text>
          <Text style={styles.sectionTitle}>Think you’d make a different pick?</Text>
          <Text style={styles.body}>Lock in your pick, then see what the trophy drafter took.</Text>
          <Pressable accessibilityRole="button" onPress={() => router.dismissTo('/practice')} style={styles.primaryButton}>
            <Text style={styles.primaryButtonText}>Open Practice</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = themedStyles(StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xxl, gap: 20, alignSelf: 'center', width: '100%', maxWidth: 980 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
  hero: { gap: spacing.sm },
  kicker: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
  title: { color: colors.ink, fontSize: 32, lineHeight: 36, fontWeight: '800', letterSpacing: -0.8 },
  deck: { color: colors.muted, fontSize: 16, lineHeight: 23, maxWidth: 760 },
  section: { gap: spacing.md },
  sectionTitle: { color: colors.ink, fontSize: 22, lineHeight: 28, fontWeight: '800' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  metric: { flexGrow: 1, flexBasis: '30%', minWidth: 150, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.md, gap: spacing.xs },
  metricValue: { color: colors.ink, fontSize: 25, fontWeight: '800' },
  metricLabel: { color: colors.muted, fontSize: 12, lineHeight: 17, fontWeight: '700' },
  cardGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  marketCard: { width: 166, maxWidth: '48%', flexGrow: 1, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: spacing.sm, gap: spacing.xs },
  cardImage: { width: '100%', aspectRatio: 0.716, backgroundColor: colors.surfaceSoft },
  cardName: { color: colors.ink, fontSize: 13, lineHeight: 18, fontWeight: '800' },
  closeList: { gap: spacing.xs },
  closeRow: { minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderBottomWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, padding: spacing.md },
  closeIndex: { width: 24, color: colors.accentDark, fontSize: 16, fontWeight: '800' },
  closeCopy: { flex: 1, gap: 2 },
  closeTitle: { color: colors.ink, fontSize: 14, fontWeight: '800' },
  closeMeta: { color: colors.muted, fontSize: 12 },
  closeVersus: { color: colors.muted, fontSize: 12, lineHeight: 17 },
  gap: { color: colors.ink, fontSize: 13, fontWeight: '800' },
  cta: { backgroundColor: colors.accentSoft, borderLeftWidth: 3, borderLeftColor: colors.accent, padding: spacing.md, gap: spacing.sm },
  primaryButton: { minHeight: 48, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg, alignSelf: 'flex-start' },
  primaryButtonText: { color: '#fff', fontSize: 15, fontWeight: '800' },
}));

export default withAppTheme(SetArchiveScreen);
