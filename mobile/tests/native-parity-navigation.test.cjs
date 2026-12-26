const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const React = require('react');
const Renderer = require('react-test-renderer');
const { act } = Renderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const host = name => function Host(props) { return React.createElement(name, props, props.children); };
function text(node) {
  if (node == null) return '';
  if (typeof node !== 'object') return String(node);
  return Array.isArray(node) ? node.map(text).join(' ') : text(node.children || []);
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let n = 0; n < 30; n++) await Promise.resolve(); };
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
const session = name => ({ playerToken: `player-${name}`, ...(name === 'guest' ? {} : { accountToken: `account-${name}`, accountUser: { id: name } }) });
const status = (scores = [], claimed = false) => ({ day: day(), player: { claimed }, daily_streak: 0, capabilities: [], daily_history: scores.map((score, index) => ({ date: day(), mode: 'draft_run', set_id: ['mixed', 'powered-cube', 'latest'][index], score })) });

function compiler(mocks) {
  const cache = new Map();
  function load(relative) {
    const filename = path.resolve(relative);
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = new Module(filename, module);
    cache.set(filename, mod);
    mod.paths = Module._nodeModulePaths(path.dirname(filename));
    mod.require = request => {
      if (Object.hasOwn(mocks, request)) return mocks[request];
      if (request.endsWith('.png')) {
        const asset = path.resolve(path.dirname(filename), request);
        const bytes = fs.readFileSync(asset);
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'native image asset must be a real PNG');
        return { uri: asset };
      }
      if (request.startsWith('@/') || request.startsWith('.')) {
        const base = request.startsWith('@/') ? path.resolve(request.slice(2)) : path.resolve(path.dirname(filename), request);
        const target = [base, `${base}.ts`, `${base}.tsx`].find(file => fs.existsSync(file) && fs.statSync(file).isFile());
        if (target?.endsWith('.json')) return JSON.parse(fs.readFileSync(target, 'utf8'));
        if (target) return load(target);
      }
      return Module.prototype.require.call(mod, request);
    };
    mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { fileName: filename,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText, filename);
    return mod.exports;
  }
  return load;
}

test('season leaderboard renders rating, average and one-day eligibility while retaining old response support',async()=>{
  for(const scored of [true,false]) {
    const calls=[];
    const native=Object.fromEntries(['Pressable','Text','View','ActivityIndicator'].map(name=>[name,host(name)]));
    const load=compiler({
      'react-native':{...native,StyleSheet:{create:x=>x},FlatList:props=>React.createElement('FlatList',props,
        props.ListHeaderComponent,props.data.map(item=>React.createElement(React.Fragment,{key:item.rank},props.renderItem({item}))),props.ListFooterComponent)},
      'expo-router':{useLocalSearchParams:()=>({period:'all'}),router:{push:()=>{}}},
      'expo-image':{Image:host('Image')},
      '@/src/components/DirectSponsor':{LeaderboardSponsor:host('LeaderboardSponsor')},
      '@/src/storage/session':{readSession:async()=>null,subscribeSession:()=>()=>{}},
      '../../../achievement-icons.mjs':await import('../../achievement-icons.mjs'),
      '@/src/components/Text':{Text:native.Text},
      '@/src/components/ScreenArea':{ScreenArea:host('SafeAreaView')},
      '@/src/components/AboutLink':{AboutLink:()=>null},
      '@/src/hooks/useAppResume':{useAppResume:()=>{}},
      '@/src/theme':{colors:{},spacing:{}},
      '@/src/api/draftRun':{DAILY_ENVIRONMENTS:['mixed'],DAILY_ENVIRONMENT_META:{mixed:{title:'Draft Run'}},isDailyEnvironment:()=>true},
      '@/src/api/leaderboard':{loadDraftRunLeaderboard:async period=>{
        calls.push(period);
        const flashback={title:'Flashback Draft: Avatar',start:'2027-01-05',end:'2027-01-11'};
        if(period==='flashback')return {period,flashback,rows:[{rank:1,display_name:'Example Player',score:93.7,days:3}]};
        return {flashback,period:'season',start:'2026-09-01',today:'2026-10-01',scoring:scored?{version:'conservative-season-v1'}:null,
          rows:[{rank:1,display_name:'Example Player',score:34.6,days:1,showcase_achievement:'perfect',...(scored?{rating:34.627,average_score:40}:{})}]};
      }},
    });
    const board=load('src/screens/leaderboard.tsx');
    const Screen=board.default;
    assert.equal(board.leaderboardPracticeAction('latest',['custom_corpus']).pathname,'/custom-practice');
    assert.deepEqual(board.leaderboardPracticeAction('powered-cube',['unlimited_cube_practice']).params,{mode:'practice',environment:'powered-cube'});
    assert.deepEqual(board.leaderboardPracticeAction('powered-cube',[]).params,{mode:'practice',environment:'mixed'});
    let root;
    try {
      await act(async()=>{root=Renderer.create(React.createElement(Screen));await flush();});
      const rendered=text(root.toJSON());
      assert.deepEqual(calls,['season']);
      assert.doesNotMatch(rendered,/All time|NaN/);
      assert.match(rendered,/Play today’s Draft Run/);
      assert.ok(root.root.findAllByType('View').some(node=>/Perfect 100 achievement/.test(node.props.accessibilityLabel||'')));
      assert.ok(root.root.findAllByType('Image').some(node=>node.props.source?.uri?.startsWith('data:image/svg+xml')));
      if(scored) {
        assert.match(rendered,/RATING/);
        assert.match(rendered,/Avg\s+40.0/);
        assert.match(rendered,/Every Daily score counts toward your season rating\. The more Dailies you play, the smaller the deduction from your average\. Skipping a day doesn’t lower your rating\./);
        assert.match(rendered,/DAYS PLAYED/);
        assert.doesNotMatch(rendered,/You’re ranked after your first Daily/);
        assert.ok(root.root.findAllByType('View').some(node=>/rating 34.6, average 40.0, 1 day/.test(node.props.accessibilityLabel||'')));
      } else {
        assert.match(rendered,/SCORE/);
        assert.match(rendered,/this season/,'legacy season leaderboard must not accidentally say this week');
      }
      const tab=root.root.findAllByType('Pressable').find(node=>node.props.accessibilityLabel==='Flashback');
      await act(async()=>{tab.props.onPress();await flush();});
      assert.equal(calls.at(-1),'flashback');
      const eventText=text(root.toJSON());
      assert.match(eventText,/Flashback Draft: Avatar/);
      assert.match(eventText,/Your best three Daily scores during this Flashback/);
      assert.match(eventText,/93.7/);
      assert.doesNotMatch(eventText,/This week|This season|Today|Practice|RATING/);
    } finally {if(root)await act(async()=>root.unmount());}
  }
});

