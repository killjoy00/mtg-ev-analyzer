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

const SHARE = 'a'.repeat(24);
const RUN = '11111111-1111-4111-8111-111111111111';
const PLAYER = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const SESSION = 'packone.mobile.session.v2';
const SAVED = 'packone.mobile.shared-run.v1';
const session = (account = ACCOUNT) => ({
  playerToken: `p1_${PLAYER}.${'A'.repeat(43)}`, subjectId: PLAYER,
  accountToken: (account === ACCOUNT ? 'B' : 'C').repeat(43), accountUser: { id: account },
});
const checkpoint = () => JSON.stringify({ shareId: SHARE, runId: RUN, playerId: PLAYER, accountUserId: ACCOUNT });
const host = (name) => function Host(props) { return React.createElement(name, props, props.children); };
function text(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  return Array.isArray(node) ? node.map(text).join(' ') : text(node.children || []);
}
async function flush() { for (let i = 0; i < 50; i += 1) await Promise.resolve(); }
function deferred() {
  let resolve;
  const promise = new Promise((yes) => { resolve = yes; });
  return { promise, resolve };
}
function compileGraph(mocks) {
  const cache = new Map();
  function load(file) {
    const filename = path.resolve(process.cwd(), file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const compiled = new Module(filename, module);
    compiled.filename = filename;
    compiled.paths = Module._nodeModulePaths(path.dirname(filename));
    cache.set(filename, compiled);
    compiled.require = (request) => {
      if (request === '@/src/components/Text') return { Text: mocks['react-native'].Text };
      if (request === '@/src/components/ScreenArea') return { ScreenArea: mocks['react-native-safe-area-context'].SafeAreaView };
      if (Object.hasOwn(mocks, request)) return mocks[request];
      const base = request.startsWith('@/') ? path.resolve(process.cwd(), request.slice(2))
        : request.startsWith('.') ? path.resolve(path.dirname(filename), request) : null;
      if (base) {
        const target = [base, `${base}.ts`, `${base}.tsx`].find((item) => fs.existsSync(item) && fs.statSync(item).isFile());
        if (target && /\.tsx?$/.test(target)) return load(target);
      }
      return Module.prototype.require.call(compiled, request);
    };
    compiled._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      fileName: filename,
    }).outputText, filename);
    return compiled.exports;
  }
  return load;
}

