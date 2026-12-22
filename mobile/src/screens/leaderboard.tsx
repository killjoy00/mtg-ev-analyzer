import { Inventory, useInventoryAnchors } from '@/src/components/Inventory';
import { themedStyles, withAppTheme, themeColor } from '@/src/appearance';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { achievementIconSpec } from '../../../achievement-icons.mjs';
import { LeaderboardSponsor } from '@/src/components/DirectSponsor';
import { Text } from '@/src/components/Text';

import { ScreenArea as SafeAreaView } from '@/src/components/ScreenArea';

import {
  DAILY_ENVIRONMENTS,
  loadPracticeCapabilities,
  isDailyEnvironment,
  type DailyEnvironment,
  type PlayableDailyEnvironment,
} from '@/src/api/draftRun';
import {
  loadDraftRunLeaderboard,
  type DraftRunLeaderboard,
  type LeaderboardPeriod,
  type LeaderboardRow,
} from '@/src/api/leaderboard';
import { useAppResume } from '@/src/hooks/useAppResume';
import { colors, spacing } from '@/src/theme';
import { readSession, subscribeSession } from '@/src/storage/session';
import { config } from '@/src/config';

// Match the website's game headings and filter labels, not the Daily-home titles.
const boardLabels: Record<DailyEnvironment, string> = { mixed: 'Draft Run', 'powered-cube': 'Cube', latest: 'Latest Set' };

const periods: { id: LeaderboardPeriod; label: string }[] = [
  { id: 'daily', label: 'Today' },
  { id: 'week', label: 'This week' },
  { id: 'season', label: 'This season' },
];

function isLeaderboardPeriod(value: string): value is LeaderboardPeriod {
  return periods.some((period) => period.id === value);
}

function canonicalLeaderboardPeriod(value: string) {
  return value === 'month' || value === 'all' ? 'season' : value;
}

function shortDate(value?: string | null) {
  if (!value) return '';
  const date = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(date.valueOf())) return value;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; data: DraftRunLeaderboard }
  | { status: 'error'; message: string };

function FilterButton({
  active,
  label,
  onPress,
}: {
  active: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.filterButton, active && styles.filterButtonActive]}
    >
      <Text style={[styles.filterText, active && styles.filterTextActive]}>{label}</Text>
    </Pressable>
  );
}

