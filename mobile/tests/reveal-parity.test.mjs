import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// The native app mirrors a few small web modules instead of bundling DOM code.
// These checks run both implementations on the same inputs so the copy, links
// and decisions cannot drift apart silently.
const require = createRequire(import.meta.url);
const { compileModule } = require('./support/compile-module.cjs');
const native = (file) => compileModule(file, {});

const webReveal = await import('../../draft-run-reveal.mjs');
const webFeedback = await import('../../draft-run-feedback.mjs');
const webShare = await import('../../share-cards.mjs');
const webToday = await import('../../today-status.mjs');
const webGuides = await import('../../set-guides.mjs');
const { gameDateKey } = await import('../../game-date.mjs');

const reveal = native('src/reveal.ts');
const drafter = native('src/trophyDrafter.ts');
const share = native('src/dailyShare.ts');
const clock = native('src/dailyClock.ts');
const guides = native('src/setGuides.ts');

const ranking = [
  { id: 'a', name: 'A', support: 0.46, score: 95 },
  { id: 'b', name: 'B', support: 0.24, score: 100 },
  { id: 'c', name: 'C', support: 0.11, score: 70 },
  { id: 'd', name: 'D', support: null, score: 10 },
  { id: 'e', name: 'E', support: 0.05, score: 40 },
];
const answers = [
  { selectedId: 'c', historicalId: 'b', ranking },
  { selectedId: 'b', historicalId: 'b', ranking },
  { selectedId: 'a', historicalId: 'b', ranking },
  { selectedId: 'e', historicalId: 'a', ranking },
  { selectedId: 'a', historicalId: null, ranking },
  { selectedId: 'a', historicalId: 'b', ranking: [] },
];

test('reveal card choices and support labels match draft-run-reveal.mjs', () => {
  assert.equal(reveal.revealCardChoices, webReveal.revealCardChoices);
  assert.deepEqual(reveal.revealCardChoices(answers[3]).map(row => row.id), ['a', 'e', 'b']);
  assert.deepEqual(reveal.revealCardChoices(answers[1]).map(row => row.id), ['b', 'a', 'c']);
  assert.equal(reveal.scoreRankLabel(answers[0]), 'Your pick ranked 3rd out of 5 cards.');
  assert.equal(reveal.scoreRankLabel({ ...answers[0], score: 0 }), '');
  for (const [support, leader] of [[0.24, 0.46], [0.46, 0.46], [null, 0.46], [0.2, 0], [0.0001, 0.46], [0, 0.46], ['x', 1]]) {
    assert.equal(reveal.modelSupportLabel(support, leader), webReveal.modelSupportLabel(support, leader));
  }
  for (const answer of answers) assert.equal(reveal.scoreRankLabel(answer), webReveal.scoreRankLabel(answer));
  assert.equal(reveal.modelSupportLabel(0.0001, 0.46), '<1%');
});

test('reveal sentences match draft-run-feedback.mjs', () => {
  for (const answer of [
    { historicalMatch: true, historicalName: 'B', selectedName: 'B' },
    { historicalMatch: false, historicalName: 'B', selectedName: 'C' },
    { historicalMatch: false, historicalName: null, selectedName: '' },
  ]) {
    assert.equal(reveal.trophyRevealSentence(answer), webFeedback.trophyRevealSentence(answer));
    assert.equal(reveal.compactRevealFeedback(answer), webFeedback.compactDraftRunFeedback(answer));
  }
  const markup = webFeedback.consensusFeedback({ consensusName: 'A', ranking });
  assert.ok(markup.includes(reveal.SCORING_COPY), 'scoring copy');
  assert.ok(markup.includes(reveal.MODEL_NOTE), 'model note');
});