async function fixture(options = {}) {
  const store = new Map([[SESSION, JSON.stringify(options.session ?? session())]]);
  if (options.saved !== null) store.set(SAVED, options.saved ?? checkpoint());
  let locked = Boolean(options.locked);
  let route = options.route ?? '/';
  let params = {};
  let root;
  let sessionApi;
  const calls = [];
  const ScrollView = React.forwardRef(function ScrollViewHost(props, ref) {
    React.useImperativeHandle(ref, () => ({ scrollTo() {} }), []);
    return React.createElement('ScrollView', props, props.children);
  });
  const Image = host('Image');
  Image.prefetch = async () => {};
  const run = {
    id: RUN, environment: 'mixed', day: null, revision: 3, round: 0, run_length: 8,
    answers: [], complete: Boolean(options.complete), score: null, rerolls: { set: 0, pack: 0 }, set_reroll_allowed: false,
    leaderboard_eligible: false, current: { puzzle_id: 'saved-puzzle', set_id: 'msh', pack_number: 1, pick_number: 5,
      prior_picks: [], candidates: [{ id: 'a', name: 'Saved Card' }] },
  };
  function navigate(kind, destination) {
    calls.push([kind, destination]);
    route = typeof destination === 'string' ? destination : destination.pathname;
    params = typeof destination === 'string' ? {} : destination.params ?? {};
    root.update(React.createElement(Navigation));
  }
  const mocks = {
    '@/src/config': { config: { screenshots: { fixtures: false }, api: { origin: 'https://api.packone.pro' } } },
    'expo-router': {
      router: { push: (value) => navigate('push', value), replace: (value) => navigate('replace', value) },
      useLocalSearchParams: () => params,
      useFocusEffect(callback) { React.useEffect(callback, [callback]); },
    },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Pressable: host('Pressable'), View: host('View'), Text: host('Text'), ActivityIndicator: host('ActivityIndicator'),
      ScrollView, Modal: (props) => props.visible ? React.createElement('Modal', props, props.children) : null,
      StyleSheet: { create: (value) => value }, AccessibilityInfo: { announceForAccessibility() {} }, Share: { share: async () => {} },
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    'expo-image': { Image },
    'expo-web-browser': { openBrowserAsync: async () => ({ type: 'dismiss' }) },
    'expo-haptics': { selectionAsync: async () => {}, notificationAsync: async () => {}, NotificationFeedbackType: { Success: 'success' } },
    'expo-secure-store': {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
      async getItemAsync(key) {
        if (key === SAVED && locked) throw new Error('Secure store is locked.');
        if (key === SAVED && options.delayRead) return options.delayRead.promise;
        return store.get(key) ?? null;
      },
      async setItemAsync(key, value) { store.set(key, value); },
      async deleteItemAsync(key) { store.delete(key); },
    },
    '@/src/api/guest': { ensureGuestSession: async () => sessionApi.readSession() },
    '@/src/api/draftRun': {
      recordDraftRunView: async () => ({ ok: true }),
      DAILY_ENVIRONMENT_META: Object.fromEntries(['mixed', 'powered-cube', 'latest'].map((id) => [id, { title: id, eyebrow: id, description: id, resultTitle: id }])),
      isDailyEnvironment: (value) => ['mixed', 'powered-cube', 'latest'].includes(value),
      loadDailyStatus: async () => { throw new Error('Home enrichment offline.'); },
      loadDraftRun: async (id, current) => { calls.push(['get', id, current.accountUser?.id ?? null]); if (options.runError) throw Error('Run unavailable'); return run; },
      loadSharedDraftRunInfo: async () => { calls.push(['preview']); throw new Error('Saved run should not need invitation preview.'); },
      startSharedDraftRun: async () => { calls.push(['start']); throw new Error('Resume must never start another run.'); },
      startDailyDraftRun: async () => { calls.push(['daily']); throw new Error('Resume is not a Daily.'); },
    },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/storage/idempotency': { clearPracticeIdempotencyKey: async () => {}, practiceIdempotencyKey: async () => { throw new Error('No practice key.'); } },
    '@/src/theme': { colors: new Proxy({}, { get: () => '#000' }), spacing: new Proxy({}, { get: () => 8 }) },
  };
  const load = compileGraph(mocks);
  sessionApi = load('src/storage/session.ts');
  const Recovery = load('src/components/SharedRunRecovery.tsx').SharedRunRecovery;
  const Resume = load('app/resume-shared-run.tsx').default;
  const Shared = load('app/shared-run.tsx').default;
  function Navigation() {
    if (route === '/') return React.createElement(Recovery);
    if (route === '/shared-run') return React.createElement(Shared);
    // The native Stack retains the previous Resume route beneath Account.
    return React.createElement(React.Fragment, null, React.createElement(Resume),
      route === '/account' ? React.createElement('Text', null, 'Account sign-in boundary') : null);
  }
  await act(async () => { root = Renderer.create(React.createElement(Navigation)); await flush(); });
  const button = (label) => root.root.findAll((node) => node.type === 'Pressable' && (node.props.accessibilityLabel === label || text(node).trim() === label)).at(-1);
  return {
    calls, store,
    text: () => text(root.toJSON()),
    hasButton: (label) => Boolean(button(label)),
    async press(label) {
      const target = button(label);
      assert.ok(target, `Missing button: ${label}`);
      await act(async () => { target.props.onPress(); await flush(); });
    },
    async writeSession(next) { await act(async () => { await sessionApi.writeSession(next); await flush(); }); },
    unlock() { locked = false; },
    async close() { await act(async () => root.unmount()); },
  };
}

test('Practice recovery opens the stored shared run without the invitation URL or Daily enrichment', async () => {
  const h = await fixture();
  try {
    await h.press('Continue run');
    assert.match(h.text(), /Saved Card/);
    assert.deepEqual(h.calls.find(([kind]) => kind === 'get'), ['get', RUN, ACCOUNT]);
    assert.equal(h.calls.some(([kind]) => ['start', 'daily', 'preview'].includes(kind)), false);
    const destination = h.calls.find(([kind]) => kind === 'replace')[1];
    assert.deepEqual(destination, { pathname: '/shared-run', params: { shared: SHARE } });
    assert.equal(JSON.stringify(destination).includes(RUN), false);
  } finally { await h.close(); }
});

