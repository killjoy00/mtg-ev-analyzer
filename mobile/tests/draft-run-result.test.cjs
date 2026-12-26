const { compileModule } = require('./support/compile-module.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Mounts the production Draft Run screen through a completed Daily and checks
// the web-parity result screen: dated share text and short links, the
// three-Daily share, the next unfinished Daily and the guest handoff.

const host = (name) => function Host(props) { return React.createElement(name, props, props.children); };
const ScrollView = React.forwardRef(function ScrollViewHost(props, ref) {
  React.useImperativeHandle(ref, () => ({ scrollTo() {} }), []);
  return React.createElement('ScrollView', props, props.children);
});
const rendered = (node) => node == null ? '' : typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(rendered).join(' ') : rendered(node.children || []);
async function flush() { for (let index = 0; index < 20; index += 1) await Promise.resolve(); }

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const IDS = { mixed: '11111111-1111-4111-8111-111111111111', 'powered-cube': '22222222-2222-4222-8222-222222222222', latest: '33333333-3333-4333-8333-333333333333' };
const FLASHBACK_ID = '44444444-4444-4444-8444-444444444444';

function puzzle(index, setId = 'msh') {
  return { puzzle_id: `p-${index}`, set_id: setId, pack_number: 1, pick_number: index + 1, prior_picks: [],
    candidates: [{ id: 'a', name: 'Card A' }, { id: 'b', name: 'Card B' }] };
}
const answer = (index, match, score, setId) => ({ score, selectedId: 'a', selectedName: 'Card A', historicalId: match ? 'a' : 'b',
  historicalName: match ? 'Card A' : 'Card B', historicalMatch: match, difficulty: { version:'gameplay-risk-v1',band:'hard',rating:99 }, puzzle: puzzle(index, setId) });
function run(environment, { complete = false, day = TODAY, setId = 'msh' } = {}) {
  const answers = complete ? Array.from({ length: 8 }, (_, i) => answer(i, i < 2, i < 2 ? 100 : 60, setId)) : Array.from({ length: 7 }, (_, i) => answer(i, i < 2, i < 2 ? 100 : 60, setId));
  return { id: IDS[environment] ?? FLASHBACK_ID, environment, run_length: 8, set_reroll_allowed: false, custom_set_ids: [], rerolls: { set: 0, pack: 0 },
    day, revision: answers.length, round: answers.length, complete, score: complete ? 70 : null, leaderboard_eligible: !complete,
    answers, current: complete ? null : puzzle(7, setId) };
}
const status = (environments) => ({ day: TODAY, capabilities: [], player: { claimed: false }, daily_streak: 3,
  daily_history: environments.map((environment) => ({ date: TODAY, set_id: environment, mode: 'draft_run', score: 70, run_id: IDS[environment] })) });

async function fixture({ career = null, standing = null, rankingIdentity = null, practice = null, environment = 'mixed', guest = false, dailyStatus = status(['mixed']), day = TODAY, simulateRollover = false, stopBeforeConfirm = false, offlineRollover = false, rejectRanking = false, platform = 'android', fontScale = 1, finalScore = 70, width = 390, setId = 'msh' } = {}) {
  const calls = { keyClears: 0, share: [], copy: [], replace: [], push: [], dismiss: [], runs: [], careers: 0, starts: [], practiceStarts: [], picks: 0, ranks: [] };
  let ranked = false;
  const practiceRun = (complete) => ({ ...run('mixed', { complete, day: null, setId }), ...practice?.run });
  let clockDay = day;
  let resumeCallback = null;
  const ticks = new Set();
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  if (simulateRollover) {
    globalThis.setInterval = callback => { ticks.add(callback); return callback; };
    globalThis.clearInterval = callback => { ticks.delete(callback); };
  }
  const session = { playerToken: `p1_${IDS.mixed}.${'A'.repeat(43)}`, ...(guest ? {} : { accountToken: 'B'.repeat(43) }) };
  const Image = host('Image');
  Image.prefetch = async () => {};
  calls.shareEvents = [];
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-clipboard': {setStringAsync:async value=>{calls.copy.push(value);return true;}},
    'expo-web-browser': { openBrowserAsync: async () => ({ type: 'dismiss' }) },
    'expo-haptics': { selectionAsync: async () => {}, notificationAsync: async () => {}, NotificationFeedbackType: { Success: 'success' } },
    'expo-image': { Image },
    'expo-router': { router: { push: (value) => calls.push.push(value), replace: (value) => calls.replace.push(value), dismissTo: (value) => calls.dismiss.push(value) }, useLocalSearchParams: () => practice?.params ?? ({ environment }), useFocusEffect(callback) { React.useEffect(callback, [callback]); } },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ width, height: 844, fontScale }), AccessibilityInfo: { announceForAccessibility() {} },
      ActivityIndicator: host('ActivityIndicator'), KeyboardAvoidingView: host('KeyboardAvoidingView'), Modal: host('Modal'), Platform: { OS: platform },
      Pressable: host('Pressable'), ScrollView, Share: { share: async (value) => { calls.share.push(value.message); } }, Linking: { openURL: async () => {} },
      StyleSheet: { create: (value) => value, absoluteFill: {} }, Text: host('Text'), TextInput: host('TextInput'), View: host('View') },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/guest': { ensureGuestSession: async () => session },
    '@/src/api/career': { loadMobileCareer: async () => { if (!career) throw Error('offline'); return { achievements: career[Math.min(calls.careers++, career.length - 1)] }; } },
    '@/src/api/account': { linkMobileAccount: async (_session, id) => {
      calls.ranks.push(id);
      ranked = !rejectRanking;
      return { validatedDailyScore: ranked, rankingIdentity: { eligible: true } };
    } },
    '@/src/storage/session': { readSession: async () => session, subscribeSession: () => () => {} },
    '@/src/api/draftRun': {
      recordDraftRunView: async () => ({ ok: true }),
      recordDailyShareAction: async (_session,...args) => {calls.shareEvents.push(args);throw Error('offline');},
      createDraftRunShare: async () => ({ id: 'a'.repeat(24) }),
      loadDailyPeerStats: async () => ({ available: false }),
      DAILY_ENVIRONMENT_META: { mixed: { eyebrow: 'DAILY DRAFT RUN' },
        latest: { eyebrow: 'LATEST SET DAILY' }, 'powered-cube': { eyebrow: 'POWERED CUBE DAILY' } },
      FLASHBACK_META: { title: 'Flashback Draft', eyebrow: 'FLASHBACK DRAFT' },
      isDailyEnvironment: (value) => Object.hasOwn(IDS, value),
      startDailyDraftRun: async (_session, env) => {
        calls.starts.push(env);
        if (calls.starts.length === 1) return run(env, { day, setId });
        if (offlineRollover) throw Error('offline');
        return { ...run(env, { day: clockDay }), id: '99999999-9999-4999-8999-999999999999',
          answers: [], round: 0, revision: 0, complete: false, current: puzzle(0), score: null };
      },
      startPracticeDraftRun: async (_session, options) => { if (!practice) throw new Error('not used'); calls.practiceStarts.push(options); if (calls.practiceStarts.length > 1 && practice.restartError) throw practice.restartError; return practiceRun(false); },
      loadDraftRun: async (id) => { calls.runs.push(id); return { ...run(Object.keys(IDS).find((key) => IDS[key] === id), { complete: true }), leaderboard_eligible: ranked && id === IDS[environment] }; },
      submitDraftRunPick: async () => { calls.picks++; return practice ? practiceRun(true) : { ...run(environment, { complete: true, day, setId }), score: finalScore, ...(standing ? { standing } : {}), ...(rankingIdentity ? { ranking_identity: rankingIdentity } : {}) }; },
      submitDraftRunDecisionReport: async () => ({ ok: true }),
      rerollDraftRun: async () => { throw new Error('not used'); },
      loadDailyStatus: async () => dailyStatus,
      loadTrophyDeck: async () => { throw new Error('not used'); },
    },
    '@/src/hooks/useAppResume': { useAppResume(callback) { resumeCallback = callback; } },
    '@/src/storage/idempotency': { clearPracticeIdempotencyKey: async () => { calls.keyClears += 1; }, practiceIdempotencyKey: async () => 'k' },
    '@/src/tcgplayer': { tcgplayerUrl: (name) => `https://example.test/${encodeURIComponent(name)}` },
    '@/src/theme': { colors: new Proxy({}, { get: () => '#000' }), spacing: new Proxy({}, { get: () => 8 }) },
  };
  if (simulateRollover) mocks['@/src/dailyClock'] = { pacificDay: () => clockDay, dailyResetCue: () => 'New Dailies tomorrow' };
  const Screen = compileModule('app/draft-run.tsx', mocks, { resolve: (request) => {
    if (request === '@/src/config') return { config: { screenshots: { fixtures: false } } };
  } }).default;
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await flush(); });
  const find = (label) => root.root.findAll((node) => node.type === 'Pressable'
    && (node.props.accessibilityLabel === label || rendered(node).includes(label)))[0];
  const press = async (label) => { const node = find(label); assert.ok(node, `missing ${label}`); await act(async () => { node.props.onPress(); await flush(); }); };
  const pickHeader = rendered(root.toJSON());
  // Finish the eighth pick and open the result.
  await press('Pick Card A');
  if (!stopBeforeConfirm) {
    await press('Confirm pick');
    assert.doesNotMatch(rendered(root.toJSON()), /\bdifficulty\b|\bgameplay-risk-v1\b/i, 'per-pick rating metadata is internal');
    await press('See result');
  }
  const advanceDay = async (days = 1, tick = true) => {
    const date = new Date(clockDay+'T12:00:00Z');
    date.setUTCDate(date.getUTCDate()+days);
    clockDay = date.toISOString().slice(0,10);
    if (tick) await act(async () => { for (const check of [...ticks]) check(); await flush(); });
  };
  const resume = async () => act(async () => { await resumeCallback?.(); await flush(); });
  const close = async () => {
    try { await act(async () => root.unmount()); }
    finally { if (simulateRollover) { globalThis.setInterval = realSetInterval; globalThis.clearInterval = realClearInterval; } }
  };
  const simulateShare = (os,action) => {
    mocks['react-native'].Platform.OS=os;
    mocks['react-native'].Share.share=async()=>{
      assert.equal(calls.shareEvents.at(-1)?.[3],'attempt');
      if(action==='error')throw Error('unavailable');
      return {action};
    };
  };
  return { root, calls, press, find, advanceDay, resume, simulateShare, pickHeader, text: () => rendered(root.toJSON()), close };
}