async function fixture(options = {}) {
  let current = options.session || session('guest');
  let daily = options.daily || status();
  let readDaily = () => Promise.resolve(daily);
  let readAccount = () => Promise.resolve({ user: current.accountUser });
  const listeners = new Set(), resumes = new Set(), destinations = [];
  const write = async value => { current = value; for (const listener of listeners) listener(value); };
  class ApiError extends Error { constructor(status) { super('account'); this.status = status; } }
  const Tabs = host('Tabs'); Tabs.Screen = host('TabScreen');
  const native = Object.fromEntries(['Pressable', 'Text', 'View', 'ScrollView', 'ActivityIndicator'].map(name => [name, host(name)]));
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'react-native': { ...native, StyleSheet: { create: x => x }, useWindowDimensions: () => ({ width: 320, height: 740, fontScale: 1.5 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 20, left: 0, right: 0 }) },
    'expo-image': { Image: host('Image') },
    'expo-router': { Tabs, router: { push: value => destinations.push(value), navigate: value => destinations.push(value) },
      useFocusEffect: callback => React.useEffect(callback, [callback]) },
    '@/src/components/Text': { Text: native.Text, FontsReady: React.createContext(true) },
    '@/src/components/TabIcon': { TabIcon: host('Icon') },
    '@/src/components/AdaptiveTabBar': { AdaptiveTabBar: host('AdaptiveTabBar') },
    '@/src/components/ScreenArea': { ScreenArea: host('SafeAreaView') },
    '@/src/api/guest': { ensureGuestSession: async () => current },
    '@/src/storage/session': { readSession: async () => current, subscribeSession: callback => { listeners.add(callback); return () => listeners.delete(callback); } },
    '@/src/hooks/useAppResume': { useAppResume: callback => React.useEffect(() => { resumes.add(callback); return () => resumes.delete(callback); }, [callback]) },
    '@/src/api/account': { loadMobileAccount: () => readAccount(), forgetAccountLocally: async previous => { const guest = { playerToken: previous.playerToken }; await write(guest); return guest; } },
    '@/src/api/client': { ApiError },
    '@/src/api/draftRun': { DAILY_ENVIRONMENT_META: Object.fromEntries(['mixed', 'powered-cube', 'latest'].map(name => [name, { title: name, eyebrow: name, description: 'Eight decisions.' }])), loadDailyStatus: () => readDaily() },
    '@/src/api/patreon': { loadNativePatreonStatus: async () => ({ ads_allowed: false }) },
    '@/src/api/sponsorships': { loadSponsors: options.loadSponsors || (async () => ({})), presentingHome: () => undefined },
    '@/src/components/DirectSponsor': { DirectSponsor: host('DirectSponsor') },
    '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://example.invalid' },
  };
  const load = compiler(mocks);
  const Provider = load('src/navigation/session.tsx').NavigationSessionProvider;
  const Screen = load(options.tabs ? 'app/(tabs)/_layout.tsx' : 'src/screens/index.tsx').default;
  let root;
  await act(async () => { root = Renderer.create(React.createElement(Provider, null, React.createElement(Screen))); await flush(); });
  return {
    ApiError, root, destinations,
    text: () => text(root.toJSON()),
    visibleTabs: () => root.root.findAllByType('TabScreen').filter(node => node.props.options.href !== null).map(node => node.props.options.title),
    readDaily: value => { readDaily = value; }, readAccount: value => { readAccount = value; },
    updateDaily: value => { daily = value; },
    current: () => current,
    async write(value) { await act(async () => { await write(value); await flush(); }); },
    async resume() { await act(async () => { for (const callback of [...resumes]) void callback(); await flush(); }); },
    async press(label) { await act(async () => {
      const button = root.root.findAllByType('Pressable').find(node => text(node).trim() === label || node.props.accessibilityLabel === label);
      assert.ok(button, `Missing ${label}`); button.props.onPress(); await flush();
    }); },
    async close() { await act(async () => root.unmount()); },
  };
}

