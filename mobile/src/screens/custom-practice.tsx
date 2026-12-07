import { themedStyles, withAppTheme, themeColor } from '@/src/appearance';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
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
  countPracticeFilters,
  loadPracticeCapabilities,
  loadPracticeSets,
  searchPracticeFilterValues,
  type PracticeSet,
} from '@/src/api/draftRun';
import { ensureGuestSession } from '@/src/api/guest';
import type { MobileSession } from '@/src/storage/session';
import {
  activePreset,
  encodeFilters,
  filterErrorMessage,
  filterReadinessError,
  SETS_ONLY_UPDATING,
  knownFilters,
  matchCountText,
  NOT_ENOUGH_PICKS,
  orderSets,
  setNote,
  setSummary,
  SEARCH_KIND,
  toggleValue,
  withValues,
  type PracticeFilters,
} from '@/src/customPractice';
import { readCustomPractice, saveCustomPractice } from '@/src/storage/customPractice';
import { FILTER_CATALOG, FILTER_GROUPS, FILTER_PRESETS } from '../../../practice-filter-catalog.mjs';
import { colors, spacing } from '@/src/theme';

type LoadState =
  | { status: 'loading' }
  | { status: 'signin-required' }
  | { status: 'locked' }
  | { status: 'ready'; session: MobileSession; sets: PracticeSet[] }
  | { status: 'error' };

// A count belongs to the request it answered; any other request is still being checked.
type CountState =
  | { kind: 'match'; picks: number }
  | { kind: 'not-enough' }
  | { kind: 'error'; message: string };

const filterKeys = (group: string) => Object.keys(FILTER_CATALOG).filter((key) => FILTER_CATALOG[key]?.group === group);