test('native Daily header uses the saved game date and the full catalog name', async () => {
  for(const [setId, name, environment, practice] of [
    ['trk','Star Trek','latest',null],
    ['ltr','The Lord of the Rings: Tales of Middle-earth','mixed',null],
    ['powered-cube','Powered Cube','powered-cube',null],
    ['msh','Marvel Super Heroes','mixed',{params:{mode:'practice',environment:'mixed'}}],
    ['fixture-unknown','FIXTURE-UNKNOWN','mixed',null],
  ]){
    const screen=await fixture({stopBeforeConfirm:true,width:320,fontScale:1.6,platform:'ios',setId,environment,practice});
    try {
      assert.ok(screen.pickHeader.includes(name));
      assert.match(screen.pickHeader,/Pack 1 · Pick\s+8/);
      assert.doesNotMatch(screen.pickHeader,new RegExp(TODAY));
      if(!practice)assert.match(screen.pickHeader,/[A-Z][a-z]{2} \d{1,2}/);
      await screen.press('Confirm pick');
      assert.ok(screen.text().includes(name));
      assert.doesNotMatch(screen.text(),new RegExp(TODAY));
    } finally { await screen.close(); }
  }
});

test('a Daily result shares a dated message and the short Daily link, never a "beat it" challenge', async () => {
  const screen = await fixture();
  try {
    assert.match(screen.text(), /Share your result/);
    await screen.press('Share Pack One result');
    const [message] = screen.calls.share;
    await screen.press('Copy result');
    assert.deepEqual(screen.calls.copy,[message]);
    assert.match(screen.text(),/Copied your score, squares, and link/);
    assert.match(message, /^I scored 70\/100 on the Pack One Draft Run Daily \([A-Z][a-z]{2} \d{1,2}\)\.\n🟩🟩🟨🟨🟨🟨🟨🟨\n2\/8 trophy picks matched\.\nTry Pack One's Daily\. No account needed:\n/);
    assert.ok(message.endsWith(`\nhttps://packone.pro/d/?d=${TODAY}`));
    assert.doesNotMatch(message, /beat it|share\/daily/);
    assert.match(screen.text(), /New Dailies in .* · 3-day streak/);
    assert.match(screen.text(), /You matched 2 of 8 trophy picks/);
    assert.match(screen.text(), /Your final score is the average of your\s+8\s+picks/);
    assert.match(screen.text(), /Other picks earn up to 95 points, depending on how strongly the model supports them relative to its top pick/);
  } finally { await screen.close(); }
});

test('only a confirmed iOS sheet action records a share completion', async () => {
  const screen = await fixture();
  try {
    for (const [os,action] of [['ios','dismissedAction'],['ios','sharedAction'],['android','sharedAction'],['ios','error']]) {
      screen.simulateShare(os,action);
      await screen.press('Share Pack One result');
    }
    assert.deepEqual(screen.calls.shareEvents.map(event=>event[3]),['attempt','dismissed','attempt','ios_confirmed','attempt','chooser_opened','attempt','failed']);
  } finally { await screen.close(); }
});

test('completed run score uses natural font metrics without clipping constraints on iOS and Android', async () => {
  for (const platform of ['ios','android']) for (const finalScore of [0,8,88,100]) for (const [fontScale,width] of [[1,390],[1.6,320]]) {
    const screen = await fixture({ platform, finalScore, fontScale, width });
    try {
      const score = screen.root.root.findAll(node => node.type === 'Text'
        && node.props.style?.fontSize === 56 && rendered(node) === String(finalScore));
      assert.equal(score.length, 1, 'the large final score is rendered');
      const { style } = score[0].props;
      for (const key of ['lineHeight', 'height', 'maxHeight', 'letterSpacing']) {
        assert.equal(style[key], undefined, `score must not constrain its natural glyph metrics with ${key}`);
      }
      assert.notEqual(style.overflow, 'hidden');
      assert.notEqual(score[0].props.allowFontScaling, false, 'respect system text scaling');
      assert.equal(score[0].props.numberOfLines, undefined);
      assert.match(screen.text(), /\/100\s+·\s+You matched/);
    } finally { await screen.close(); }
  }
});

test('signed-in unranked Daily can explicitly submit and confirm a score', async () => {
  const screen = await fixture();
  try {
    assert.deepEqual(screen.calls.ranks, [], 'opening the result is not consent');
    await screen.press('Add score to leaderboard');
    assert.deepEqual(screen.calls.ranks, [IDS.mixed]);
    assert.equal(screen.find('Add score to leaderboard'), undefined, 'only a verified ranked result hides the action');
    assert.match(screen.text(), /Score added to today's leaderboard/);
    await screen.press('View leaderboard');
    assert.deepEqual(screen.calls.push.at(-1),{pathname:'/leaderboard',params:{environment:'mixed',period:'daily'}});
  } finally { await screen.close(); }
  const rejected = await fixture({ rejectRanking: true });
  try {
    await rejected.press('Add score to leaderboard');
    assert.match(rejected.text(), /Couldn’t add your score/);
    assert.ok(rejected.find('Add score to leaderboard'), 'declined validation remains retryable');
  } finally { await rejected.close(); }
});

test('the recap shows the trophy pick beside each missed pick', async () => {
  const screen = await fixture();
  try {
    assert.doesNotMatch(screen.text(), /\bdifficulty\b|\bgameplay-risk-v1\b/i, 'per-pick difficulty is not a result label');
    assert.match(screen.text(), /Card A\s+· Trophy match/);
    assert.match(screen.text(), /Card A\s+· Trophy pick: Card B/);
    const thumbs = screen.root.root.findAll((node) => node.type === 'View' && node.props.importantForAccessibility === 'no-hide-descendants');
    assert.equal(thumbs.length, 8, 'thumbnails are hidden from screen readers; the row text names both cards');
  } finally { await screen.close(); }
});

test('after the third Daily the share covers all three, and can switch back to just this one', async () => {
  const screen = await fixture({ environment: 'latest', dailyStatus: status(['mixed', 'powered-cube', 'latest']) });
  try {
    assert.deepEqual(screen.calls.runs.sort(), [IDS.mixed, IDS['powered-cube']].sort());
    assert.match(screen.text(), /Share today’s Dailies/);
    await screen.press('Share Pack One result');
    const lines = screen.calls.share[0].split('\n');
    await screen.press('Copy all 3');
    assert.deepEqual(screen.calls.copy,[screen.calls.share[0]]);
    assert.match(lines[0], /^Pack One · [A-Z][a-z]{2} \d{1,2}$/);
    assert.deepEqual(lines.slice(1, 4).map((line) => line.split(' ').slice(0, -1).join(' ')), ['Draft Run 70', 'Latest Set 70', 'Powered Cube 70']);
    assert.equal(lines[4], `https://packone.pro/d/?d=${TODAY}`, 'the day shares the regular Daily link');
    assert.equal(screen.find('Share just this Daily').props.style.alignSelf, 'stretch');
    await screen.press('Share just this Daily');
    assert.match(screen.text(), /Share your result/);
    await screen.press('Share Pack One result');
    assert.ok(screen.calls.share[1].endsWith(`https://packone.pro/d/l/?d=${TODAY}`));
    assert.match(screen.calls.share[1], /Pack One Latest Set Daily/);
    assert.deepEqual(screen.calls.shareEvents,[
      ['latest','day','share_sheet','attempt'],['latest','day','share_sheet','unconfirmed'],['latest','day','copy_button','attempt'],['latest','day','copy_button','copied'],
      ['latest','run','share_sheet','attempt'],['latest','run','share_sheet','unconfirmed'],
    ],'Android chooser attempts stay distinct from copies, even when event delivery fails');
  } finally { await screen.close(); }
});

test('the primary action offers the next unfinished Daily only from today’s authoritative status', async () => {
  const screen = await fixture({ dailyStatus: status(['mixed']) });
  try {
    await screen.press('Play Daily Latest Set');
    assert.deepEqual(screen.calls.replace, [{ pathname: '/draft-run', params: { environment: 'latest' } }]);
    assert.equal(screen.find('All Dailies').props.style.alignSelf, 'stretch');
  } finally { await screen.close(); }
  const second = await fixture({ environment: 'latest', dailyStatus: status(['mixed', 'latest']) });
  try {
    await second.press('Play Daily Powered Cube');
    assert.deepEqual(second.calls.replace, [{ pathname: '/draft-run', params: { environment: 'powered-cube' } }]);
  } finally { await second.close(); }
  const stale = await fixture({ day: '2000-01-01', dailyStatus: status(['mixed']) });
  try {
    assert.ok(stale.find('Play today’s Daily'), 'a closed Daily offers today’s, as on the web');
    assert.equal(stale.find('Play Daily Latest Set'), undefined);
    assert.equal(stale.find('Play Daily Powered Cube'), undefined);
  } finally { await stale.close(); }
});

test('a guest sees the sign-in handoff only once all three Dailies are complete', async () => {
  const partial = await fixture({ guest: true, dailyStatus: status(['mixed', 'latest']) });
  try {
    assert.doesNotMatch(partial.text(), /Finished today's Dailies/);
  } finally { await partial.close(); }
  const done = await fixture({ guest: true, dailyStatus: status(['mixed', 'powered-cube', 'latest']) });
  try {
    assert.match(done.text(), /FINISHED ALL 3 FREE DAILIES/);
    await done.press('Sign in for unlimited runs');
    assert.deepEqual(done.calls.push.at(-1), { pathname: '/account', params: { validateDailyRunId: IDS.mixed, environment: 'mixed' } });
  } finally { await done.close(); }
  const member = await fixture({ dailyStatus: status(['mixed', 'powered-cube', 'latest']) });
  try {
    assert.doesNotMatch(member.text(), /FINISHED ALL 3 FREE DAILIES/, 'signed-in players never see the guest handoff');
  } finally { await member.close(); }
});

test('midnight preserves a completed Daily result until the player explicitly starts again',async()=>{
  const screen=await fixture({simulateRollover:true});
  try {
    assert.equal(screen.calls.starts.length,1);
    assert.match(screen.text(),/70/);
    assert.match(screen.text(),/Your\s+8\s+picks/);
    await screen.advanceDay(3); // same behavior after several missed days
    assert.equal(screen.calls.starts.length,1,'midnight must not create a Daily session or funnel start');
    assert.match(screen.text(),/Your\s+8\s+picks/,'yesterday’s completed analysis remains visible');
    assert.match(screen.text(),/This Daily has closed\. Your result is still here to review\./);
    await screen.resume();
    assert.equal(screen.calls.starts.length,1,'resuming days later must not start an unrequested Daily');
    await screen.press('Play today’s Daily');
    assert.equal(screen.calls.starts.length,2,'only the explicit tap starts the new Daily');
    assert.ok(screen.find('Pick Card A'),'the new Daily becomes playable');
    assert.doesNotMatch(screen.text(),/Your\s+8\s+picks/);
  } finally { await screen.close(); }
});

test('an offline midnight pick shows a useful error rather than silently dropping the tap',async()=>{
  const screen=await fixture({simulateRollover:true,stopBeforeConfirm:true,offlineRollover:true});
  try {
    await screen.advanceDay(1,false); // beat the 15-second periodic rollover check
    await screen.press('Confirm pick');
    assert.equal(screen.calls.picks,0,'expired picks never reach the mutation endpoint');
    assert.equal(screen.calls.starts.length,2,'client attempts recovery once');
    assert.match(screen.text(),/Your pick was not submitted/);
    assert.match(screen.text(),/Check your connection/);
  } finally { await screen.close(); }
});

test('a Custom Practice run with filters sends them, hides sharing and returns to the filters', async () => {
  const filters = { difficulty: ['hard'] };
  const screen = await fixture({ practice: {
    params: { mode: 'practice', environment: 'mixed', setIds: 'hob', filters: JSON.stringify(filters) },
    run: { custom_set_ids: ['hob'], practice_filters: filters },
  } });
  try {
    assert.deepEqual(screen.calls.practiceStarts.map(({ setIds, filters: sent }) => ({ setIds, filters: sent })), [{ setIds: ['hob'], filters }]);
    assert.equal(screen.find('Share Pack One result'), undefined);
    assert.doesNotMatch(screen.text(), /Challenge a friend/);
    await screen.press('Change Filters for Another Run');
    assert.deepEqual(screen.calls.dismiss, ['/custom-practice']);
  } finally { await screen.close(); }
});

test('a set-only Custom Practice run keeps sharing and returns to set choice', async () => {
  const screen = await fixture({ practice: {
    params: { mode: 'practice', environment: 'mixed', setIds: 'hob,msh' },
    run: { custom_set_ids: ['hob', 'msh'] },
  } });
  try {
    assert.equal(screen.calls.practiceStarts[0].filters && Object.keys(screen.calls.practiceStarts[0].filters).length, 0);
    assert.ok(screen.find('Share Pack One result'));
    await screen.press('Choose Sets for Another Run');
    assert.deepEqual(screen.calls.dismiss, ['/custom-practice']);
  } finally { await screen.close(); }
});

test('a guest reviewing an expired result sees no stale leaderboard offer or countdown',async()=>{
  const screen=await fixture({guest:true,simulateRollover:true,dailyStatus:status(['mixed','latest','powered-cube'])});
  try {
    assert.match(screen.text(),/Sign in to add score/);
    await screen.advanceDay(1);
    assert.match(screen.text(),/This Daily has closed/);
    assert.match(screen.text(),/Share the completed Dailies/);
    assert.doesNotMatch(screen.text(),/today’s leaderboard|Sign in to add score|New Dailies tomorrow|FINISHED ALL 3/);
    assert.equal(screen.calls.starts.length,1);
  } finally {await screen.close();}
});

test('a Flashback result opens the event board and offers guest validation without sharing', async () => {
  const flashback = { environment: 'flashback', set_id: 'tla', title: 'Flashback Draft: Avatar' };
  const member = await fixture({ environment: 'flashback', dailyStatus: { ...status(['mixed']), flashback } });
  try {
    assert.equal(member.calls.starts[0], 'flashback', 'the Flashback card starts the Flashback Daily');
    assert.match(member.text(), /FLASHBACK DRAFT\s+COMPLETE/);
    assert.doesNotMatch(member.text(), /Share|Copy result|Challenge a friend/i);
    await member.press('Leaderboard');
    assert.deepEqual(member.calls.push.at(-1),{pathname:'/leaderboard',params:{environment:'flashback',period:'flashback'}});
    assert.match(member.text(), /New Dailies|streak/, 'the reset and streak cue still shows for a Daily');
    await member.press('Play Daily Latest Set');
    assert.deepEqual(member.calls.replace.at(-1), { pathname: '/draft-run', params: { environment: 'latest' } });
  } finally { await member.close(); }
  const guest = await fixture({ guest: true, environment: 'flashback', dailyStatus: { ...status(['mixed', 'latest', 'powered-cube']), flashback } });
  try {
    assert.match(guest.text(), /DAILY FLASHBACK DRAFT COMPLETE/);
    assert.match(guest.text(), /Playing as guest\. Sign in to add this score to the leaderboard\./);
    assert.ok(guest.find('Sign in to add score'));
    assert.doesNotMatch(guest.text(), /Share|FINISHED ALL 3 FREE DAILIES/i);
    assert.ok(guest.find('Back to Dailies'), 'with every Daily done the result returns to the Dailies');
  } finally { await guest.close(); }
});

const order = (text, labels) => labels.map((label) => {
  const index = text.search(label);
  assert.notEqual(index, -1, `missing ${label}`);
  return index;
}).every((index, position, all) => position === 0 || index > all[position - 1]);

test('a Daily result reads in the same order as the web', async () => {
  const guest = await fixture({ guest: true, dailyStatus: status(['mixed']) });
  try {
    assert.ok(order(guest.text(), [/DAILY DRAFT RUN COMPLETE/, /How you did/, /70\s+\/100/, /You matched 2 of 8 trophy picks/, /New Dailies in/,
      /Share your result/, /Playing as guest\. Sign in to add this score/, /Play Daily Latest Set/, /Leaderboard/, /Sign in to add score/, /All Dailies/,
      /Your\s+8\s+picks/, /Your final score is the average/]), guest.text());
    assert.doesNotMatch(guest.text(), /Guest result|Saved to your|Practice complete/);
  } finally { await guest.close(); }
  const member = await fixture();
  try {
    assert.ok(order(member.text(), [/Share your result/, /Signed in\./, /Add score to leaderboard/, /Play Daily Latest Set/]), member.text());
    assert.doesNotMatch(member.text(), /View your stats|Guest result|Saved to your/);
    await member.press('Add score to leaderboard');
    assert.match(member.text(), /Ranked as/);
    await member.press('View your stats');
    assert.equal(member.calls.push.at(-1), '/career');
  } finally { await member.close(); }
});

test('each blocked-name reason explains how to add the score, as on the web', async () => {
  for (const [reason, copy] of [
    ['name_not_allowed', /That display name is not allowed\. Choose another to join Daily leaderboards\./],
    ['username_taken', /Choose a different display name\. That one is already taken\./],
    ['username_required', /Choose a display name to join Daily leaderboards\./],
  ]) {
    const screen = await fixture({ rankingIdentity: { eligible: false, reason } });
    try {
      assert.match(screen.text(), /You’re not on the leaderboard yet\./);
      assert.match(screen.text(), copy);
      assert.match(screen.text(), /You can add this score afterward\./);
      await screen.press('Choose display name to add score');
      assert.deepEqual(screen.calls.ranks, []);
    } finally { await screen.close(); }
  }
});

test('a final standing names its date and stays on a closed result; a provisional one does not', async () => {
  const final = await fixture({ day: '2026-10-01', standing: { rank: 3, total: 40, percentile: 8, final: true } });
  try {
    assert.match(final.text(), /#\s*3\s+of\s+40\s+Oct 1\s+· Top 8%\s*\. Final result\./);
    assert.doesNotMatch(final.text(), /today\s+· Top/);
  } finally { await final.close(); }
  const open = await fixture({ day: '2026-10-01', standing: { rank: 3, total: 40, percentile: 8, final: false } });
  try { assert.doesNotMatch(open.text(), /closes at midnight/); } finally { await open.close(); }
});

test('regular practice says how you did and starts another run in place', async () => {
  const screen = await fixture({ practice: { params: { mode: 'practice', environment: 'mixed' } } });
  try {
    assert.match(screen.text(), /DRAFT RUN COMPLETE\s+How you did/);
    assert.ok(order(screen.text(), [/Start Another Draft Run/, /Challenge a friend/, /Copy result/, /Leaderboard/, /View your stats/]), screen.text());
    assert.doesNotMatch(screen.text(), /DAILY|Practice builds your career|New Dailies/);
    const clears = screen.calls.keyClears;
    await screen.press('Start Another Draft Run');
    assert.equal(screen.calls.keyClears, clears + 1, 'the finished run’s start key is never reused');
    assert.equal(screen.calls.practiceStarts.length, 2);
    assert.ok(screen.find('Pick Card A'), 'the next run is playable without leaving the screen');
    assert.doesNotMatch(screen.text(), /How you did/);
  } finally { await screen.close(); }
});

test('practice that needs Elite offers membership and a way back, as on the web', async () => {
  const restartError = Object.assign(Error('Connect an Elite membership to use this practice option.'), { status: 403, body: { capability: 'unlimited_cube_practice' } });
  const screen = await fixture({ practice: { params: { mode: 'practice', environment: 'powered-cube' }, restartError } });
  try {
    await screen.press('Start Another Draft Run');
    assert.match(screen.text(), /Elite practice\s+Connect an Elite membership/);
    assert.doesNotMatch(screen.text(), /Couldn’t load/);
    await screen.press('Become Elite');
    assert.deepEqual(screen.calls.push, ['/membership']);
    await screen.press('Back to Dailies');
    assert.deepEqual(screen.calls.dismiss, ['/']);
  } finally { await screen.close(); }
});

test('the result names a new achievement and the closest one, and stays quiet when offline', async () => {
  const rows = (unlocked) => [
    { id: 'first', label: 'First run', unlocked, current: 1, target: 1 },
    { id: 'far', label: 'Far away', unlocked: false, current: 1, target: 50, progress_text: '1 / 50' },
    { id: 'near', label: 'Ten runs', unlocked: false, current: 8, target: 10, progress_text: '8 / 10', description: 'Finish ten runs.' },
  ];
  const screen = await fixture({ career: [rows(false), rows(true)] });
  try {
    assert.match(screen.text(), /Achievements\s+First run\s+unlocked\.\s+Up next:\s+Ten runs\s+8 \/ 10 · Finish ten runs\./);
  } finally { await screen.close(); }
  const offline = await fixture();
  try { assert.doesNotMatch(offline.text(), /Achievements/); } finally { await offline.close(); }
});