test('Daily progress appears while the sponsor request is pending and survives its failure', async () => {
  const sponsors = deferred();
  const home = await fixture({ daily: status([87]), loadSponsors: () => sponsors.promise });
  try {
    const completed = () => home.root.root.findAllByType('Pressable').some(
      node => node.props.accessibilityLabel === 'View result for Daily Draft Run',
    );
    assert.doesNotMatch(home.text(), /of 3 complete/, 'the home shows no Daily count');
    assert.ok(completed());
    await act(async () => { sponsors.reject(new Error('Sponsor service unavailable')); await flush(); });
    assert.ok(completed());
    assert.doesNotMatch(home.text(), /Couldn’t load your progress/);
  } finally { await home.close(); }
});

test('guest/member navigation changes with persisted identity and keeps public route aliases', async () => {
  const h = await fixture({ tabs: true });
  try {
    assert.deepEqual(h.visibleTabs(), ['Daily', 'How to Play', 'Sign in']);
    assert.equal(h.root.root.findByType('Tabs').props.backBehavior, 'history');
    assert.equal(h.root.root.findByType('Tabs').props.screenOptions.headerShown, false,
      'Primary tabs should not add a redundant navigator title row above their own heading');
    await h.write(session('A'));
    assert.deepEqual(h.visibleTabs(), ['Daily', 'Practice', 'Leaders', 'Learn', 'My Pack One']);
    await h.write(session('B'));
    assert.equal(h.visibleTabs().length, 5);
    await h.write(session('guest'));
    assert.deepEqual(h.visibleTabs(), ['Daily', 'How to Play', 'Sign in']);
    assert.equal(h.root.root.findAllByType('TabScreen').length, 6, 'Hidden public routes remain navigable');
  } finally { await h.close(); }
});