test('matching Daily peer picks show one percentage and retain the sample size', () => {
  const match = { historicalMatch: true };
  const miss = { historicalMatch: false };
  const stats = { available: true, players: 30, matching_pick_pct: 17, trophy_pick_pct: 17 };
  const expected = 'You matched the trophy drafter, along with 17% of players. (30 players)';
  assert.equal(webFeedback.dailyPeerStatsText(match, stats), expected);
  assert.equal(reveal.dailyPeerStatsText(match, stats), expected);
  const different = { ...stats, matching_pick_pct: 37 };
  assert.equal(webFeedback.dailyPeerStatsText(miss, different), '37% of players picked this · 17% matched the trophy drafter (30 players)');
  assert.equal(reveal.dailyPeerStatsText(miss, different), '37% of players picked this · 17% matched the trophy drafter (30 players)');
  assert.match(webFeedback.dailyPeerStatsText(miss, stats), /17% of players picked this · 17% matched/, 'equal rates do not imply a trophy match');
  assert.match(reveal.dailyPeerStatsText(miss, stats), /17% of players picked this · 17% matched/, 'equal rates do not imply a trophy match');
});

test('trophy drafter facts and sentences match draft-run-feedback.mjs', () => {
  for (const answer of [
    { trophyDrafter: { record: '7–2', winRate: 62, rank: null } },
    { trophyDrafter: { record: '7–0', winRate: null, rank: 'Mythic' } },
    { trophyDrafter: { record: 'bad', winRate: 49, rank: 'Gold' } },
    { trophyRecord: 'went 7–1' },
    { trophyRecord: 'has a 64% win rate' },
    { trophyRecord: 'reached Diamond rank' },
    {},
  ]) {
    const facts = drafter.trophyDrafterFacts(answer);
    assert.deepEqual(facts, webFeedback.trophyDrafterFacts(answer));
    assert.deepEqual(drafter.trophyDrafterSentences(facts), webFeedback.trophyDrafterSentences(facts));
  }
});

const day = '2026-11-07';
const runAnswers = [100, 90, 70, 30, 0, 100, 86, 60].map((score, index) => ({ score, historicalMatch: index === 0 || index === 5 }));
const completeRun = (environment, overrides = {}) => ({ id: `${environment}-run`, environment, day, score: 67, complete: true, run_length: 8, answers: runAnswers, ...overrides });

test('short game dates use the saved Pacific day, including DST and missing dates', () => {
  for (const [instant, expected, label] of [
    ['2026-03-08T07:59:00Z','2026-03-07','Mar 7'],
    ['2026-03-08T08:00:00Z','2026-03-08','Mar 8'],
    ['2026-11-01T06:59:00Z','2026-10-31','Oct 31'],
    ['2026-11-01T07:00:00Z','2026-11-01','Nov 1'],
    ['2026-12-12T07:59:00Z','2026-12-11','Dec 11'],
    ['2026-12-12T08:00:00Z','2026-12-12','Dec 12'],
  ]) {
    assert.equal(clock.pacificDay(new Date(instant)), expected);
    assert.equal(share.shareDate(expected), label);
    assert.equal(webShare.shareDate(expected), label);
  }
  for(const invalid of [null, undefined, '', '2026-02-30', '2026-13-01']) {
    assert.equal(share.shareDate(invalid), '');
    assert.equal(webShare.shareDate(invalid), '');
  }
});

test('creator, friend and Practice shares agree across platforms without spoilers', () => {
  const run = completeRun('mixed', { day: null, score: 0 });
  const creator = { ...run, comparison: { kind: 'creator', name: 'Fixture Creator', creator_matches: 0, trophy_matches: 0 } };
  const friend = { ...run, comparison: { kind: 'friend', name: 'Fixture Friend', exact: true } };
  for (const [item, pattern] of [[creator, /trying to beat Fixture Creator[\s\S]*0\/8 creator picks matched · 0\/8 trophy picks matched/], [friend, /Shared run/], [run, /Practice/]]) {
    const text = webShare.draftRunShareText(item);
    assert.match(text, pattern);
    assert.equal(share.draftRunShareText(item), text);
    assert.match(text, /0\/100/);
    if(item !== run) assert.doesNotMatch(text, /Practice/);
  }
});

