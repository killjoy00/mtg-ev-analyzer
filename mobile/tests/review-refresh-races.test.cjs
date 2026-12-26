const fs = require('node:fs');
const path = require('node:path');
const { compileModule: compileNativeModule } = require('./support/compile-module.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { act } = TestRenderer;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function host(name) {
  return function Host(props) {
    return React.createElement(name, props, props.children);
  };
}

const ScrollView = React.forwardRef(function ScrollViewHost(props, ref) {
  React.useImperativeHandle(ref, () => ({ scrollTo() {} }), []);
  return React.createElement('ScrollView', props, props.children);
});

function compileModule(relativePath, mocks) {
  return compileNativeModule(relativePath, mocks, { resolve: (request) => {
    if (request === '@/src/storage/session') return { readSession: () => mocks['@/src/api/guest'].ensureGuestSession(), subscribeSession: () => () => {}, ...mocks[request] };
    if (request === '@/src/navigation/session' && !mocks[request]) return { useNavigationSession: () => ({ session: { accountToken: 'member' } }) };
  } });
}

function compileScreen(relativePath, mocks) {
  if (relativePath === 'src/screens/index.tsx') {
    // The production build checks direct inventory first. A disabled server
    // is an empty reservation, distinct from a failed inventory lookup.
    mocks = {
      '@/src/api/client': { requestJson: async (url) => {
        assert.match(url, /^\/draft\/v1\/sponsorships[?]/);
        return { enabled: false, creatives: {} };
      } },
      ...mocks,
    };
  }
  return compileModule(relativePath, mocks).default;
}

function renderedText(node) {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join(' ');
  return renderedText(node.children || []);
}

function focusControl() {
  // Navigation focuses every mounted subscriber, including child settings panels.
  const callbacks = new Set();
  return {
    useFocusEffect(next) {
      React.useEffect(() => {
        callbacks.add(next);
        const cleanup = next();
        return () => { callbacks.delete(next); cleanup?.(); };
      }, [next]);
    },
    trigger() {
      if (!callbacks.size) throw new Error('focus callback not mounted');
      for (const callback of callbacks) callback();
    },
  };
}

const theme = {
  colors: new Proxy({}, { get: () => '#000' }),
  spacing: new Proxy({}, { get: () => 8 }),
};

function dailyStatus(day, complete = false) {
  return {
    day,
    capabilities: [],
    player: { claimed: false },
    ranking_identity: { eligible: true },
    daily_streak: complete ? 2 : 0,
    daily_history: complete ? [{
      date: day,
      set_id: 'mixed',
      mode: 'draft_run',
      score: 87,
      rank: 1,
      total: 10,
    }] : [],
  };
}

test('Home refreshes loaded Daily state on focus and Pacific rollover without blanking it', async () => {
  const focus = focusControl();
  const guest = { playerToken: 'guest-token' };
  let calls = 0;
  let intervalCallback = null;
  const priorSetInterval = globalThis.setInterval;
  const priorClearInterval = globalThis.clearInterval;
  globalThis.setInterval = (callback) => {
    intervalCallback = callback;
    return 1;
  };
  globalThis.clearInterval = () => {};

  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-image': { Image: host('Image') },
    'expo-router': {
      router: { push() {} },
      useFocusEffect: focus.useFocusEffect,
    },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Pressable: host('Pressable'),
      ScrollView,
      StyleSheet: { create: (value) => value },
      Text: host('Text'),
      View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/draftRun': {
      DAILY_ENVIRONMENT_META: {
        mixed: { title: 'Draft Run', eyebrow: 'DAILY DRAFT RUN', description: '' },
        'powered-cube': { title: 'Powered Cube', eyebrow: 'POWERED CUBE DAILY', description: '' },
        latest: { title: 'Latest Set', eyebrow: 'LATEST SET DAILY', description: '' },
      },
      loadDailyStatus: async () => {
        calls += 1;
        if (calls === 1) return dailyStatus('2000-01-01', false);
        const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
        const status = dailyStatus(day, true);
        if (calls >= 3) {
          status.latest_daily_set_name = 'A Long Verified Latest Set Name';
          status.daily_history = [
            { ...status.daily_history[0], score: 0 },
            { ...status.daily_history[0], set_id: 'latest', score: 93 },
            { ...status.daily_history[0], set_id: 'powered-cube', score: 100 },
          ];
        }
        return status;
      },
    },
    '@/src/api/guest': { ensureGuestSession: async () => guest },
    '@/src/api/patreon': { loadNativePatreonStatus: async () => ({ ads_allowed: false }) },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://example.invalid/magic' },
    '@/src/theme': theme,
  };

  let root;
  try {
    const HomeScreen = compileScreen('src/screens/index.tsx', mocks);
    await act(async () => {
      root = TestRenderer.create(React.createElement(HomeScreen));
      await Promise.resolve();
      await Promise.resolve();
    });

    assert.equal(calls, 1);
    assert.equal(root.root.findAll(
      (node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Play Daily Draft Run',
    ).length, 1);

    await act(async () => {
      intervalCallback();
      await Promise.resolve();
      await Promise.resolve();
    });

    assert.equal(calls, 2, 'Pacific day mismatch should refresh');
    assert.equal(root.root.findAll(
      (node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'View result for Daily Draft Run',
    ).length, 1);

    await act(async () => {
      focus.trigger();
      await Promise.resolve();
      await Promise.resolve();
    });
    assert.equal(calls, 3, 'returning focus should revalidate Daily completion');

    // Regression #2140: each home score is a separate, naturally measured
    // native Text, not nested inside the smaller fixed-height body Text.
    // This structural check complements native screenshot acceptance.
    for (const value of [0, 93, 100]) {
      const scores = root.root.findAll(node => node.type === 'Text'
        && node.props.style?.fontSize === 22 && renderedText(node) === String(value));
      assert.equal(scores.length, 1, `one prominent home score for ${value}`);
      const score = scores[0];
      for (const key of ['lineHeight', 'height', 'maxHeight', 'letterSpacing']) {
        assert.equal(score.props.style[key], undefined, `score must not constrain ${key}`);
      }
      assert.notEqual(score.props.allowFontScaling, false);
      assert.equal(score.props.numberOfLines, undefined);
      let group = score.parent;
      while (group && group.type !== 'View') {
        assert.notEqual(group.type, 'Text', 'score must not be nested in body text');
        group = group.parent;
      }
      assert.ok(group, 'score has an independent native layout');
      assert.equal(group.props.style.flexDirection, 'row');
      assert.equal(group.props.style.alignItems, 'baseline');
      assert.equal(group.props.style.flexWrap, 'wrap');
      assert.equal(group.findAll(node => node.type === 'Text' && renderedText(node) === '/100').length, 1);
    }
    assert.match(renderedText(root.toJSON()), /A Long Verified Latest Set Name/);
    assert.equal(root.root.findAll(node => node.type === 'Pressable' && /^View result for Daily/.test(node.props.accessibilityLabel || '')).length, 3);


    await act(async () => root.unmount());
  } finally {
    globalThis.setInterval = priorSetInterval;
    globalThis.clearInterval = priorClearInterval;
  }
});