for (const saved of [null, 'malformed checkpoint']) {
  test(`Practice recovery handles ${saved === null ? 'missing' : 'corrupt'} storage without creating a run`, async () => {
    const h = await fixture({ saved });
    try {
      assert.equal(h.hasButton('Continue run'), false);
      assert.doesNotMatch(h.text(), /Your last shared run|No shared run is saved for this account/, 'empty Practice should not show a speculative shared-activity panel');
      assert.equal(h.calls.some(([kind]) => ['get', 'start', 'replace'].includes(kind)), false);
    } finally { await h.close(); }
  });
}

test('another account cannot discover the previous account checkpoint from Practice', async () => {
  const h = await fixture({ session: session(OTHER) });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    assert.doesNotMatch(h.text(), /Your last shared run|No shared run is saved for this account/, 'empty Practice should not show a speculative shared-activity panel');
    assert.equal(h.calls.some(([kind]) => kind === 'get' || kind === 'replace'), false);
    assert.equal(h.store.get(SAVED), checkpoint());
  } finally { await h.close(); }
});

test('guest recovery requests sign-in and a saved same-account session resumes afterward', async () => {
  const h = await fixture({ route: '/resume-shared-run', session: { playerToken: session().playerToken, subjectId: PLAYER } });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    assert.match(h.text(), /If you were signed in when you played it, sign in to that account/);
    await h.press('Sign in');
    await h.writeSession(session());
    assert.match(h.text(), /Saved Card/);
    assert.equal(h.calls.some(([kind]) => kind === 'start'), false);
  } finally { await h.close(); }
});

test('a guest sees and reopens their own shared run without signing in', async () => {
  const guest = { playerToken: session().playerToken, subjectId: PLAYER };
  const saved = JSON.stringify({ shareId: SHARE, runId: RUN, playerId: PLAYER, accountUserId: null });
  const h = await fixture({ session: guest, saved });
  try {
    assert.match(h.text(), /Your last shared run/);
    await h.press('Continue run');
    assert.match(h.text(), /Saved Card/);
    assert.deepEqual(h.calls.find(([kind]) => kind === 'get'), ['get', RUN, null]);
    assert.equal(h.calls.some(([kind]) => kind === 'start'), false);
    assert.doesNotMatch(fs.readFileSync('src/screens/practice.tsx', 'utf8'), /guest \? null : <SharedRunRecovery/, 'Practice shows the panel to guests too');
  } finally { await h.close(); }
});

test('an identity change during discovery cannot route to the previous account run', async () => {
  const read = deferred();
  const h = await fixture({ delayRead: read });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    await h.writeSession(session(OTHER));
    await act(async () => { read.resolve(checkpoint()); await flush(); });
    assert.equal(h.calls.some(([kind]) => kind === 'replace' || kind === 'get'), false);
    assert.doesNotMatch(h.text(), /Your last shared run|No shared run is saved for this account/, 'empty Practice should not show a speculative shared-activity panel');
  } finally { await h.close(); }
});

test('locked storage keeps the checkpoint and offers a read-only retry', async () => {
  const h = await fixture({ locked: true });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    assert.match(h.text(), /Couldn’t load your shared run/);
    assert.equal(h.store.get(SAVED), checkpoint());
    h.unlock();
    await h.press('Try again');
    await h.press('Continue run');
    assert.match(h.text(), /Saved Card/);
    assert.equal(h.calls.some(([kind]) => kind === 'start'), false);
  } finally { await h.close(); }
});

test('a player-token and subject mismatch cannot discover a checkpoint', async () => {
  const h = await fixture({ session: { ...session(), subjectId: OTHER } });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    assert.doesNotMatch(h.text(), /Your last shared run|No shared run is saved for this account/, 'empty Practice should not show a speculative shared-activity panel');
    assert.equal(h.calls.some(([kind]) => kind === 'get' || kind === 'replace'), false);
  } finally { await h.close(); }
});


test('a completed checkpoint exposes View result without creating an attempt', async () => {
  const h = await fixture({ complete: true });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    assert.equal(h.hasButton('View result'), true);
    await h.press('View result');
    assert.equal(h.calls.some(([kind]) => kind === 'start'), false);
  } finally { await h.close(); }
});

test('an unavailable server run never offers an unverified continuation or replacement', async () => {
  const h = await fixture({ runError: true });
  try {
    assert.equal(h.hasButton('Continue run'), false);
    assert.equal(h.hasButton('View result'), false);
    assert.match(h.text(), /It’s still saved/);
    await h.press('Try again');
    assert.equal(h.calls.some(([kind]) => ['start', 'daily', 'replace'].includes(kind)), false);
    assert.equal(h.store.get(SAVED), checkpoint());
  } finally { await h.close(); }
});