test('Daily share text and short links match share-cards.mjs', () => {
  for (const environment of ['mixed', 'powered-cube', 'latest', 'unknown']) {
    const run = completeRun(environment);
    assert.equal(share.dailyShareUrl(run), webShare.dailyShareUrl(run));
    assert.equal(share.draftRunShareText(run), webShare.draftRunShareText(run));
    const practice = { ...run, day: null };
    assert.equal(share.draftRunShareText(practice), webShare.draftRunShareText(practice));
  }
  assert.throws(() => share.dailyShareUrl({ day: null, environment: 'mixed' }), /Daily date/);
  assert.equal(share.shareDate(day), webShare.shareDate(day));
  assert.deepEqual(share.pickGrades(runAnswers), webShare.pickGrades(runAnswers));
});

test('the three-Daily share retains web selection and copy parity with the new native display order', () => {
  const history = [
    { date: day, mode: 'draft_run', set_id: 'mixed', run_id: '11111111-1111-4111-8111-111111111111' },
    { date: day, mode: 'draft_run', set_id: 'powered-cube', run_id: '22222222-2222-4222-8222-222222222222' },
    { date: day, mode: 'draft_run', set_id: 'latest', run_id: '33333333-3333-4333-8333-333333333333' },
    { date: '2026-11-06', mode: 'draft_run', set_id: 'latest', run_id: '44444444-4444-4444-8444-444444444444' },
  ];
  for (const current of [{ day, environment: 'latest' }, { day, environment: 'mixed' }, { day: null, environment: 'mixed' }, { day, environment: 'other' }]) {
    const nativeIds = share.dailySetRunIds(history, current);
    const webIds = webShare.dailySetRunIds(history, current);
    const expected = current.day && ['mixed', 'latest', 'powered-cube'].includes(current.environment)
      ? ['mixed', 'latest', 'powered-cube'].filter((id) => id !== current.environment)
        .map((id) => history.find((row) => row.date === current.day && row.set_id === id).run_id)
      : null;
    assert.deepEqual(nativeIds, expected);
    assert.deepEqual(nativeIds?.slice().sort() ?? null, webIds?.slice().sort() ?? null);
  }
  assert.deepEqual(share.dailySetRunIds(history.slice(1), { day, environment: 'latest' }), webShare.dailySetRunIds(history.slice(1), { day, environment: 'latest' }));
  const set = [completeRun('latest'), completeRun('mixed', { score: 80 }), completeRun('powered-cube', { score: 55 })];
  const ordered = share.dailySetShareRuns(set);
  assert.deepEqual(ordered, [set[1], set[0], set[2]]);
  assert.deepEqual(new Set(ordered), new Set(webShare.dailySetShareRuns(set)));
  assert.equal(share.dailySetShareText(ordered), webShare.dailySetShareText(ordered));
  assert.deepEqual(share.dailySetShareText(ordered).split('\n').slice(1).map((row) => row.split(' ').slice(0, -2).join(' ')),
    ['Draft Run', 'Latest Set', 'Powered Cube']);
  for (const broken of [set.slice(0, 2), [set[0], set[1], { ...set[2], day: '2026-11-06' }], [set[0], set[1], { ...set[2], complete: false }], [set[0], set[0], set[1]]]) {
    assert.equal(share.dailySetShareRuns(broken), webShare.dailySetShareRuns(broken));
  }
});