function profile(name) {
  return {
    player: { display_name: name, profile_public: false },
    summary: {
      games: 1,
      average_score: 80,
      best_score: 80,
      challenge_wins: 0,
      challenge_losses: 0,
      challenge_ties: 0,
      daily_games: 1,
      environments_played: 1,
      current_streak: 1,
      best_streak: 1,
    },
    environment_total: 1,
    by_set: [],
    by_mode: [],
    best_environments: [],
    current_season: null,
    daily_history: [],
    recent: [],
    trend: [],
    achievements: [],
  };
}

function historyRow(cursor, score) {
  return {
    cursor,
    played_at: '2026-09-26T12:00:00Z',
    set_id: 'mixed',
    mode: 'draft_run',
    score,
    is_daily: true,
  };
}

test('Career rejects a stale pagination page after account identity changes', async () => {
  const focus = focusControl();
  const pageA = deferred();
  const sessionA = { playerToken: 'player-a', accountToken: 'account-a' };
  const sessionB = { playerToken: 'player-b', accountToken: 'account-b' };
  let sessionCalls = 0;

  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-router': { router: { push() {} }, useFocusEffect: focus.useFocusEffect },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      ActivityIndicator: host('ActivityIndicator'),
      FlatList: (props) => React.createElement('FlatList', props, props.ListHeaderComponent, props.ListFooterComponent),
      Pressable: host('Pressable'),
      Share: { share: async () => {} },
      StyleSheet: { create: (value) => value },
      Text: host('Text'),
      View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/career': {
      loadMobileCareer: async (session) => profile(session === sessionA ? 'Player A' : 'Player B'),
      loadMobileCareerHistory: async (session, cursor) => {
        if (session === sessionA && cursor === 'a-next') return pageA.promise;
        if (session === sessionA) return { rows: [historyRow('a-1', 70)], next_cursor: 'a-next' };
        return { rows: [historyRow('b-1', 91)], next_cursor: null };
      },
    },
    '@/src/api/client': {
      ApiError: class ApiError extends Error {
        constructor(message, status) {
          super(message);
          this.status = status;
        }
      },
    },
    '@/src/api/draftRun': {
      DAILY_ENVIRONMENT_META: { mixed: { title: 'Draft Run' } },
      isDailyEnvironment: (value) => value === 'mixed',
    },
    '@/src/api/guest': {
      ensureGuestSession: async () => {
        sessionCalls += 1;
        return sessionCalls === 1 ? sessionA : sessionB;
      },
    },
    '@/src/storage/session': {
      readSession: async () => sessionCalls <= 1 ? sessionA : sessionB,
      subscribeSession: () => () => {},
    },
    '@/src/components/ProfileOverview': { ProfileOverview: host('ProfileOverview') },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/theme': theme,
  };

  const CareerScreen = compileScreen('src/screens/career.tsx', mocks);
  let root;
  await act(async () => {
    root = TestRenderer.create(React.createElement(CareerScreen));
    await Promise.resolve();
    await Promise.resolve();
  });

  let list = root.root.findByType('FlatList');
  assert.deepEqual(list.props.data.map((row) => row.cursor), ['a-1']);

  await act(async () => {
    root.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'View all game history')[0].props.onPress();
  });
  await act(async () => {
    root.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityLabel === 'Load more')[0].props.onPress();
    await Promise.resolve();
  });

  await act(async () => {
    focus.trigger();
    await Promise.resolve();
    await Promise.resolve();
  });

  list = root.root.findByType('FlatList');
  assert.deepEqual(list.props.data.map((row) => row.cursor), ['b-1']);

  await act(async () => {
    pageA.resolve({ rows: [historyRow('a-2', 72)], next_cursor: null });
    await pageA.promise;
    await Promise.resolve();
  });

  list = root.root.findByType('FlatList');
  assert.deepEqual(
    list.props.data.map((row) => row.cursor),
    ['b-1'],
    'old account pagination must not append into the new identity',
  );

  await act(async () => root.unmount());
});