// Use the website's canonical, allowlisted SVG glyphs; never interpolate
// untrusted API markup. Expo Image supports SVG on both native platforms.
function achievementMark(id?: string | null) {
  const spec = achievementIconSpec(id);
  if (!spec) return null;
  const color = spec.tone==='career'||spec.tone==='archive' ? themeColor('accentDark')
    : spec.tone==='streak' ? themeColor('danger')
    : ['mastery','cube','rank'].includes(spec.tone) ? themeColor('cube') : themeColor('ink');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="'+themeColor('surface')+'" stroke="'+color+'" stroke-width="1.7" d="M16 2.7 27 8.9v14.2L16 29.3 5 23.1V8.9Z"/><g fill="none" stroke="'+color+'" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">'+spec.glyph+'</g></svg>';
  return {label:spec.label+' achievement',uri:'data:image/svg+xml;utf8,'+encodeURIComponent(svg)};
}
export function leaderboardPracticeAction(environment: DailyEnvironment, capabilities: readonly string[]) {
  if(environment==='latest'&&capabilities.includes('custom_corpus'))return {label:'Choose sets for practice',pathname:'/custom-practice' as const};
  const practiceEnvironment: 'powered-cube'|'mixed'=environment==='powered-cube'&&capabilities.includes('unlimited_cube_practice')?'powered-cube':'mixed';
  return {label:'Practice',pathname:'/draft-run' as const,params:{mode:'practice',environment:practiceEnvironment}};
}
function RankingRow({
  item,
  showDays,
  seasonRating,
}: {
  item: LeaderboardRow;
  showDays: boolean;
  seasonRating: boolean;
}) {
  const daysLabel = showDays
    ? `, ${item.days} day${item.days === 1 ? '' : 's'}`
    : '';
  const scoreLabel = seasonRating
    ? `rating ${Number(item.rating).toFixed(1)}, average ${Number(item.average_score).toFixed(1)}`
    : `score ${item.score}`;

  const mark=achievementMark(item.showcase_achievement);
  const achievementLabel=mark?`, ${mark.label}`:'';
  const row = (
    <>
      <Text style={styles.rank}>{item.rank}</Text>
      <View style={styles.player}>
        <View style={styles.playerIdentity}>
          <Text style={styles.playerName}>{item.display_name}</Text>
          {mark?<Image source={{uri:mark.uri}} contentFit="contain" style={styles.showcaseMark} accessible={false}/>:null}
        </View>
        {seasonRating ? <Text style={styles.range}>Avg {Number(item.average_score).toFixed(1)}</Text> : null}
      </View>
      <Text style={styles.score}>{seasonRating ? Number(item.rating).toFixed(1) : item.score}</Text>
      {showDays ? <Text style={styles.days}>{item.days}</Text> : null}
    </>
  );

  if (!item.profile_key) {
    return (
      <View
        accessible
        accessibilityLabel={`Rank ${item.rank}, ${item.display_name}${achievementLabel}, ${scoreLabel}${daysLabel}`}
        style={[styles.rankingRow, item.rank <= 3 && styles.topRankingRow]}
      >
        {row}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Rank ${item.rank}, ${item.display_name}${achievementLabel}, ${scoreLabel}${daysLabel}. Open public profile.`}
      onPress={() => router.push({ pathname: '/profile', params: { key: item.profile_key } })}
      style={({ pressed }) => [
        styles.rankingRow,
        item.rank <= 3 && styles.topRankingRow,
        pressed && styles.pressed,
      ]}
    >
      {row}
    </Pressable>
  );
}

function LeaderboardScreen() {
  const params = useLocalSearchParams<{ environment?: string; period?: string }>();
  const requestedEnvironment = typeof params.environment === 'string' ? params.environment : 'mixed';
  const requestedPeriod = canonicalLeaderboardPeriod(typeof params.period === 'string' ? params.period : 'daily');
  const deepLinkEnvironment = requestedEnvironment === 'flashback' || isDailyEnvironment(requestedEnvironment) ? requestedEnvironment : 'mixed';
  const deepLinkPeriod = isLeaderboardPeriod(requestedPeriod) ? requestedPeriod : 'daily';
  const [period, setPeriod] = useState<LeaderboardPeriod>(deepLinkPeriod);
  const [environment, setEnvironment] = useState<PlayableDailyEnvironment>(deepLinkEnvironment);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const requestId = useRef(0);
  const [capabilities,setCapabilities]=useState<string[]>([]);

  useAppResume(() => {
    setRefreshing(true);
    setReloadKey((value) => value + 1);
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      setEnvironment((current) => current === deepLinkEnvironment ? current : deepLinkEnvironment);
      setPeriod((current) => current === deepLinkPeriod ? current : deepLinkPeriod);
    }, 0);
    return () => clearTimeout(timer);
  }, [deepLinkEnvironment, deepLinkPeriod]);

  useEffect(() => {
    const id = ++requestId.current;
    void loadDraftRunLeaderboard(environment === 'flashback' ? 'flashback' : period, environment)
      .then((data) => {
        if (id === requestId.current) setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (id !== requestId.current) return;
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : 'Leaderboard is unavailable.',
        });
      })
      .finally(() => {
        if (id === requestId.current) setRefreshing(false);
      });
    return () => {
      requestId.current += 1;
    };
  }, [environment, period, reloadKey]);

  useEffect(()=>{
    let live=true,serial=0;
    const reload=async()=>{
      const turn=++serial;
      setCapabilities([]);
      try{
        const session=await readSession();
        if(!live||turn!==serial||!session?.accountToken)return;
        const {capabilities:current}=await loadPracticeCapabilities(session);
        const verified=await readSession();
        if(live&&turn===serial&&verified?.playerToken===session.playerToken&&verified?.accountToken===session.accountToken)setCapabilities(current);
      }catch{/* Same regular Practice fallback as web on unavailable access. */}
    };
    const unsubscribe=subscribeSession(()=>{void reload();});
    void reload();
    return ()=>{live=false;serial++;unsubscribe();};
  },[reloadKey]);
  const selectEnvironment = (next: PlayableDailyEnvironment) => {
    if (next === environment) return;
    setState({ status: 'loading' });
    setEnvironment(next);
  };

  const selectPeriod = (next: LeaderboardPeriod) => {
    if (next === period) return;
    setState({ status: 'loading' });
    setPeriod(next);
  };

  const retry = () => {
    setState({ status: 'loading' });
    setReloadKey((value) => value + 1);
  };

  const refresh = () => {
    setRefreshing(true);
    setReloadKey((value) => value + 1);
  };

  const inventory = useInventoryAnchors();
  const sponsorViewport = useRef<View>(null);
  const showDays = true;
  const eventBoard = environment === 'flashback';
  const event = state.status === 'ready' ? state.data.flashback : null;
  const practiceAction=eventBoard ? null : leaderboardPracticeAction(environment,capabilities);
  const dailyTitle=eventBoard?'Flashback Draft':environment==='powered-cube'?'Powered Cube Run':environment==='latest'?'Latest Set Run':'Draft Run';
  const seasonRating = state.status === 'ready' && state.data.period === 'season' && Boolean(state.data.scoring);

  const header = (
    <View ref={inventory.anchor('leaderboard')} collapsable={false} style={styles.header} onLayout={() => { if (config.screenshots.fixtures) console.info('PACKONE_LEADERS_READY'); }}>
      <Text style={styles.title}>{eventBoard ? event?.title ?? 'Flashback Draft' : boardLabels[environment]}</Text>
      {state.status === 'ready' && config.sponsorshipsEnabled ? <LeaderboardSponsor viewport={sponsorViewport}/> : null}

      <View style={styles.filterGroup}>
        <View style={styles.filterRow} accessibilityLabel="Leaderboard game">
          {DAILY_ENVIRONMENTS.map((id) => (
            <FilterButton
              key={id}
              active={environment === id}
              label={boardLabels[id]}
              onPress={() => selectEnvironment(id)}
            />
          ))}
          {event || eventBoard ? <FilterButton active={eventBoard} label="Flashback" onPress={() => selectEnvironment('flashback')} /> : null}
        </View>
      </View>

      {!eventBoard ? <View style={styles.filterGroup}>
        <View style={styles.filterRow} accessibilityLabel="Leaderboard period">
          {periods.map((item) => (
            <FilterButton
              key={item.id}
              active={period === item.id}
              label={item.label}
              onPress={() => selectPeriod(item.id)}
            />
          ))}
        </View>
      </View> : null}

      {state.status === 'ready' ? (
        <>
          {eventBoard && event ? (
            <Text style={styles.seasonContext}>{shortDate(event.start)} – {shortDate(event.end)} · Pacific time</Text>
          ) : null}
          {!eventBoard && period === 'season' && state.data.season ? (
            <Text style={styles.seasonContext}>
              {state.data.season.name} Season · {shortDate(state.data.season.start_date)}
              {state.data.season.end_date ? `–${shortDate(state.data.season.end_date)}` : '–present'}
            </Text>
          ) : null}
          <Text style={styles.body}>{eventBoard
            ? event ? 'Your best three Daily scores during this Flashback count toward your ranking. If you’ve played fewer than three, the missing scores count as zero.' : ''
            : seasonRating
            ? 'Every Daily score counts toward your season rating. The more Dailies you play, the smaller the deduction from your average. Skipping a day doesn’t lower your rating.'
            : period === 'daily'
              ? 'First attempts only. Everyone gets the same packs.'
              : period === 'week'
                ? 'Your best three Daily scores this week count toward your ranking. If you’ve played fewer than three, the missing scores count as zero.'
                : `Average of your best ${state.data.best_of ?? 10} Daily scores this season. If you’ve played fewer than ${state.data.best_of ?? 10}, the missing scores count as zero.`}</Text>
          <View style={styles.tableHeader}>
            <Text style={styles.rankHeader}>#</Text>
            <Text style={styles.playerHeader}>PLAYER</Text>
            <Text style={styles.scoreHeader}>{seasonRating ? 'RATING' : 'SCORE'}</Text>
            {showDays ? <Text style={styles.daysHeader}>DAYS PLAYED</Text> : null}
          </View>
        </>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <Inventory surface="leaderboard" nodes={inventory.nodes} active={state.status === 'ready'} />
      {state.status === 'loading' ? (
        <>
          {header}
          <View style={styles.center}>
            <ActivityIndicator accessibilityLabel="Loading leaderboard" color={themeColor('accentDark')} />
            <Text style={styles.body}>Loading leaderboard…</Text>
          </View>
        </>
      ) : state.status === 'error' ? (
        <>
          {header}
          <View style={styles.center}>
            <Text style={styles.errorTitle}>Couldn&apos;t load the leaderboard</Text>
            <Text style={styles.body}>{state.message}</Text>
            <Pressable accessibilityRole="button" onPress={retry} style={styles.retryButton}>
              <Text style={styles.retryText}>Try again</Text>
            </Pressable>
          </View>
        </>
      ) : (
        <View ref={sponsorViewport} collapsable={false} style={styles.viewport}>
        <FlatList
          data={state.data.rows}
          keyExtractor={(item) => item.profile_key ?? `${item.rank}:${item.display_name}`}
          renderItem={({ item }) => <RankingRow item={item} showDays={showDays} seasonRating={seasonRating} />}
          ListHeaderComponent={header}
          ListEmptyComponent={(
            <Text style={styles.empty}>
              {eventBoard && !event ? 'There’s no Flashback Draft today.' : !eventBoard && period === 'season' && !state.data.season ? 'Season standings aren’t available yet.' : 'No scores yet.'}
            </Text>
          )}
          ListFooterComponent={eventBoard && !event ? null : (
            <View style={styles.boardActions}>
              <Pressable accessibilityRole="button" onPress={()=>router.push({pathname:'/draft-run',params:{environment}})} style={styles.retryButton}>
                <Text style={styles.retryText}>{`Play today’s ${dailyTitle}`}</Text>
              </Pressable>
              {practiceAction ? <Pressable accessibilityRole="button" onPress={()=>practiceAction.pathname==='/custom-practice'?router.push('/custom-practice'):router.push({pathname:'/draft-run',params:practiceAction.params})} style={styles.practiceButton}>
                <Text style={styles.practiceButtonText}>{practiceAction.label}</Text>
              </Pressable> : null}
            </View>
          )}
          contentContainerStyle={styles.list}
          refreshing={refreshing}
          onRefresh={refresh}
        />
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = themedStyles(StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.page },
  viewport: { flex: 1 },
  list: { paddingBottom: spacing.xxl, alignSelf: 'center', width: '100%', maxWidth: 980 },
  header: { padding: spacing.md, gap: 12 },
  title: { color: colors.ink, fontSize: 32, lineHeight: 36, fontWeight: '800', letterSpacing: -0.7 },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  filterGroup: { gap: spacing.xs },
  filterRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  filterButton: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterButtonActive: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  filterText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  filterTextActive: { color: colors.accentDark },
  seasonContext: { color: colors.ink, fontSize: 14, fontWeight: '800' },
  range: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  tableHeader: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderColor: colors.lineStrong,
    paddingBottom: spacing.sm,
  },
  rankHeader: { width: 42, color: colors.muted, fontSize: 10, fontWeight: '800' },
  playerHeader: { flex: 1, color: colors.muted, fontSize: 10, fontWeight: '800' },
  scoreHeader: { width: 64, textAlign: 'right', color: colors.muted, fontSize: 10, fontWeight: '800' },
  daysHeader: { width: 70, textAlign: 'right', color: colors.muted, fontSize: 10, fontWeight: '800' },
  rankingRow: {
    paddingVertical: spacing.sm,
    minHeight: 54,
    marginHorizontal: spacing.md,
    borderBottomWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
  },
  topRankingRow: { borderLeftWidth: 3, borderLeftColor: colors.accent },
  pressed: { opacity: 0.72 },
  rank: { width: 39, color: colors.ink, fontSize: 16, fontWeight: '800' },
  player: { flex: 1, minWidth: 0 },
  playerIdentity: { flexDirection:'row', flexWrap:'wrap', alignItems:'center', gap:4 },
  playerName: { color: colors.ink, fontSize: 15, fontWeight: '700', flexShrink:1 },
  showcaseMark: { width:20,height:20,flexShrink:0 },
  boardActions: { padding: spacing.md, gap:spacing.sm },
  practiceButton: { minHeight:48,borderWidth:1,borderColor:colors.lineStrong,alignItems:'center',justifyContent:'center',paddingHorizontal:spacing.md },
  practiceButtonText: { color:colors.accentDark,fontSize:15,fontWeight:'700' },
  score: { width: 64, textAlign: 'right', color: colors.ink, fontSize: 16, fontWeight: '800' },
  days: { width: 70, textAlign: 'right', color: colors.muted, fontSize: 14 },
  center: { flex: 1, padding: spacing.xl, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  errorTitle: { color: colors.ink, fontSize: 22, fontWeight: '800', textAlign: 'center' },
  retryButton: { minHeight: 48, backgroundColor: colors.accent, paddingHorizontal: spacing.xl, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: colors.surface, fontSize: 15, fontWeight: '800' },
  empty: { color: colors.muted, fontSize: 15, textAlign: 'center', padding: spacing.xl },
}));

export default withAppTheme(LeaderboardScreen);