function CustomPracticeScreen() {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [setIds, setSetIds] = useState<string[]>([]);
  const [filters, setFilters] = useState<PracticeFilters>({});
  const [filtersReady, setFiltersReady] = useState(true);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [counted, setCounted] = useState<{ key: string; value: CountState } | null>(null);
  const [picker, setPicker] = useState<string | null>(null);
  const [setSearch, setSetSearch] = useState('');
  const [setsSheet, setSetsSheet] = useState(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++generation.current;
    try {
      const session = await ensureGuestSession();
      if (!session.accountToken) { if (id === generation.current) setLoad({ status: 'signin-required' }); return; }
      const { capabilities } = await loadPracticeCapabilities(session);
      if (!capabilities.includes('custom_corpus')) { if (id === generation.current) setLoad({ status: 'locked' }); return; }
      const [{ sets: rawSets, filters_ready }, saved] = await Promise.all([loadPracticeSets(session), readCustomPractice()]);
      const sets = orderSets(rawSets);
      if (id !== generation.current) return;
      const available = new Set(sets.map((set) => set.set_id));
      const savedSets = (saved?.setIds ?? []).filter((setId) => available.has(setId));
      const ready = filters_ready !== false;
      const savedFilters = ready ? knownFilters(saved?.filters) : {};
      setFiltersReady(ready);
      if (!ready) setPicker(null);
      setSetIds((current) => current.length ? current.filter((setId) => available.has(setId)) : savedSets.length ? savedSets : sets.slice(0, 1).map((set) => set.set_id));
      setFilters((current) => ready ? Object.keys(current).length ? current : savedFilters : {});
      setOpen((current) => Object.keys(current).length ? current
        : Object.fromEntries(FILTER_GROUPS.map((group) => [group.id, filterKeys(group.id).some((key) => savedFilters[key]?.length)])));
      setLoad({ status: 'ready', session, sets });
    } catch {
      if (id === generation.current) setLoad((current) => current.status === 'ready' ? current : { status: 'error' });
    }
  }, []);
  useFocusEffect(useCallback(() => { void refresh(); return () => { generation.current += 1; }; }, [refresh]));

  // Live count, debounced like the web screen. Only the latest request may update the footer.
  const countSeq = useRef(0);
  const session = load.status === 'ready' ? load.session : null;
  const applyReadiness = useCallback((ready: boolean) => {
    setFiltersReady(ready);
    if (!ready) { setFilters({}); setPicker(null); setCounted(null); }
  }, []);
  const readinessGeneration = useRef(0);
  const checkReadiness = useCallback(async () => {
    if (!session) return;
    const id = ++readinessGeneration.current;
    try {
      const result = await loadPracticeSets(session);
      if (id === readinessGeneration.current) applyReadiness(result.filters_ready !== false);
    } catch (error) {
      if (id === readinessGeneration.current && filterReadinessError(error)) applyReadiness(false);
    }
  }, [session, applyReadiness]);
  useFocusEffect(useCallback(() => {
    if (!session) return;
    const timer = setInterval(() => { void checkReadiness(); }, 30000);
    return () => { readinessGeneration.current += 1; clearInterval(timer); };
  }, [session, checkReadiness]));
  const countKey = JSON.stringify([setIds, filters]);
  useEffect(() => {
    const seq = ++countSeq.current;
    if (!session || !filtersReady || !setIds.length || !Object.keys(filters).length) return;
    const timer = setTimeout(() => {
      countPracticeFilters(session, { setIds, filters })
        .then((result) => {
          if (seq === countSeq.current) setCounted({ key: countKey, value: result.playable ? { kind: 'match', picks: result.matchingPicks } : { kind: 'not-enough' } });
        })
        .catch((error: unknown) => {
          if (seq !== countSeq.current) return;
          if (filterReadinessError(error)) { applyReadiness(false); return; }
          setCounted({ key: countKey, value: { kind: 'error', message: filterErrorMessage(error, 'Couldn’t check your filters. Try again.') } });
        });
    }, 350);
    return () => clearTimeout(timer);
  }, [session, setIds, filters, countKey, filtersReady, applyReadiness]);
  const count = counted?.key === countKey ? counted.value : null;

  if (load.status === 'loading') {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <ActivityIndicator color={themeColor('accentDark')} />
          <Text style={styles.centerBody}>Loading Custom Practice…</Text>
        </View>
      </SafeAreaView>
    );
  }
  if (load.status !== 'ready') {
    const signIn = load.status === 'signin-required';
    const locked = load.status === 'locked';
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}>
          <Text style={styles.centerTitle}>{signIn ? 'Sign in for Custom Practice' : locked ? 'Pack One Elite required' : 'Couldn’t load Custom Practice.'}</Text>
          <Text style={styles.centerBody}>{signIn ? 'Custom Practice is part of Pack One Elite.' : locked ? 'Elite lets you choose your sets and the spots you want to practice.' : 'Check your connection and try again.'}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => signIn ? router.push({ pathname: '/account', params: { returnTo: 'practice' } }) : locked ? router.push('/membership') : void refresh()}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>{signIn ? 'Sign in or create an account' : locked ? 'Membership' : 'Try again'}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const preset = activePreset(filters);
  const hasFilters = filtersReady && Object.keys(filters).length > 0;
  const playable = setIds.length > 0 && (!hasFilters || count?.kind === 'match');
  const status = !setIds.length ? 'Choose at least one set.'
    : !hasFilters ? 'No filters chosen. You’ll get any picks from these sets.'
      : !count ? 'Checking matching picks…'
        : count.kind === 'match' ? `${matchCountText(count.picks)} these filters.`
          : count.kind === 'not-enough' ? NOT_ENOUGH_PICKS : count.message;

  const toggleSet = (setId: string) => setSetIds((current) => current.includes(setId) ? current.filter((id) => id !== setId) : [...current, setId]);
  const choosePreset = (id: string) => {
    const chosen = FILTER_PRESETS.find((item) => item.id === id);
    if (!chosen) return;
    const next = preset === id ? {} : knownFilters(chosen.filters);
    setFilters(next);
    setOpen((current) => ({ ...current, ...Object.fromEntries(FILTER_GROUPS.map((group) => [group.id, current[group.id] || filterKeys(group.id).some((key) => next[key]?.length)])) }));
  };
  const start = () => {
    if (!playable) return;
    // "Latest set only" is saved as no sets, so it follows the next release instead of pinning today's set.
    void saveCustomPractice({ setIds: latestOnly ? [] : setIds, filters: filtersReady ? filters : {} });
    router.push({
      pathname: '/draft-run',
      params: { mode: 'practice', environment: 'mixed', setIds: setIds.join(','), ...(hasFilters ? { filters: encodeFilters(filters) } : {}) },
    });
  };
  const pickerRule = filtersReady && picker ? FILTER_CATALOG[picker] : null;
  // The latest set leads; every other set lives in the Choose sets sheet, like the web dialog.
  const latest = load.sets[0]?.set_id ?? null;
  const latestOnly = setIds.length === 1 && setIds[0] === latest;
  const chosenNames = load.sets.filter((set) => setIds.includes(set.set_id)).map((set) => set.set_name);
  const setsSummary = setSummary(chosenNames, load.sets.length);
  const setsNote = setNote(chosenNames, load.sets.length, latestOnly);
  const openSets = () => { setSetSearch(''); setSetsSheet(true); };
  const term = setSearch.trim().toLowerCase();
  const visibleSets = term ? load.sets.filter((set) => `${set.set_name} ${set.set_id}`.toLowerCase().includes(term)) : load.sets;

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Text style={styles.eyebrow}>ELITE PRACTICE</Text>
        <Text accessibilityRole="header" style={styles.title}>Custom Practice</Text>
        <Text style={styles.body}>Choose your sets, then pick the spots you want to practice. You’ll get eight picks that match.</Text>

        <Text style={styles.sectionLabel}>SETS</Text>
        <View style={styles.setPick}>
          <Text accessibilityLiveRegion="polite" style={styles.setPickName}>{setsSummary}</Text>
          {setsNote ? <Text style={styles.note}>{setsNote}</Text> : null}
          <View style={styles.setPickActions}>
            <Pressable accessibilityRole="button" accessibilityHint="Opens the list of sets" onPress={openSets} style={styles.setPickButton}>
              <Text style={styles.secondaryButtonText}>{latestOnly ? 'Choose other sets' : 'Change sets'}</Text>
            </Pressable>
            {latest && !latestOnly ? (
              <Pressable accessibilityRole="button" onPress={() => setSetIds([latest])} style={styles.textButton}>
                <Text style={styles.backLinkText}>Latest set only</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {!filtersReady ? <View style={styles.group}><Text style={styles.body}>{SETS_ONLY_UPDATING}</Text><Pressable accessibilityRole="button" onPress={() => void checkReadiness()} style={styles.secondaryButton}><Text style={styles.secondaryButtonText}>Check again</Text></Pressable></View> : <>
        <Text style={styles.sectionLabel}>PRESETS</Text>
        <View style={styles.wrap}>
          {FILTER_PRESETS.map((item) => {
            const selected = preset === item.id;
            return (
              <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => choosePreset(item.id)}
                style={[styles.chip, selected && styles.selected]}>
                <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{item.label}</Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={styles.sectionLabel}>FILTERS</Text>
        <View>
          {FILTER_GROUPS.map((group) => {
            const keys = filterKeys(group.id);
            if (!keys.length) return null;
            const active = keys.filter((key) => filters[key]?.length).length;
            const expanded = Boolean(open[group.id]);
            return (
              <View key={group.id} style={styles.group}>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
                  accessibilityLabel={`${group.label}${active ? `, ${active} selected` : ''}`}
                  onPress={() => setOpen((current) => ({ ...current, [group.id]: !expanded }))} style={styles.groupHeader}>
                  <Text style={[styles.groupTitle, styles.grow]}>{group.label}</Text>
                  {active ? <Text style={styles.groupMeta}>{active} selected</Text> : null}
                  <Chevron up={expanded} />
                </Pressable>
                {expanded ? keys.map((key) => {
                  const rule = FILTER_CATALOG[key];
                  if (!rule) return null;
                  const chosen = filters[key] ?? [];
                  return (
                    <View key={key} style={styles.filter}>
                      <Text style={styles.filterLabel}>{rule.label}</Text>
                      {rule.note ? <Text style={styles.note}>{rule.note}</Text> : null}
                      {rule.choice === 'single' ? (
                        // One choice from a mid-length list: a picker row that opens a list, like a dropdown.
                        <Pressable accessibilityRole="button" accessibilityLabel={`${rule.label}: ${rule.options?.find((o) => o.value === chosen[0])?.label ?? 'Any'}`}
                          onPress={() => setPicker(key)} style={styles.select}>
                          <Text style={[styles.optionText, styles.grow]}>{rule.options?.find((o) => o.value === chosen[0])?.label ?? 'Any'}</Text>
                          <Chevron up={false} />
                        </Pressable>
                      ) : SEARCH_KIND[rule.choice] ? (
                        <SearchFilter filterKey={key} label={rule.label} placeholder={rule.choice === 'type-search' ? 'Search creature types' : 'Search card names'}
                          kind={SEARCH_KIND[rule.choice]!} session={load.session} setIds={setIds} chosen={chosen}
                          onChange={(values) => setFilters((current) => withValues(current, key, values))} />
                      ) : (
                        <View style={styles.wrap}>
                          {(rule.options ?? []).map((option) => {
                            const checked = chosen.includes(option.value);
                            return (
                              <Pressable key={option.value} accessibilityRole="checkbox" accessibilityState={{ checked }}
                                onPress={() => setFilters((current) => toggleValue(current, key, option.value))}
                                style={[styles.checkChip, checked && styles.selected]}>
                                <View style={[styles.box, checked && styles.boxChecked]}>{checked ? <Text style={styles.tick}>✓</Text> : null}</View>
                                <Text style={styles.chipText}>{option.label}</Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      )}
                    </View>
                  );
                }) : null}
              </View>
            );
          })}
        </View>
        </>}
        <Pressable accessibilityRole="link" onPress={() => router.back()} style={styles.backLink}>
          <Text style={styles.backLinkText}>Back to Practice</Text>
        </Pressable>
      </ScrollView>

      <View style={styles.footer}>
        <Text accessibilityLiveRegion="polite" style={[styles.status, (count?.kind === 'not-enough' || count?.kind === 'match') && hasFilters && styles.statusStrong]}>{status}</Text>
        <View style={styles.actions}>
          {filtersReady ? <Pressable accessibilityRole="button" onPress={() => setFilters({})} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Clear filters</Text>
          </Pressable> : null}
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !playable }} disabled={!playable} onPress={start}
            style={[styles.primaryButton, styles.actionButton, !playable && styles.disabled]}>
            <Text style={styles.primaryButtonText}>Start practice</Text>
          </Pressable>
        </View>
      </View>

      <Modal visible={Boolean(pickerRule)} transparent animationType="fade" onRequestClose={() => setPicker(null)}>
        <Pressable accessibilityLabel="Close" style={styles.scrim} onPress={() => setPicker(null)}>
          <View accessibilityViewIsModal style={styles.sheet}>
            <Text accessibilityRole="header" style={styles.groupTitle}>{pickerRule?.label}</Text>
            <ScrollView>
              {[{ value: '', label: 'Any' }, ...(pickerRule?.options ?? [])].map((option) => {
                const selected = (filters[picker ?? '']?.[0] ?? '') === option.value;
                return (
                  <Pressable key={option.value || 'any'} accessibilityRole="radio" accessibilityState={{ checked: selected }}
                    onPress={() => { if (picker) setFilters((current) => withValues(current, picker, option.value ? [option.value] : [])); setPicker(null); }}
                    style={[styles.radioRow, selected && styles.selected]}>
                    <Text style={[styles.optionText, selected && styles.chipTextSelected]}>{option.label}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>

      <Modal visible={setsSheet} transparent animationType="slide" onRequestClose={() => setSetsSheet(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.scrim}>
          <Pressable accessibilityLabel="Close" style={StyleSheet.absoluteFill} onPress={() => setSetsSheet(false)} />
          <View accessibilityViewIsModal style={[styles.sheet, styles.setSheet]}>
            <View style={styles.sheetHead}>
              <Text accessibilityRole="header" style={[styles.sheetTitle, styles.grow]}>Choose sets</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => setSetsSheet(false)} style={styles.closeButton}>
                <Text accessibilityElementsHidden importantForAccessibility="no" style={styles.closeText}>×</Text>
              </Pressable>
            </View>
            <TextInput value={setSearch} onChangeText={setSetSearch} placeholder="Search sets" placeholderTextColor={themeColor('muted')}
              accessibilityLabel="Search sets" autoCorrect={false} autoCapitalize="none" style={styles.input} />
            <View style={styles.actions}>
              <Pressable accessibilityRole="button" onPress={() => setSetIds(load.sets.map((set) => set.set_id))} style={styles.secondaryButton}>
                <Text style={styles.secondaryButtonText}>All sets</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => setSetIds([])} style={styles.secondaryButton}>
                <Text style={styles.secondaryButtonText}>Clear</Text>
              </Pressable>
            </View>
            <ScrollView style={styles.grow} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
              {visibleSets.map((set) => {
                const checked = setIds.includes(set.set_id);
                return (
                  <Pressable key={set.set_id} accessibilityRole="checkbox" accessibilityState={{ checked }}
                    accessibilityLabel={set.set_id === latest ? `${set.set_name}, latest set` : set.set_name}
                    onPress={() => toggleSet(set.set_id)} style={[styles.checkRow, checked && styles.selected]}>
                    <View style={[styles.box, checked && styles.boxChecked]}>{checked ? <Text style={styles.tick}>✓</Text> : null}</View>
                    <Text style={[styles.optionText, styles.grow]}>{set.set_name}</Text>
                    {set.set_id === latest ? <Text style={styles.tag}>Latest</Text> : null}
                  </Pressable>
                );
              })}
              {visibleSets.length ? null : <Text style={styles.note}>No sets match. Try another name.</Text>}
            </ScrollView>
            <View style={styles.sheetFoot}>
              <Text style={[styles.note, styles.grow]}>{setIds.length === 1 ? '1 set chosen' : `${setIds.length} sets chosen`}</Text>
              <Pressable accessibilityRole="button" onPress={() => setSetsSheet(false)} style={[styles.primaryButton, styles.doneButton]}>
                <Text style={styles.primaryButtonText}>Done</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

function Chevron({ up }: { up: boolean }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.chevronSlot}>
      <View style={[styles.chevron, up && styles.chevronUp]} />
    </View>
  );
}

function SearchFilter({ filterKey, label, placeholder, kind, session, setIds, chosen, onChange }: {
  filterKey: string; label: string; placeholder: string; kind: 'card' | 'creature-type';
  session: MobileSession; setIds: string[]; chosen: string[]; onChange: (values: string[]) => void;
}) {
  const [term, setTerm] = useState('');
  const [found, setFound] = useState<{ q: string; values?: string[]; message?: string } | null>(null);
  const seq = useRef(0);
  const q = term.trim();
  useEffect(() => {
    const mine = ++seq.current;
    if (q.length < 2 || !setIds.length) return;
    const timer = setTimeout(() => {
      searchPracticeFilterValues(session, { kind, setIds, q })
        .then(({ values }) => { if (mine === seq.current) setFound({ q, values: values.map((v) => v.value) }); })
        .catch((error: unknown) => { if (mine === seq.current) setFound({ q, message: filterErrorMessage(error, 'Couldn’t search. Try again.') }); });
    }, 250);
    return () => clearTimeout(timer);
  }, [session, kind, setIds, q]);
  // Results only show for the search that produced them.
  const results = found && found.q === q && q.length >= 2 && setIds.length ? found : null;
  const fresh = results?.values ? results.values.filter((value) => !chosen.includes(value)) : [];
  return (
    <View style={styles.searchBox} testID={`search-${filterKey}`}>
      <TextInput value={term} onChangeText={setTerm} placeholder={placeholder} placeholderTextColor={themeColor('muted')}
        accessibilityLabel={`${label}: ${placeholder.toLowerCase()}`} autoCorrect={false} autoCapitalize="none" style={styles.input} />
      {results ? (
        results.message ? <Text style={styles.note}>{results.message}</Text>
          : fresh.length ? (
            <View style={styles.wrap}>
              {fresh.map((value) => (
                <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Add ${value}`}
                  onPress={() => { onChange([...new Set([...chosen, value])].slice(0, 32)); setTerm(''); }} style={styles.chip}>
                  <Text style={styles.chipText}>{value}</Text>
                </Pressable>
              ))}
            </View>
          ) : <Text style={styles.note}>No matches in these sets.</Text>
      ) : null}
      {chosen.length ? (
        <View style={styles.wrap}>
          {chosen.map((value) => (
            <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Remove ${value}`}
              onPress={() => onChange(chosen.filter((v) => v !== value))} style={[styles.chip, styles.selected, styles.chosenChip]}>
              <Text style={styles.chipTextSelected}>{value}</Text>
              <Text accessibilityElementsHidden importantForAccessibility="no" style={styles.chipTextSelected}>×</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = themedStyles(StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.page },
  page: { padding: spacing.md, paddingBottom: spacing.xl, gap: spacing.sm, alignSelf: 'center', width: '100%', maxWidth: 860 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, gap: spacing.md },
  centerTitle: { color: colors.ink, fontSize: 26, lineHeight: 31, fontWeight: '800', textAlign: 'center' },
  centerBody: { color: colors.muted, fontSize: 15, lineHeight: 22, textAlign: 'center' },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  title: { color: colors.ink, fontSize: 30, lineHeight: 34, fontWeight: '800', letterSpacing: -0.7 },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  sectionLabel: { color: colors.muted, fontSize: 12, fontWeight: '800', letterSpacing: 1.2, marginTop: spacing.md },
  list: { gap: spacing.sm },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  checkRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  checkChip: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  chip: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  chosenChip: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  selected: { borderColor: colors.accent, backgroundColor: colors.accentSoft },
  box: { width: 20, height: 20, borderWidth: 1.5, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  boxChecked: { borderColor: colors.accentDark, backgroundColor: colors.accentDark },
  tick: { color: '#fff', fontSize: 13, lineHeight: 15, fontWeight: '800' },
  optionText: { color: colors.ink, fontSize: 16, flexShrink: 1 },
  chipText: { color: colors.ink, fontSize: 15 },
  chipTextSelected: { color: colors.accentDark, fontSize: 15, fontWeight: '700' },
  group: { borderTopWidth: 1, borderColor: colors.line },
  groupHeader: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 12 },
  groupTitle: { color: colors.ink, fontSize: 17, fontWeight: '800', flexShrink: 1 },
  grow: { flex: 1 },
  alignEnd: { textAlign: 'right' },
  setPick: { gap: spacing.xs, padding: spacing.md, borderWidth: 1, borderColor: colors.accent, backgroundColor: colors.accentSoft },
  setPickName: { color: colors.ink, fontSize: 18, fontWeight: '800' },
  setPickActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md, marginTop: spacing.sm },
  setPickButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface },
  textButton: { minHeight: 48, justifyContent: 'center' },
  setSheet: { height: '88%', maxHeight: '88%', paddingBottom: spacing.md },
  sheetHead: { flexDirection: 'row', alignItems: 'center' },
  sheetTitle: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  closeButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: colors.ink, fontSize: 30, lineHeight: 32 },
  tag: { color: colors.accentDark, fontSize: 12, fontWeight: '800', paddingHorizontal: spacing.sm, paddingVertical: 2, borderWidth: 1, borderColor: colors.accentDark },
  sheetFoot: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingTop: spacing.sm, borderTopWidth: 1, borderColor: colors.line },
  doneButton: { minWidth: 120 },
  groupMeta: { color: colors.muted, fontSize: 14 },
  chevronSlot: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  chevron: { width: 9, height: 9, marginTop: -4, borderRightWidth: 2, borderBottomWidth: 2, borderColor: colors.ink, transform: [{ rotate: '45deg' }] },
  chevronUp: { marginTop: 4, transform: [{ rotate: '-135deg' }] },
  filter: { gap: spacing.sm, marginBottom: spacing.md },
  filterLabel: { color: colors.ink, fontSize: 15, fontWeight: '800' },
  note: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  select: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  searchBox: { gap: spacing.sm },
  input: { minHeight: 48, paddingHorizontal: spacing.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, color: colors.ink, fontSize: 16 },
  backLink: { minHeight: 48, justifyContent: 'center', marginTop: spacing.md },
  backLinkText: { color: colors.muted, fontSize: 15, textDecorationLine: 'underline' },
  footer: { borderTopWidth: 2, borderColor: colors.ink, backgroundColor: colors.page, paddingHorizontal: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.md, gap: spacing.sm },
  status: { color: colors.ink, fontSize: 15, lineHeight: 21 },
  statusStrong: { fontWeight: '800' },
  actions: { flexDirection: 'row', gap: spacing.sm },
  actionButton: { flex: 1 },
  secondaryButton: { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface },
  secondaryButtonText: { color: colors.ink, fontSize: 16, fontWeight: '800' },
  primaryButton: { minHeight: 48, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.lg },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  disabled: { opacity: 0.42 },
  scrim: { flex: 1, backgroundColor: 'rgba(16,24,32,0.45)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '75%', backgroundColor: colors.page, padding: spacing.md, paddingBottom: spacing.xl, gap: spacing.sm },
  radioRow: { minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.md, borderWidth: 1, borderColor: 'transparent' },
}));

export default withAppTheme(CustomPracticeScreen);