test('successful authentication returns to Practice even when optional profile/catalog enrichment fails', async () => {
  const guest = { playerToken: 'guest-token' };
  const signed = {
    playerToken: 'linked-player',
    accountToken: 'account-token',
    accountUser: { id: 'user-1', email: 'player@example.com' },
  };
  const replaced = [];
  const result = {
    user: { id: 'user-1', email: 'player@example.com' },
    session: { token: 'account-token' },
    linked: {
      ok: true,
      merged: false,
      validatedDailyScore: false,
      playerId: 'player-1',
      token: 'linked-player',
      displayName: 'Player',
      rankingIdentity: { eligible: true },
    },
  };
  const accountState = {
    user: result.user,
    session: {},
    credentials: { password: true, google: false, apple: false },
    deletion: { enabled: true, available: true, googleOnly: false, method: 'password' },
  };

  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-apple-authentication': {
      isAvailableAsync: async () => true,
      signInAsync: async () => { throw new Error('not used'); },
      AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
      AppleAuthenticationButton: host('AppleAuthenticationButton'),
      AppleAuthenticationButtonType: { SIGN_IN: 0 },
      AppleAuthenticationButtonStyle: { BLACK: 0 },
    },
    'expo-router': {
      router: {
        dismissTo(value) { replaced.push(value); },
        push() {},
      },
      useLocalSearchParams: () => ({ returnTo: 'practice' }),
    },
    'expo-web-browser': {
      maybeCompleteAuthSession() {},
      openAuthSessionAsync: async () => ({ type: 'cancel' }),
    },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      ActivityIndicator: host('ActivityIndicator'),
      Alert: { alert() {} },
      Platform: { OS: 'ios' },
      Pressable: host('Pressable'),
      ScrollView,
      StyleSheet: { create: (value) => value },
      Text: host('Text'),
      TextInput: host('TextInput'),
      View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/client': {
      ApiError: class ApiError extends Error {
        constructor(message, status) {
          super(message);
          this.status = status;
        }
      },
    },
    '@/src/api/account': {
      changeMobilePassword: async () => ({ ok: true }),
      deleteMobileAccount: async () => ({ ok: true }),
      finishAppleDeletion: async () => ({ ok: true }),
      finishAppleSignIn: async () => ({ result, session: signed }),
      finishGoogleSignIn: async () => ({ result, session: signed }),
      finishNativeAppleSignIn: async () => ({ result, session: signed }),
      forgetAccountLocally: async (session) => session,
      loadMobileAccount: async () => accountState,
      requestMobilePasswordReset: async () => ({ ok: true, message: 'sent' }),
      requestMobileVerificationEmail: async () => ({ ok: true, message: 'sent' }),
      signInWithEmail: async () => ({ result, session: signed }),
      signOutMobileAccount: async () => guest,
      signUpWithEmail: async () => ({ result, session: signed }),
      startAppleDeletionVerification: async () => ({ flowToken: 'x', url: 'https://example.invalid' }),
      startAppleSignIn: async () => ({ flowToken: 'x', url: 'https://example.invalid' }),
      startDeletionVerification: async () => ({ ok: true, verification: 'email', expiresInSeconds: 600 }),
      startGoogleSignIn: async () => ({ url: 'https://example.invalid' }),
    },
    '@/src/api/career': {
      loadMobileCareer: async () => { throw new Error('profile enrichment offline'); },
      updateMobileProfile: async () => profile('Player'),
    },
    '@/src/api/draftRun': {
      isDailyEnvironment: (value) => value === 'mixed',
      loadSetCatalog: async () => { throw new Error('catalog enrichment offline'); },
    },
    '@/src/api/guest': { ensureGuestSession: async () => guest },
    '@/src/hooks/useAccountState': {
      useAccountState: () => {
        const [current, setCurrent] = React.useState(guest);
        const [hookMessage, setHookMessage] = React.useState(null);
        return {
          session: current,
          account: null,
          busy: false,
          message: hookMessage,
          enrichmentWarning: 'Some profile details could not refresh. Try again.',
          setMessage: setHookMessage,
          adoptSession: async (next) => { setCurrent(next); return accountState; },
          clearAccount: (next) => setCurrent(next),
        };
      },
    },
    '@/src/theme': theme,
  };

  const AccountScreen = compileScreen('app/account.tsx', mocks);
  let root;
  await act(async () => {
    root = TestRenderer.create(React.createElement(AccountScreen));
    await Promise.resolve();
    await Promise.resolve();
  });

  const email = root.root.findAll(
    (node) => node.type === 'TextInput' && node.props.accessibilityLabel === 'Email',
  )[0];
  const password = root.root.findAll(
    (node) => node.type === 'TextInput' && node.props.accessibilityLabel === 'Password',
  )[0];

  await act(async () => {
    email.props.onChangeText('player@example.com');
    password.props.onChangeText('password123');
  });

  const signIn = root.root.findAll((node) => (
    node.type === 'Pressable'
    && Object.prototype.hasOwnProperty.call(node.props, 'disabled')
    && node.findAll((child) => child.type === 'Text' && child.props.children === 'Sign in').length > 0
  ))[0];
  assert.ok(signIn, 'sign-in submit button should be mounted');

  await act(async () => {
    signIn.props.onPress();
    await Promise.resolve();
    await Promise.resolve();
  });

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });

  assert.ok(replaced.includes('/practice'), 'auth return must not wait for optional enrichment');
  assert.match(renderedText(root.toJSON()), /Signed in to your Pack One account/);
  assert.match(renderedText(root.toJSON()), /profile details could not refresh/i);

  await act(async () => root.unmount());
});