test('accessibility tab bar keeps real navigation events, hidden routes and keyboard behavior', async () => {
  const listeners = new Map(), navigations = [], events = [], heights = [], scrolls = [];
  let prevented = false;
  let dimensions = { width: 440, height: 956, fontScale: 3.571 };
  const Height = React.createContext(undefined);
  const native = Object.fromEntries(['Pressable', 'Text', 'View'].map(name => [name, host(name)]));
  native.ScrollView = React.forwardRef(function ScrollViewHost(props, ref) {
    React.useImperativeHandle(ref, () => ({ scrollTo: value => scrolls.push(value) }), []);
    return React.createElement('ScrollView', props, props.children);
  });
  const flattenStyle = value => Object.assign({}, ...[value].flat(Infinity).filter(Boolean));
  const load = compiler({
    'react-native': { ...native, useWindowDimensions: () => dimensions,
      StyleSheet: { create: x => x, flatten: value => Object.assign({}, ...[value].flat().filter(Boolean)) },
      Keyboard: { addListener: (name, callback) => { listeners.set(name, callback); return { remove: () => listeners.delete(name) }; } } },
    'expo-router/tabs': { BottomTabBar: host('DefaultTabBar'), BottomTabBarHeightCallbackContext: Height },
    '@/src/components/Text': { Text: native.Text },
    './Text': { Text: native.Text },
    '@/src/config': { config: { screenshots: { fixtures: false } } },
  });
  const Bar = load('src/components/AdaptiveTabBar.tsx').AdaptiveTabBar;
  const routes = ['Daily', 'Practice', 'Leaders', 'Learn', 'My Pack One', 'Sign in'].map((name, index) => ({ key: String(index), name }));
  const descriptors = Object.fromEntries(routes.map(route => [route.key, { options: { title: route.name,
    tabBarItemStyle: route.name === 'Sign in' ? { display: 'none' } : {}, tabBarIcon: () => null } }]));
  const props = { state: { routes, index: 0 }, descriptors, insets: { top: 0, left: 0, right: 0, bottom: 34 },
    navigation: { emit: event => { events.push(event); return { defaultPrevented: prevented }; }, navigate: (...args) => navigations.push(args) } };
  const element = () => React.createElement(Height.Provider, { value: h => heights.push(h) }, React.createElement(Bar, props));
  let root;
  await act(async () => { root = Renderer.create(element()); });
  try {
    const buttons = () => root.root.findAllByType('Pressable');
    assert.deepEqual(buttons().map(node => node.props.accessibilityLabel), routes.slice(0, 5).map(route => route.name));
    assert.ok(buttons().every(node => node.props.accessibilityRole === 'tab'));
    assert.deepEqual(buttons()[0].props.accessibilityState, { selected: true });
    assert.equal(root.root.findByType('ScrollView').props.horizontal, true,
      'AX-XXXL phone uses a horizontally scrollable row, not a three-row bottom bar');
    assert.ok(buttons().every(node => flattenStyle(node.props.style).width >= 200),
      'Every AX-XXXL destination has a scaled-width tile for complete labels');
    assert.ok(root.root.findAllByType('Text').every(node =>
      node.props.numberOfLines === undefined && node.props.allowFontScaling === undefined),
      'System text scaling must not be truncated or capped');

    props.state.index = 4;
    await act(async () => root.update(element()));
    assert.deepEqual(buttons()[4].props.accessibilityState, { selected: true });
    assert.equal(scrolls.at(-1).x, 4 * flattenStyle(buttons()[4].props.style).width,
      'Newly selected off-screen destination scrolls into view');
    props.state.index = 0;
    await act(async () => root.update(element()));
    await act(async () => { buttons()[0].props.onPress(); buttons()[1].props.onPress(); });
    assert.deepEqual(navigations, [['Practice', undefined]], 'Selected tab must not create another navigation entry');
    assert.equal(events[0].type, 'tabPress');
    prevented = true;
    await act(async () => { buttons()[2].props.onPress(); buttons()[2].props.onLongPress(); });
    assert.equal(navigations.length, 1, 'Prevented tab events must stay prevented');
    assert.equal(events.at(-1).type, 'tabLongPress');
    await act(async () => { root.root.findAllByType('View')[0].props.onLayout({ nativeEvent: { layout: { height: 286 } } }); });
    assert.equal(heights.at(-1), 286, 'Navigator receives actual intrinsic bar height');
    await act(async () => listeners.get('keyboardDidShow')());
    assert.equal(root.toJSON(), null);
    assert.equal(heights.at(-1), 0);
    await act(async () => listeners.get('keyboardDidHide')());
    assert.equal(buttons().length, 5);

    dimensions = { width: 390, height: 844, fontScale: 1.5 };
    await act(async () => root.update(element()));
    assert.equal(root.root.findAllByType('ScrollView').length, 0,
      'Medium enlarged text uses a readable, two-row portrait grid');
    assert.ok(buttons().every(node => flattenStyle(node.props.style).width >= 112));
    assert.equal(Math.ceil(buttons().length / Math.floor(390 / flattenStyle(buttons()[0].props.style).width)), 2);

    dimensions = { width: 320, height: 680, fontScale: 1.5 };
    await act(async () => root.update(element()));
    assert.equal(root.root.findByType('ScrollView').props.horizontal, true,
      'Narrow iPhone switches to scrolling before a three-row grid is needed');
    assert.ok(buttons().every(node => flattenStyle(node.props.style).width >= 112));

    dimensions = { width: 1032, height: 1376, fontScale: 3.571 };
    await act(async () => root.update(element()));
    assert.equal(root.root.findAllByType('ScrollView').length, 0,
      'Roomy iPad retains its existing single-row, five-destination layout');
    assert.ok(buttons().every(node => flattenStyle(node.props.style).width >= 200));
    assert.equal(Math.floor(1032 / flattenStyle(buttons()[0].props.style).width), 5);

    dimensions = { width: 440, height: 956, fontScale: 3.571 };
    await act(async () => root.update(element()));
    for (const index of [1, 2, 4]) descriptors[String(index)].options.tabBarItemStyle = { display: 'none' };
    descriptors['5'].options.tabBarItemStyle = {};
    descriptors['3'].options.title = 'How to Play';
    await act(async () => root.update(element()));
    assert.deepEqual(buttons().map(node => node.props.accessibilityLabel), ['Daily', 'How to Play', 'Sign in'], 'Sign-out removes member destinations in the enlarged navigator too');
    dimensions = { width: 840, height: 400, fontScale: 3.571 };
    await act(async () => root.update(element()));
    assert.equal(root.root.findByType('ScrollView').props.horizontal, true, 'Short windows retain content space with a scrollable bar');
    assert.ok(buttons().every(node => flattenStyle(node.props.style).width >= 200),
      'Landscape tab width respects enlarged text and scrolls horizontally');
    dimensions = { width: 440, height: 956, fontScale: 1 };
    await act(async () => root.update(element()));
    assert.equal(root.root.findAllByType('DefaultTabBar').length, 1, 'Ordinary text keeps the familiar one-row navigator');
  } finally { await act(async () => root.unmount()); }
  assert.equal(listeners.size, 0);
});

