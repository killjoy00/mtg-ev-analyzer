import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const [
  draftApi,
  draftScreen,
  leaderboardApi,
  leaderboardScreen,
  linking,
  howToScreen,
  scoringScreen,
  accountScreen,
  accountProfileScreen,
  accountSecurityScreen,
  accountDeleteScreen,
  accountStateHook,
  accountLayout,
  homeScreen,
  careerScreen,
  sectionTabs,
  publicProfileScreen,
  webHowTo,
  webScoring,
] = await Promise.all([
  readFile(new URL('../mobile/src/api/draftRun.ts', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/draft-run.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/api/leaderboard.ts', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/screens/leaderboard.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/linking.ts', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/screens/how-to.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/scoring.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/account.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/account-profile.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/account-security.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/account-delete.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/hooks/useAccountState.ts', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/_layout.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/screens/index.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/screens/career.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/src/components/MyPackSectionTabs.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../mobile/app/profile.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../how-it-works/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../scoring/index.html', import.meta.url), 'utf8'),
]);

const nativeShare = await readFile(new URL('../mobile/src/dailyShare.ts', import.meta.url), 'utf8');

test('native Draft Run keeps web feedback and result-review parity', () => {
  assert.match(draftApi, /DraftRunRanking/);
  assert.match(draftApi, /consensusSupport/);
  assert.match(draftApi, /modelTargetDisagreement/);
  assert.match(draftApi, /createDraftRunShare/);
  assert.match(draftApi, /submitDraftRunDecisionReport/);
  assert.match(draftApi, /\/report/);
  assert.match(draftScreen, /Why this score\?/);
  assert.match(draftScreen, /Review the pack/);
  // Report dialog copy matches openDecisionReport in draft-run-product.mjs.
  assert.match(draftScreen, /Does something look wrong\? Let me know\./);
  assert.match(draftScreen, /Tell me what you noticed\./);
  assert.match(draftScreen, /The draft context looks wrong/);
  assert.match(draftScreen, /The card or image looks wrong/);
  assert.match(draftScreen, /The pick or score looks wrong/);
  assert.match(draftScreen, /Something isn’t working/);
  assert.match(draftScreen, /Anything else\?/);
  assert.match(draftScreen, /Thanks for letting me know\./);
  assert.match(draftApi, /Application\.nativeApplicationVersion/);
  assert.match(draftApi, /Application\.nativeBuildVersion/);
  assert.match(draftApi, /import \* as Application from 'expo-application'/);
  assert.match(draftApi, /import \{ Platform \} from 'react-native'/);
  assert.match(draftApi, /const os = Platform\?\.OS/);
  assert.match(draftApi, /os === 'ios' \|\| os === 'android'/);
  assert.doesNotMatch(draftApi, /import\('expo-application'\)|import\('react-native'\)/);
  // The reveal, scoring copy and share text come from native mirrors of the
  // web modules; mobile/tests/reveal-parity.test.mjs runs both side by side.
  assert.match(draftScreen, /revealCardChoices/);
  assert.match(draftScreen, /SCORING_COPY/);
  assert.match(draftScreen, /loadTrophyDeck/);
  assert.match(draftScreen, /Compare all/);
  assert.match(draftScreen, /Your \{run\.run_length\} picks/);
  assert.match(draftScreen, /\/open\/shared\/\?id=\$\{/);
  assert.match(draftScreen, /dailySetShareText/);
  assert.match(nativeShare, /🟩/);
  assert.match(nativeShare, /Play this run and compare/);
  assert.match(nativeShare, /SHORT_SHARE_PATHS/);
});

test('native leaderboard uses current competitive season semantics', () => {
  assert.match(leaderboardApi, /'daily' \| 'week' \| 'season' \| 'all'/);
  assert.doesNotMatch(leaderboardApi, /'month'/);
  assert.match(leaderboardScreen, /This season/);
  assert.match(leaderboardScreen, /Season ·/);
  assert.doesNotMatch(leaderboardScreen, /label: 'Month'/);
  assert.match(linking, /requestedPeriod === 'month' \? 'season'/);
  assert.match(linking, /canonicalPeriod/);
});


function normalizeMarkupText(value) {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&rsquo;/g, '’')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

test('native instructional copy preserves current web Daily eligibility semantics', async () => {
  const webHowToText = normalizeMarkupText(webHowTo);
  const webScoringText = normalizeMarkupText(webScoring);
  // Native carries the published wording itself, so each sentence must match.
  for (const sentence of [
    'Pick one of three Dailies.',
    'If you already finished a Daily as a guest, you can still sign in before midnight Pacific and add your score.',
  ]) {
    assert.ok(webHowToText.includes(sentence), sentence);
    assert.ok(howToScreen.includes(sentence), sentence);
  }
  const scoringSentence = 'Played as a guest? You can still add your first completed attempt by signing in before the Daily resets at midnight Pacific.';
  assert.ok(webScoringText.includes(scoringSentence));
  assert.ok(scoringScreen.includes(scoringSentence));
  assert.doesNotMatch(scoringScreen, /requires an authenticated account when starting/);

  assert.doesNotMatch(leaderboardScreen, /validated to an eligible account/, 'Leaderboard should not introduce native-only eligibility copy');
  const addScoreSentence = 'Sign in or make a free account to add this score to today’s leaderboard.';
  assert.ok((await readFile(new URL('../growth.mjs', import.meta.url), 'utf8')).includes(addScoreSentence));
  assert.ok(accountScreen.includes(addScoreSentence));
  assert.doesNotMatch(leaderboardScreen, /signed-in Pack One Daily runs/);
  assert.match(accountScreen, /website and in the mobile apps/);
});


test('web and native scoring explanations remain model-neutral', () => {
  for (const text of [normalizeMarkupText(webScoring), scoringScreen]) {
    assert.ok(text.includes('Other cards can earn up to 95 points. The more strongly the model supports your card relative to its top pick, the more points you earn. The model predicts picks, not wins.'));
    assert.ok(text.includes('Match what the trophy drafter took and you get 100.'));
    assert.ok(text.includes('The model learns from real drafting choices, but it can miss things.'));
    assert.ok(text.includes('Model’s top pick: Card A: 95.'));
    assert.doesNotMatch(text, /A partial-credit example|half as likely|90% as likely|gets 48 points|gets 86/);
  }
  for (const text of [normalizeMarkupText(webHowTo), howToScreen]) {
    assert.ok(text.includes('Other cards can earn up to 95 points, depending on how strongly the model supports them relative to its top pick.'));
    assert.match(text, /Matching the trophy drafter earns 100 points\s*\./);
    assert.ok(text.includes("The model isn't always right either."));
  }
});


test('My Pack One keeps Stats, Insights and Settings in accessible section tabs', () => {
  assert.match(careerScreen, /<MyPackSectionTabs active="stats" \/>/);
  for (const label of ['Stats', 'Insights', 'Settings']) {
    assert.ok(sectionTabs.includes("label: '" + label + "'"), 'Missing section: ' + label);
  }
  assert.match(sectionTabs, /accessibilityRole="tab"/);
  assert.match(sectionTabs, /accessibilityState=\{\{ selected \}\}/);
  assert.match(sectionTabs, /router\.push\('\/account'\)/);
  assert.match(sectionTabs, /fontScale/);
});

test('native Account keeps auth on /account and splits signed-in management into flat routes', () => {
  assert.match(accountScreen, /<SettingsRow title="Profile"/);
  assert.match(accountScreen, /router\.push\('\/account-profile'\)/);
  assert.match(accountScreen, /router\.push\('\/membership'\)/);
  assert.match(accountScreen, /router\.push\('\/account-security'\)/);
  assert.doesNotMatch(accountScreen, /router\.push\('\/account-delete'\)/);
  assert.match(accountSecurityScreen, /router\.push\('\/account-delete'\)/);
  assert.match(accountProfileScreen, /Shown on Daily leaderboards and your public profile\./);
  assert.match(accountSecurityScreen, /Changing your password signs you out on every device\./);
  assert.match(accountDeleteScreen, /Deleting your Pack One account does not cancel subscriptions\./);
  assert.match(accountStateHook, /useFocusEffect/);
  assert.match(accountStateHook, /generation\.current/);
  assert.match(accountLayout, /name="account-profile" options=\{\{ title: 'Profile' \}\}/);
  assert.match(accountLayout, /name="account-security" options=\{\{ title: 'Account & security' \}\}/);
  assert.match(accountLayout, /name="account-delete" options=\{\{ title: 'Delete account' \}\}/);
  assert.match(homeScreen, /name_not_allowed/);
  assert.match(homeScreen, /That display name is not allowed\. Choose another to join Daily leaderboards\./);
  assert.match(homeScreen, /Choose a different display name\. That one is already taken\./);
  assert.match(homeScreen, /\{isComplete \? 'View result' : 'Play'\}/);
  assert.match(homeScreen, /isComplete \? styles\.secondaryButton : styles\.primaryButton/);
  assert.match(homeScreen, /minHeight: 48/, 'Daily buttons keep a 48px accessible tap target');
  assert.doesNotMatch(homeScreen, /View Leaders/);
  assert.doesNotMatch(homeScreen, /Explore Practice/);
  assert.doesNotMatch(homeScreen, /of 3 complete/, 'The Daily home shows no completion count');
  assert.match(accountProfileScreen, /if \(!account \|\| !profile\)/);
  assert.match(accountSecurityScreen, /if \(!account\)/);
  assert.match(accountDeleteScreen, /if \(!account\)/);
  assert.match(accountProfileScreen, />Retry</);
  assert.match(accountSecurityScreen, />Retry</);
  assert.match(accountDeleteScreen, />Retry</);
  assert.match(accountProfileScreen, /onPress=\{\(\) => void refresh\(\)\}/);
  assert.match(accountSecurityScreen, /onPress=\{\(\) => void refresh\(\)\}/);
  assert.match(accountDeleteScreen, /onPress=\{\(\) => void refresh\(\)\}/);
  assert.match(accountStateHook, /clearEnrichment\(\);\n\s+setMessage\(error instanceof Error/);
  assert.equal((publicProfileScreen.match(/router\.replace\(\{\s*pathname: '\/account'/g)||[]).length,2);
  assert.match(publicProfileScreen, /pendingActionShown=useRef\(false\)/);
});