test('Profile visibility toggles an initially public profile off and saves independently', async () => {
  const currentProfile = { ...profile('Public Player'), player: { ...profile('Public Player').player, profile_public: true } };
  const writes = [];
  const mocks = {
    'expo-router': { router: { push() {} } },
    'react-native': { Pressable: host('Pressable'), Switch: host('Switch'), View: host('View'), Text: host('Text'), StyleSheet: { create: value => value } },
    '@/src/api/reminders': { assertReminderAccount: async () => {} },
    '@/src/api/career': { updateMobileProfile: async (_session, body) => {
      writes.push(body);
      return { ...currentProfile, player: { ...currentProfile.player, profile_public: body.profilePublic } };
    } },
    '@/src/theme': theme,
  };
  const Settings = compileModule('src/components/ProfileVisibilitySettings.tsx', mocks).ProfileVisibilitySettings;
  const Wrapper = () => {
    const [record, adoptProfile] = React.useState(currentProfile);
    return React.createElement(Settings, { profile: record, session: { accountToken: 'account', playerToken: 'player' }, adoptProfile });
  };
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Wrapper)); });
  const toggle = () => root.root.findByType('Switch');
  assert.equal(toggle().props.value, true);
  await act(async () => toggle().props.onValueChange(false));
  assert.equal(toggle().props.value, false);
  assert.equal(writes.length, 0, 'visibility is explicitly saved');
  const save = root.root.findAll(node => node.type === 'Pressable' && renderedText(node).includes('Save privacy preference'))[0];
  await act(async () => { await save.props.onPress(); });
  assert.deepEqual(writes, [{ profilePublic: false, acceptPublicIdentityTerms: true }]);
  assert.equal(toggle().props.value, false);
  await act(async () => root.unmount());
});