test('a listed Flashback Draft is a fourth, title-only Daily that does not change the three-Daily handoff', async () => {
  const flashback = { environment: 'flashback', set_id: 'tla', title: 'Flashback Draft: Avatar' };
  const h = await fixture({ daily: { ...status([90, 80, 85], true), flashback } });
  try {
    assert.match(h.text(), /04\s*Flashback Draft: Avatar\s*Play/);
    assert.match(h.text(), /DAILIES COMPLETE/, 'the extra Daily does not hold back the Practice handoff');
    assert.doesNotMatch(h.text(), /of 3 complete|of 4 complete/);
    await h.press('Play Flashback Draft: Avatar');
    assert.deepEqual(h.destinations.at(-1), { pathname: '/draft-run', params: { environment: 'flashback' } });
    h.readDaily(async () => ({ ...status([90, 80, 85], true), flashback,
      daily_history: [...status([90, 80, 85], true).daily_history, { date: day(), mode: 'draft_run', set_id: 'flashback', score: 72 }] }));
    await h.resume();
    assert.match(h.text(), /Flashback Draft: Avatar\s*Complete ·\s*72\s*\/100\s*View result/);
    assert.ok(h.root.root.findAllByType('Pressable').some(node => node.props.accessibilityLabel === 'View result for Flashback Draft: Avatar'));
    for (const listing of [null, { ...flashback, title: '' }, { ...flashback, environment: 'mixed' }]) {
      h.readDaily(async () => ({ ...status([90], true), flashback: listing }));
      await h.resume();
      assert.doesNotMatch(h.text(), /\b04\b|Flashback/, JSON.stringify(listing));
    }
  } finally { await h.close(); }
});

test('Daily preserves loaded completion and zero scores through refresh failure, then retries', async () => {
  const h = await fixture({ daily: status([0, 87, 100]) });
  try {
    assert.doesNotMatch(h.text(), /of 3 complete/, 'the home shows no Daily count');
    assert.match(h.text(), /Complete ·\s+0\s*\/100/);
    assert.doesNotMatch(h.text(), /0-day streak/, 'zero streak is intentionally omitted to match the website');
    assert.match(h.text(), /Create a free account/);
    const pending = deferred(); h.readDaily(() => pending.promise);
    await h.resume();
    assert.match(h.text(), /Complete ·\s+100\s*\/100/);
    assert.doesNotMatch(h.text(), /\d\s+of 3 complete/,'unknown refresh progress is not reclassified');
    await act(async () => { pending.reject(Error('offline')); await flush(); });
    assert.match(h.text(), /Couldn’t load your progress\. You can still resume your Daily\./);
    assert.match(h.text(), /Complete ·\s+100\s*\/100/);
    h.readDaily(async () => status([87]));
    await h.press('Retry');
    assert.match(h.text(), /Complete ·\s+87\s*\/100/);
    assert.doesNotMatch(h.text(), /of 3 complete/);
    assert.doesNotMatch(h.text(), /temporarily unavailable/);
    const dailyCards = h.root.root.findAllByType('Pressable').filter(node => /^(?:Play Daily |View result for Daily )/.test(node.props.accessibilityLabel || ''));
    assert.deepEqual(dailyCards.map(node => node.props.accessibilityLabel), ['View result for Daily Draft Run', 'Play Daily Latest Set', 'Play Daily Powered Cube']);
  } finally { await h.close(); }
});