test('next unfinished follows the new native order; other Daily checks match today-status.mjs', () => {
  const today = gameDateKey();
  const rows = (environments, date = today) => environments.map((set_id) => ({ date, mode: 'draft_run', set_id, score: 50 }));
  const cases = [
    [{ day: today, daily_history: rows(['mixed']) }, today, 'mixed'],
    [{ day: today, daily_history: rows(['mixed', 'latest']) }, today, 'latest'],
    [{ day: today, daily_history: rows(['mixed', 'powered-cube']) }, today, 'powered-cube'],
    [{ day: today, daily_history: rows(['mixed', 'latest']) }, today, 'powered-cube'],
    [{ day: today, daily_history: [] }, today, 'latest'],
    [{ day: today, daily_history: rows(['mixed', 'powered-cube', 'latest']) }, today, 'latest'],
    [{ day: '2000-01-01', daily_history: rows(['mixed']) }, today, 'mixed'],
    [{ day: today, daily_history: rows(['mixed']) }, '2000-01-01', 'mixed'],
    [{ day: today }, today, 'mixed'],
    [null, today, 'mixed'],
    [{ day: today, daily_history: rows(['mixed']) }, today, 'other'],
  ];
  for (const [status, completedDay, completedEnvironment] of cases) {
    const options = { completedDay, completedEnvironment };
    const next = share.nextUnfinishedDaily(status, completedDay, completedEnvironment)?.label ?? null;
    const webNext = webToday.nextUnfinishedDaily(status, options)?.label ?? null;
    // Only the priority between two unfinished secondary Dailies may differ
    // while the separately scheduled web launch is pending.
    if (status?.day === today && completedDay === today && completedEnvironment === 'mixed'
      && status.daily_history?.length === 1 && status.daily_history[0].set_id === 'mixed') {
      assert.equal(next, 'Play Daily Latest Set');
      assert.ok(['Play Daily Powered Cube', 'Play Daily Latest Set'].includes(webNext));
    } else {
      assert.equal(next, webNext, JSON.stringify(options));
    }
    assert.equal(share.completedAllDailies(status, completedDay, completedEnvironment),
      webToday.completedAllDailies(status, options), JSON.stringify(options));
  }
});

test('the Flashback Draft follows the three Dailies, like today-status.mjs', () => {
  const today = gameDateKey();
  const flashback = { environment: 'flashback', set_id: 'tla', title: 'Flashback Draft: Avatar' };
  const rows = (environments) => environments.map((set_id) => ({ date: today, mode: 'draft_run', set_id, score: 50 }));
  const cases = [
    [{ day: today, flashback, daily_history: rows(['mixed', 'latest']) }, 'powered-cube', 'Play Flashback Draft: Avatar', true],
    [{ day: today, flashback, daily_history: rows(['mixed', 'latest', 'powered-cube']) }, 'latest', 'Play Flashback Draft: Avatar', true],
    [{ day: today, flashback, daily_history: rows(['mixed', 'flashback']) }, 'flashback', 'Play Daily Latest Set', false],
    [{ day: today, flashback, daily_history: rows(['mixed', 'latest', 'powered-cube', 'flashback']) }, 'flashback', null, false],
    [{ day: today, flashback: { ...flashback, title: ' ' }, daily_history: rows(['mixed', 'latest']) }, 'powered-cube', null, true],
    [{ day: today, flashback: { ...flashback, environment: 'other' }, daily_history: rows(['mixed', 'latest']) }, 'powered-cube', null, true],
    [{ day: today, daily_history: rows(['mixed', 'latest']) }, 'powered-cube', null, true],
  ];
  for (const [status, completedEnvironment, label, all] of cases) {
    const options = { completedDay: today, completedEnvironment };
    const next = share.nextUnfinishedDaily(status, today, completedEnvironment)?.label ?? null;
    assert.equal(next, label, JSON.stringify(options));
    assert.equal(next, webToday.nextUnfinishedDaily(status, options)?.label ?? null, JSON.stringify(options));
    assert.equal(share.completedAllDailies(status, today, completedEnvironment), all, 'only the three standing Dailies count');
    assert.equal(share.completedAllDailies(status, today, completedEnvironment), webToday.completedAllDailies(status, options));
  }
  const after = share.nextUnfinishedDaily(cases[0][0], today, 'powered-cube');
  assert.equal(after.environment, 'flashback');
});

test('set refresher coverage matches set-guides.mjs', () => {
  assert.deepEqual([...guides.GUIDE_IDS], [...webGuides.GUIDE_IDS]);
  for (const id of [...webGuides.GUIDE_IDS, 'FRA', 'zzz', '', null]) {
    const path = webGuides.setGuidePath(id);
    assert.equal(guides.setGuideUrl(id), path ? `https://packone.pro${path}` : null);
  }
});