test('shared account state hook stops loading and exposes account fetch failures', async () => {
  const focus = focusControl();
  const session = { playerToken: 'player', accountToken: 'account', accountUser: { id: 'account-id' } };
  const hook = compileModule('src/hooks/useAccountState.ts', {
    'expo-router': { router: { replace() {} }, useFocusEffect: focus.useFocusEffect },
    '@/src/api/client': { ApiError: class ApiError extends Error {} },
    '@/src/api/account': {
      forgetAccountLocally: async (value) => value,
      loadMobileAccount: async () => { throw new Error('account offline'); },
    },
    '@/src/api/career': { loadMobileCareer: async () => profile('Never loaded') },
    '@/src/api/draftRun': { loadSetCatalog: async () => ({ sets: [] }) },
    '@/src/api/guest': { ensureGuestSession: async () => session },
  }).useAccountState;

  function Harness() {
    const state = hook({ loadProfile: true, loadCatalog: true });
    return React.createElement('Text', null, `${state.busy}:${state.enrichmentBusy}:${state.message || 'none'}`);
  }

  let root;
  await act(async () => {
    root = TestRenderer.create(React.createElement(Harness));
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  assert.match(renderedText(root.toJSON()), /false:false:account offline/);
  await act(async () => root.unmount());
});


test('shared account state hook keeps focus refreshes ordered and rejects late enrichment', async () => {
  const focus = focusControl();
  const oldProfile = deferred();
  const sessionA = { playerToken: 'player-a', accountToken: 'account-a', accountUser: { id: 'a' } };
  const sessionB = { playerToken: 'player-b', accountToken: 'account-b', accountUser: { id: 'b' } };
  let sessionReads = 0;
  const hook = compileModule('src/hooks/useAccountState.ts', {
    'expo-router': { router: { replace() {} }, useFocusEffect: focus.useFocusEffect },
    '@/src/api/client': { ApiError: class ApiError extends Error {} },
    '@/src/api/account': {
      forgetAccountLocally: async (value) => value,
      loadMobileAccount: async (value) => ({
        user: value.accountUser,
        session: {},
        credentials: { password: true, google: false, apple: false },
        deletion: { enabled: true, available: true, googleOnly: false, method: 'password' },
      }),
    },
    '@/src/api/career': {
      loadMobileCareer: async (value) => value === sessionA ? oldProfile.promise : profile('Player B'),
    },
    '@/src/api/draftRun': {
      loadSetCatalog: async () => ({ sets: [] }),
    },
    '@/src/api/guest': {
      ensureGuestSession: async () => (++sessionReads === 1 ? sessionA : sessionB),
    },
  }).useAccountState;

  function Harness() {
    const state = hook({ loadProfile: true, loadCatalog: true });
    return React.createElement('Text', null, state.profile?.player.display_name || 'none');
  }

  let root;
  await act(async () => {
    root = TestRenderer.create(React.createElement(Harness));
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    await focus.trigger();
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.match(renderedText(root.toJSON()), /Player B/);
  await act(async () => {
    oldProfile.resolve(profile('Player A'));
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.match(renderedText(root.toJSON()), /Player B/);
  assert.doesNotMatch(renderedText(root.toJSON()), /Player A/);
  await act(async () => root.unmount());
});


test('Learn keeps core education native and opens each selected drafting guide directly', async () => {
  const pushed = [];
  const opened = [];
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-router': { router: { push(value) { pushed.push(value); } } },
    'expo-web-browser': { openBrowserAsync: async (url) => { opened.push(url); } },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Pressable: host('Pressable'), ScrollView, StyleSheet: { create: (value) => value },
      Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('src/screens/learn.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); });
  const press = async (label) => {
    const node = root.root.findAll((item) => item.type === 'Pressable' && item.props.accessibilityLabel === label)[0];
    assert.ok(node, label); await act(async () => { node.props.onPress(); await Promise.resolve(); });
  };
  await press('Open How to Play');
  assert.deepEqual(pushed, ['/how-to']);
  await press('Open Rank your top three before the reveal on packone.pro');
  await press('Open How to read estimated pick rates on packone.pro');
  await press('Open When staying open is worth it on packone.pro');
  await press('Open When to take the card that fits your deck on packone.pro');
  await press('Open Moving on from your first pick on packone.pro');
  await press('Open When to prioritize mana fixing on packone.pro');
  await press('Open Choosing between two removal spells on packone.pro');
  await press('Open Counting the cards that make a payoff work on packone.pro');
  assert.deepEqual(opened, [
    'https://packone.pro/learn/first-pick-discipline/', 'https://packone.pro/learn/reading-consensus/',
    'https://packone.pro/learn/staying-open/', 'https://packone.pro/learn/card-strength-vs-fit/',
    'https://packone.pro/learn/abandon-first-pick/', 'https://packone.pro/learn/mana-fixing/',
    'https://packone.pro/learn/choosing-removal/', 'https://packone.pro/learn/counting-payoffs/',
  ]);
  assert.doesNotMatch(renderedText(root.toJSON()), /canonical|single-source|credential|native rules/);
  await act(async () => root.unmount());
});

test('Learn exposes a visible retry message when the canonical browser handoff fails', async () => {
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-router': { router: { push() {} } },
    'expo-web-browser': { openBrowserAsync: async () => { throw new Error('browser unavailable'); } },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Pressable: host('Pressable'), ScrollView, StyleSheet: { create: (value) => value },
      Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/contentLinks': { canonicalContentUrl: () => 'https://packone.pro/contact/' },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('src/screens/learn.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); });
  const contact = root.root.findAll((item) => item.type === 'Pressable' && item.props.accessibilityLabel === 'Open Rank your top three before the reveal on packone.pro')[0];
  await act(async () => { contact.props.onPress(); await Promise.resolve(); await Promise.resolve(); });
  assert.match(renderedText(root.toJSON()), /Could not open Rank your top three before the reveal\. Try again when your browser is available\./);
  await act(async () => root.unmount());
});


test('published set archive preserves evidence with no card commerce', async () => {
  const archive = {
    setId: 'msh', replaySeats: 300, trainingDrafts: 5000, trainingPicks: 209999,
    experiencedCohortDrafts: 40480, winRateCutoff: '60%', averageTopSupport: '48.8%',
    withinTenPoints: '24%', historicalTopMatch: '68%', averageGap: '27.9%', thirtyPointGap: '42%',
    topCards: [{ name: 'Cosmic Cube', imageUrl: 'https://cards.example/cube.jpg' }],
    closeDecisions: [{ first: 'Cosmic Cube', second: 'The Mighty Thor, Jane Foster', firstSupport: '37.7%', secondSupport: '37.6%', gap: '0.1%' }],
  };
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-image': { Image: host('Image') },
    'expo-router': { router: { replace() {}, push() {} }, useLocalSearchParams: () => ({ setId: 'msh' }) },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Linking: { openURL: async () => { throw new Error('should not open'); } },
      Pressable: host('Pressable'), ScrollView, StyleSheet: { create: (value) => value },
      Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/content/setArchives': { setArchive: () => archive },
    '@/src/tcgplayer': { tcgplayerUrl: (name) => `https://partner.example/?card=${encodeURIComponent(name)}` },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('app/set-archive.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); });
  const text = renderedText(root.toJSON());
  // Same sentences as sets/msh/index.html.
  assert.match(text, /This page covers\s+300\s+drafts\./);
  assert.match(text, /learned from\s+209,999\s+picks across\s+5,000\s+drafts, taken from a pool of\s+40,480\s+drafts by players with at least a\s+60%\s+win rate/);
  assert.match(text, /had\s+27\.9\s+points more support than its second choice/);
  assert.doesNotMatch(text, /replay seats|consensus|cohort|calibrate/);
  assert.match(text, /48.8%/);
  assert.match(text, /Cosmic Cube/);
  assert.match(text, /37\.7%\s+support/);
  assert.doesNotMatch(text, /Affiliate disclosure|TCGplayer/);
  assert.equal(root.root.findAll(node => node.type === 'Pressable' && node.props.accessibilityRole === 'link').length, 0);
  assert.equal(root.root.findAll(node => node.type === 'Image' && node.props.accessibilityLabel === 'Cosmic Cube').length, 1);
  await act(async () => root.unmount());
});

test('published set archive does not attempt any card link or browser handoff', async () => {
  const archive = {
    setId: 'msh', replaySeats: 300, trainingDrafts: 5000, trainingPicks: 209999,
    experiencedCohortDrafts: 40480, winRateCutoff: '60%', averageTopSupport: '48.8%',
    withinTenPoints: '24%', historicalTopMatch: '68%', averageGap: '27.9%', thirtyPointGap: '42%',
    topCards: [{ name: 'Cosmic Cube', imageUrl: 'https://cards.example/cube.jpg' }], closeDecisions: [],
  };
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-image': { Image: host('Image') },
    'expo-router': { router: { replace() {}, push() {} }, useLocalSearchParams: () => ({ setId: 'msh' }) },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Linking: { openURL: async () => { throw new Error('no browser'); } },
      Pressable: host('Pressable'), ScrollView, StyleSheet: { create: (value) => value },
      Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/content/setArchives': { setArchive: () => archive },
    '@/src/tcgplayer': { tcgplayerUrl: () => 'https://partner.example/card' },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('app/set-archive.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); });
  assert.equal(root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityRole === 'link').length, 0);
  assert.doesNotMatch(renderedText(root.toJSON()), /TCGplayer|affiliate/i);
  assert.match(renderedText(root.toJSON()), /Marvel Super Heroes\s+first picks/);
  await act(async () => root.unmount());
});

test('published set web URLs rewrite only the four reviewed archives into native detail routes', () => {
  const compiled = { exports: compileNativeModule('src/linking.ts', {}) };
  for (const setId of ['msh', 'ecl', 'tmt', 'sos']) {
    assert.equal(compiled.exports.rewriteIncomingPath(`https://packone.pro/sets/${setId}/`), `/set-archive?setId=${setId}`);
  }
  assert.equal(compiled.exports.rewriteIncomingPath('https://packone.pro/sets/unknown/'), '/');
});


test('Android Daily home keeps the disclosed affiliate fallback for guests', async () => {
  const focus = focusControl();
  let membershipCalls = 0;
  const opened = [];
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-image': { Image: host('Image') },
    'expo-router': { router: { push() {} }, useFocusEffect: focus.useFocusEffect },
    'react-native': { Platform: { OS: 'android' }, AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Linking: { openURL: async (url) => { opened.push(url); } },
      Pressable: host('Pressable'), ScrollView, StyleSheet: { create: (value) => value },
      Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/draftRun': {
      DAILY_ENVIRONMENT_META: {
        mixed: { title: 'Draft Run', eyebrow: 'DAILY DRAFT RUN', description: '' },
        'powered-cube': { title: 'Powered Cube', eyebrow: 'POWERED CUBE DAILY', description: '' },
        latest: { title: 'Latest Set', eyebrow: 'LATEST SET DAILY', description: '' },
      },
      loadDailyStatus: async () => dailyStatus('2026-09-26', false),
    },
    '@/src/api/guest': { ensureGuestSession: async () => ({ playerToken: 'guest-token' }) },
    '@/src/api/patreon': { loadNativePatreonStatus: async () => { membershipCalls += 1; return { ads_allowed: false }; } },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://partner.example/magic' },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('src/screens/index.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); await Promise.resolve(); });
  assert.equal(membershipCalls, 0);
  const promo = root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Shop Magic on TCGplayer, affiliate link')[0];
  assert.ok(promo);
  assert.match(renderedText(root.toJSON()), /Affiliate link\. Pack One may earn a commission/);
  await act(async () => { promo.props.onPress(); await Promise.resolve(); });
  assert.deepEqual(opened, ['https://partner.example/magic']);
  await act(async () => root.unmount());
});

test('Daily home hides promotion for signed-in ad-free, failed, or unverified membership status', async () => {
  for (const membership of [
    async () => ({ ads_allowed: false }),
    async () => ({ ads_allowed: true, ad_free: true }),
    async () => ({ ads_allowed: true, account_capabilities: ['custom_corpus','unlimited_cube_practice'] }),
    async () => { throw new Error('offline'); },
    async () => ({ ads_allowed: null }),
  ]) {
    const focus = focusControl();
    const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
      'expo-image': { Image: host('Image') },
      'expo-router': { router: { push() {} }, useFocusEffect: focus.useFocusEffect },
      'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
        Linking: { openURL: async () => {} }, Pressable: host('Pressable'), ScrollView,
        StyleSheet: { create: (value) => value }, Text: host('Text'), View: host('View'),
      },
      'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
      '@/src/api/draftRun': {
        DAILY_ENVIRONMENT_META: {
          mixed: { title: 'Draft Run', eyebrow: 'DAILY DRAFT RUN', description: '' },
          'powered-cube': { title: 'Powered Cube', eyebrow: 'POWERED CUBE DAILY', description: '' },
          latest: { title: 'Latest Set', eyebrow: 'LATEST SET DAILY', description: '' },
        },
        loadDailyStatus: async () => dailyStatus('2026-09-26', false),
      },
      '@/src/api/guest': { ensureGuestSession: async () => ({ playerToken: 'player', accountToken: 'account' }) },
      '@/src/api/patreon': { loadNativePatreonStatus: membership },
      '@/src/hooks/useAppResume': { useAppResume() {} },
      '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://partner.example/magic' },
      '@/src/theme': theme,
    };
    const Screen = compileScreen('src/screens/index.tsx', mocks);
    let root;
    await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); await Promise.resolve(); });
    assert.equal(root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Shop Magic on TCGplayer, affiliate link').length, 0);
    await act(async () => root.unmount());
  }
});

test('Daily home rejects late promotion eligibility from a previous signed-in account', async () => {
  const focus = focusControl();
  const firstMembership = deferred();
  let sessions = 0;
  const accountA = { playerToken: 'player-a', accountToken: 'account-a' };
  const accountB = { playerToken: 'player-b', accountToken: 'account-b' };
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-image': { Image: host('Image') },
    'expo-router': { router: { push() {} }, useFocusEffect: focus.useFocusEffect },
    'react-native': { useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Linking: { openURL: async () => {} }, Pressable: host('Pressable'), ScrollView,
      StyleSheet: { create: (value) => value }, Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/draftRun': {
      DAILY_ENVIRONMENT_META: {
        mixed: { title: 'Draft Run', eyebrow: 'DAILY DRAFT RUN', description: '' },
        'powered-cube': { title: 'Powered Cube', eyebrow: 'POWERED CUBE DAILY', description: '' },
        latest: { title: 'Latest Set', eyebrow: 'LATEST SET DAILY', description: '' },
      },
      loadDailyStatus: async () => dailyStatus('2026-09-26', false),
    },
    '@/src/api/guest': { ensureGuestSession: async () => (++sessions === 1 ? accountA : accountB) },
    '@/src/api/patreon': {
      loadNativePatreonStatus: async (session) => session === accountA ? firstMembership.promise : { ads_allowed: false },
    },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://partner.example/magic' },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('src/screens/index.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); });
  await act(async () => { focus.trigger(); await Promise.resolve(); await Promise.resolve(); });
  assert.equal(root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Shop Magic on TCGplayer, affiliate link').length, 0);
  await act(async () => { firstMembership.resolve({ ads_allowed: true }); await firstMembership.promise; await Promise.resolve(); });
  assert.equal(root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Shop Magic on TCGplayer, affiliate link').length, 0);
  await act(async () => root.unmount());
});

test('Android Daily home shows a retryable error when its affiliate handoff fails', async () => {
  const focus = focusControl();
  const mocks = {
    '@/src/hooks/useCardCommerce': { useCardCommerce: () => true },
    'expo-image': { Image: host('Image') },
    'expo-router': { router: { push() {} }, useFocusEffect: focus.useFocusEffect },
    'react-native': { Platform: { OS: 'android' }, AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Linking: { openURL: async () => { throw new Error('no browser'); } }, Pressable: host('Pressable'), ScrollView,
      StyleSheet: { create: (value) => value }, Text: host('Text'), View: host('View'),
    },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/draftRun': {
      DAILY_ENVIRONMENT_META: {
        mixed: { title: 'Draft Run', eyebrow: 'DAILY DRAFT RUN', description: '' },
        'powered-cube': { title: 'Powered Cube', eyebrow: 'POWERED CUBE DAILY', description: '' },
        latest: { title: 'Latest Set', eyebrow: 'LATEST SET DAILY', description: '' },
      },
      loadDailyStatus: async () => dailyStatus('2026-09-26', false),
    },
    '@/src/api/guest': { ensureGuestSession: async () => ({ playerToken: 'guest-token' }) },
    '@/src/api/patreon': { loadNativePatreonStatus: async () => ({ ads_allowed: false }) },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://partner.example/magic' },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('src/screens/index.tsx', mocks);
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await Promise.resolve(); await Promise.resolve(); });
  const promo = root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Shop Magic on TCGplayer, affiliate link')[0];
  await act(async () => { promo.props.onPress(); await Promise.resolve(); await Promise.resolve(); });
  assert.match(renderedText(root.toJSON()), /Could not open TCGplayer\. Try the affiliate link again\./);
  assert.equal(root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityLabel === 'Shop Magic on TCGplayer, affiliate link').length, 1);
  await act(async () => root.unmount());
});


test('first-class tablet content stays bounded on Practice, Draft Run/results, and article screens', () => {
  const article = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'ArticleScreen.tsx'), 'utf8');
  const practice = fs.readFileSync(path.join(process.cwd(), 'src', 'screens', 'practice.tsx'), 'utf8');
  const draft = fs.readFileSync(path.join(process.cwd(), 'app', 'draft-run.tsx'), 'utf8');
  assert.match(article, /maxWidth: 840/);
  assert.match(article, /alignSelf: 'center'/);
  assert.match(practice, /maxWidth: 860/);
  assert.match(practice, /alignSelf: 'center'/);
  assert.ok((draft.match(/maxWidth: 980/g) || []).length >= 2, 'Draft Run play and result surfaces should both be bounded');
  assert.ok((draft.match(/alignSelf: 'center'/g) || []).length >= 2, 'Draft Run play and result surfaces should both be centered');
});