test('unknown progress is never zero and account B cannot retain A completion on failure', async () => {
  const h = await fixture({ session: session('A'), daily: status([87], true) });
  try {
    const pending = deferred(); h.readDaily(() => pending.promise);
    await h.write(session('B'));
    assert.doesNotMatch(h.text(), /87\s*\/100|0\s+of 3 complete|0-day streak|Start here/);
    assert.doesNotMatch(h.text(), /Checking streak|day streak|New Dailies/i, 'unknown progress must not leak streak or reset info');
    await act(async () => { pending.reject(Error('offline')); await flush(); });
    assert.match(h.text(), /Couldn’t load your progress\. You can still resume your Daily\./);
    assert.doesNotMatch(h.text(), /87\s*\/100|0\s+of 3 complete/);
  } finally { await h.close(); }
});

test('an old account response cannot overwrite new identity progress', async () => {
  const h = await fixture({ session: session('A') });
  try {
    const old = deferred(); h.readDaily(() => old.promise); await h.resume();
    h.readDaily(async () => status([42], true)); await h.write(session('B'));
    await act(async () => { old.resolve(status([99, 99, 99], true)); await flush(); });
    assert.match(h.text(), /Complete ·\s+42\s*\/100/); assert.doesNotMatch(h.text(), /99\s*\/100/);
  } finally { await h.close(); }
});

test('account check failure preserves sign-in, authoritative expiration changes guest tabs', async () => {
  const h = await fixture({ tabs: true, session: session('A') });
  try {
    h.readAccount(async () => { throw Error('offline'); }); await h.resume();
    assert.ok(h.current().accountToken); assert.ok(h.visibleTabs().includes('My Pack One'));
    h.readAccount(async () => { throw new h.ApiError(401); }); await h.resume();
    assert.equal(h.current().accountToken, undefined);
    assert.deepEqual(h.visibleTabs(), ['Daily', 'How to Play', 'Sign in']);
  } finally { await h.close(); }
});

test('late expiration from A never clears a successfully switched B session', async () => {
  const h = await fixture({ tabs: true, session: session('A') });
  try {
    const old = deferred(); h.readAccount(() => old.promise); await h.resume();
    await h.write(session('B'));
    await act(async () => { old.reject(new h.ApiError(401)); await flush(); });
    assert.equal(h.current().accountUser.id, 'B'); assert.ok(h.visibleTabs().includes('My Pack One'));
  } finally { await h.close(); }
});

test('Pacific clock uses game-day midnight across both DST boundaries', () => {
  const clock = compiler({})('src/dailyClock.ts');
  assert.equal(clock.pacificDay(new Date('2026-10-03T06:59:00Z')), '2026-10-02');
  assert.equal(clock.dailyResetCue(new Date('2026-03-08T08:00:00Z')), 'New Dailies in 23h');
  assert.equal(clock.dailyResetCue(new Date('2026-11-01T07:00:00Z')), 'New Dailies in 25h');
});

// Route groups do not contribute to Expo Router URLs. Duplicate root files can
// silently reopen the old homepage after an otherwise clean integration.
test('each public tab URL has exactly one screen implementation', () => {
  for (const name of ['index', 'practice', 'career', 'learn', 'leaderboard']) {
    assert.ok(fs.existsSync(path.resolve(`app/(tabs)/${name}.tsx`)));
    assert.equal(fs.existsSync(path.resolve(`app/${name}.tsx`)), false, `Duplicate /${name} route`);
  }
});

// Exercise the installed navigator. A child return must retain the tabs' key,
// history and nested state, not merely render a second copy of the same screen.
function returnStack(child) {
  const { StackRouter } = require(path.resolve('node_modules/expo-router/build/react-navigation/routers/StackRouter.js'));
  const navigator = StackRouter({ initialRouteName: '(tabs)' });
  const tabs = { key: 'saved-tabs', type: 'tab', index: 1, routeNames: ['index', 'practice', 'career'],
    routes: [{ key: 'daily', name: 'index' }, { key: 'practice', name: 'practice', params: { environment: 'mixed' } }, { key: 'career', name: 'career' }],
    history: [{ type: 'route', key: 'daily' }, { type: 'route', key: 'practice' }] };
  let state = { stale: false, type: 'stack', key: 'root', index: 2,
    routeNames: ['(tabs)', 'account', child], preloadedRoutes: [],
    routes: [{ key: 'existing-tabs', name: '(tabs)', state: tabs }, { key: 'account', name: 'account' }, { key: 'child', name: child }] };
  const options = { routeNames: state.routeNames, routeParamList: {}, routeGetIdList: {} };
  return { tabs, state: () => state, dispatch(type, destination) {
    const screen = destination === '/' ? 'index' : destination.slice(1);
    state = navigator.getStateForAction(state, { type, payload: { name: '(tabs)', params: { screen } } }, options);
  } };
}

test('tab returns pop child screens and preserve the existing navigator state', () => {
  for (const [child, destination, oldAction] of [['account-profile', '/career', 'PUSH'], ['set-archive', '/practice', 'PUSH'], ['account-delete', '/', 'REPLACE']]) {
    const old = returnStack(child); old.dispatch(oldAction, destination);
    assert.equal(old.state().routes.filter(route => route.name === '(tabs)').length, 2, 'Reproduces the prior duplicate-tab stack');
    const fixed = returnStack(child); fixed.dispatch('POP_TO', destination);
    assert.equal(fixed.state().routes.length, 1);
    assert.equal(fixed.state().routes[0].key, 'existing-tabs');
    assert.equal(fixed.state().routes[0].state, fixed.tabs, 'Filters, history and mounted tab state remain attached');
    assert.equal(fixed.state().routes[0].params.screen, destination === '/' ? 'index' : destination.slice(1));
  }
});

test('archive play action returns to the existing Practice tab', async () => {
  const stack = returnStack('set-archive');
  const native = Object.fromEntries(['Pressable', 'Text', 'View', 'ScrollView'].map(name => [name, host(name)]));
  const load = compiler({
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'react-native': { ...native, StyleSheet: { create: x => x }, Linking: { openURL: async () => {} } },
    'expo-image': { Image: host('Image') },
    'expo-router': { useLocalSearchParams: () => ({ setId: 'msh' }), router: { dismissTo: to => stack.dispatch('POP_TO', to) } },
    '@/src/components/Text': { Text: native.Text }, '@/src/components/ScreenArea': { ScreenArea: host('SafeAreaView') },
    '@/src/tcgplayer': { tcgplayerUrl: () => 'https://example.invalid' },
  });
  const Screen = load('app/set-archive.tsx').default;
  let root;
  await act(async () => { root = Renderer.create(React.createElement(Screen)); });
  try {
    const button = root.root.findAllByType('Pressable').find(node => text(node).trim() === 'Open Practice');
    assert.ok(button); await act(async () => button.props.onPress());
    assert.equal(stack.state().routes.length, 1);
    assert.equal(stack.state().routes[0].state, stack.tabs);
    assert.equal(stack.state().routes[0].params.screen, 'practice');
  } finally { await act(async () => root.unmount()); }
});

for (const fails of [false, true]) test(`deletion ${fails ? 'failure retains the current screen and identity' : 'success clears identity before returning to the existing Daily tabs'}`, async () => {
  const stack = returnStack('account-delete'), events = [];
  let confirmation;
  const native = Object.fromEntries(['Pressable', 'Text', 'View', 'ScrollView', 'TextInput', 'ActivityIndicator'].map(name => [name, host(name)]));
  const guest = session('guest');
  const accountSession = session('A');
  const load = compiler({
    'react-native': { ...native, StyleSheet: { create: x => x }, Platform: { OS: 'android' }, Linking: { openURL: async () => {} },
      Alert: { alert: (_title, _body, buttons) => { confirmation = buttons.find(button => button.style === 'destructive').onPress; } } },
    'expo-router': { router: { dismissTo: to => { events.push('return'); stack.dispatch('POP_TO', to); } } },
    'expo-web-browser': {}, '@/src/components/Text': { Text: native.Text }, '@/src/components/ScreenArea': { ScreenArea: host('SafeAreaView') },
    '@/src/hooks/useAccountState': { useAccountState: () => ({ session: accountSession, account: { deletion: { enabled: true, method: 'password' } }, busy: false,
      clearAccount: value => { assert.equal(value, guest); events.push('clear'); } }) },
    '@/src/api/account': { deleteMobileAccount: async (_session, body) => { assert.deepEqual(body, { currentPassword: 'fixture' }); events.push('delete'); if (fails) throw Error('Delete unavailable'); } },
    '@/src/api/guest': { ensureGuestSession: async () => { events.push('guest'); return guest; } },
    '@/src/api/apple-subscriptions': { loadNativeAppleSubscriptionStatus: async () => ({ subscription: { linked: false, active: false } }) },
    '@/src/iap/apple-store': {},
  });
  const Screen = load('app/account-delete.tsx').default;
  let root;
  await act(async () => { root = Renderer.create(React.createElement(Screen)); await flush(); });
  try {
    await act(async () => root.root.findByProps({ accessibilityLabel: 'Current password for account deletion' }).props.onChangeText('fixture'));
    const button = root.root.findAllByType('Pressable').find(node => text(node).trim() === 'Permanently delete account');
    assert.ok(button); assert.equal(button.props.disabled, false);
    await act(async () => button.props.onPress());
    assert.deepEqual(events, [], 'Confirmation remains required');
    await act(async () => { confirmation(); await flush(); });
    assert.deepEqual(events, fails ? ['delete'] : ['delete', 'guest', 'clear', 'return']);
    assert.equal(stack.state().routes.length, fails ? 3 : 1);
    if (fails) assert.match(text(root.toJSON()), /Delete unavailable/);
    else { assert.equal(stack.state().routes[0].state, stack.tabs); assert.equal(stack.state().routes[0].params.screen, 'index'); }
  } finally { await act(async () => root.unmount()); }
});