test('Daily home retains a hidden AdMob view during revalidation and gives a direct sponsor the slot', async () => {
  const focus = focusControl();
  const guest = { playerToken: 'guest-token' };
  let inventory = Promise.resolve({});
  const mocks = {
    'expo-image': { Image: host('Image') },
    'expo-router': { router: { push() {} }, useFocusEffect: focus.useFocusEffect },
    'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Dimensions: { get: () => ({ width: 390, height: 844 }) }, Platform: { OS: 'ios' }, useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
      Pressable: host('Pressable'), ScrollView, StyleSheet: { create: value => value }, Text: host('Text'), View: host('View') },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/draftRun': { loadDailyStatus: async () => dailyStatus('2000-01-01', false) },
    '@/src/api/guest': { ensureGuestSession: async () => guest },
    '@/src/api/patreon': { loadNativePatreonStatus: async () => ({ ads_allowed: false }) },
    '@/src/api/sponsorships': { loadSponsors: () => inventory, presentingHome: () => undefined },
    '@/src/components/AdMobDailyBanner': { AdMobDailyBanner: host('AdMobDailyBanner') },
    '@/src/components/DirectSponsor': { DirectSponsor: host('DirectSponsor') },
    '@/src/config': { config: { adMob: { iosEnabled: true }, screenshots: { fixtures: false } } },
    '@/src/ads/isTestFlight': { isTestFlightEnvironment: async () => false },
    '@/src/components/ResultsPreferences': { ResultsPreferences: () => null },
    '@/src/hooks/useAppResume': { useAppResume() {} },
    '@/src/tcgplayer': { tcgplayerMagicUrl: () => 'https://partner.example/magic' },
    '@/src/theme': theme,
  };
  const Screen = compileScreen('src/screens/index.tsx', mocks);
  let root;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  try {
    await act(async () => { root = TestRenderer.create(React.createElement(Screen)); await settle(); });
    const banner = root.root.findByType('AdMobDailyBanner');
    assert.equal(banner.props.visible, true);
    const next = deferred();
    inventory = next.promise;
    await act(async () => { focus.trigger(); await settle(); });
    assert.equal(root.root.findByType('AdMobDailyBanner'), banner);
    assert.equal(banner.props.visible, false, 'no AdMob display before fresh inventory');
    await act(async () => { next.resolve({}); await settle(); });
    assert.equal(root.root.findByType('AdMobDailyBanner'), banner);
    assert.equal(banner.props.visible, true);

    const sponsor = deferred();
    inventory = sponsor.promise;
    await act(async () => { focus.trigger(); await settle(); });
    assert.equal(banner.props.visible, false);
    await act(async () => { sponsor.resolve({ home_banner: { view_id: 'test-home-view' } }); await settle(); });
    assert.equal(root.root.findAllByType('AdMobDailyBanner').length, 0);
    assert.equal(root.root.findAllByType('DirectSponsor').length, 1);

    const unavailable = deferred();
    inventory = unavailable.promise;
    await act(async () => { focus.trigger(); await settle(); });
    await act(async () => { unavailable.reject(Error('unavailable')); await settle(); });
    assert.equal(root.root.findAllByType('AdMobDailyBanner').length, 0, 'unknown inventory fails closed');
    assert.equal(root.root.findAllByType('DirectSponsor').length, 0);
    inventory = Promise.resolve({});
    await act(async () => { focus.trigger(); await settle(); });
    assert.equal(root.root.findAllByType('AdMobDailyBanner').length, 1);
  } finally {
    if (root) await act(async () => root.unmount());
  }
});