test('native Latest Set name uses current-day verified metadata and falls back to the title only', async () => {
  const h=await fixture({daily:{...status(),latest_daily_set_name:'Fixture Current Set'}});
  try {
    assert.match(h.text(), /Fixture Current Set/);
    h.readDaily(async()=>status());
    await h.resume();
    assert.doesNotMatch(h.text(), /Fixture Current Set/);
    assert.match(h.text(), /Latest Set/);
  } finally { await h.close(); }
});

test('native Daily countdown and streak require signed-in completion of all three runs', async () => {
  const cases = [
    ['signed account 0/3', session('A'), [], true, false],
    ['signed account 2/3', session('A'), [90, 80], true, false],
    ['guest 3/3', session('guest'), [90, 80, 85], false, false],
    ['signed account 3/3', session('A'), [90, 80, 85], true, true],
  ];
  for (const [description, user, scores, claimed, shouldShow] of cases) {
    const today = { ...status(scores, claimed), daily_streak: 9 };
    const h = await fixture({ session: user, daily: today });
    try {
      assert.match(h.text(), /Dailies/, description);
      assert.doesNotMatch(h.text(), /of 3 complete/, description+': no Daily count');
      assert.equal(/New Dailies/.test(h.text()), shouldShow, description + ': reset cue');
      assert.equal(/9\s*-day streak/.test(h.text()), shouldShow, description + ': streak cue');
    } finally { await h.close(); }
  }
});

test('native draft navigation titles identify every Daily and practice mode', () => {
  const Stack = host('Stack');
  Stack.Screen = host('StackScreen');
  const load = compiler({
    'expo-router': { Stack, router: {} },
    'expo-status-bar': { StatusBar: host('StatusBar') },
    'expo-application': {},
    'react-native': { Platform: { OS: 'ios' } },
    '@/src/components/AppleSubscriptionSync': { AppleSubscriptionSync: () => null },
    '@/src/components/GooglePlayBilling': { GooglePlayBillingRoot: ({children}) => children, GooglePlayElitePanel: () => null },
    '@/src/components/ReminderPushBridge': { ReminderPushBridge: () => null },
    '@/src/components/ScreenErrorBoundary': { ScreenErrorBoundary: () => null },
    '@/src/components/VersionGate': { VersionGate: host('VersionGate') },
    '@/src/components/BrandFonts': { BrandFonts: host('BrandFonts') },
    '@/src/navigation/session': { NavigationSessionProvider: host('NavigationSessionProvider') },
    '@/src/config': { config: {} },
    '@/src/api/client': { requestJson: () => { throw Error('No API calls expected'); } },
    '@/src/appearance': { themeColor: () => '#ffffff', useAppTheme: () => 'light' },
  });
  const root = load('app/_layout.tsx').default();
  function findScreen(element) {
    if (!React.isValidElement(element)) return undefined;
    if (element.type === Stack.Screen && element.props.name === 'draft-run') return element;
    for (const child of React.Children.toArray(element.props.children)) {
      const result = findScreen(child);
      if (result) return result;
    }
  }
  const screen = findScreen(root);
  assert.ok(screen, 'draft-run must have its own stack screen');
  for (const [params, title] of [
    [undefined, 'Draft Run'],
    [{ environment: 'mixed' }, 'Draft Run'],
    [{ environment: 'powered-cube' }, 'Powered Cube'],
    [{ environment: 'latest' }, 'Latest Set'],
    [{ environment: 'latest', ref: 'result_share' }, 'Latest Set'],
    [{ environment: 'unknown' }, 'Draft Run'],
    [{ environment: ['powered-cube'] }, 'Draft Run'],
    [{ mode: 'practice', environment: 'mixed' }, 'Draft Run Practice'],
    [{ mode: 'practice', environment: 'powered-cube' }, 'Powered Cube Practice'],
    [{ mode: 'practice', environment: 'mixed', setIds: 'ecl, tmt' }, 'Custom Set Practice'],
    [{ mode: 'practice', environment: 'mixed', setIds: ' , ! ' }, 'Draft Run Practice'],
    [{ mode: 'practice', environment: 'latest' }, 'Draft Run Practice'],
    [{ environment: 'mixed', setIds: 'ecl' }, 'Draft Run'],
  ]) {
    assert.equal(screen.props.options({ route: { params } }).title, title, JSON.stringify(params));
  }
});
