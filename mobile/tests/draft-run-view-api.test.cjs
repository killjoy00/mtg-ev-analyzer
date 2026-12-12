const test = require('node:test');
const assert = require('node:assert/strict');
const { compileModule } = require('./support/compile-module.cjs');

test('native Draft Run view ID survives refocus without compromising timing', async () => {
  const requests = [];
  const api = compileModule('src/api/draftRun.ts', {
    'expo-application': { nativeApplicationVersion: '1.3', nativeBuildVersion: '6' },
    'react-native': { Platform: { OS: 'ios' } },
    '@/src/api/client': {
      requestJson: async (url, options) => {
        requests.push({ url, ...options.body });
        return { ok: true };
      },
    },
  });
  const session = { playerToken: 'synthetic-player-token' };
  const run = {
    id: '11111111-1111-4111-8111-111111111111',
    revision: 0,
    answers: [],
    current: { puzzle_id: 'first-pick' },
  };
  await api.recordDraftRunView(run, session);
  await api.recordDraftRunView(run, session);
  await api.recordDraftRunView({ ...run, revision: 1, current: { puzzle_id: 'next-pick' } }, session);
  await api.submitDraftRunPick(run, 'card-a', session, 2700);
  await api.submitDraftRunPick({ ...run, revision: 1, current: { puzzle_id: 'next-pick' } }, 'card-b', session, 1300);
  await api.submitDraftRunPick({ ...run, revision: 2, current: { puzzle_id: 'missing-timing' } }, 'card-c', session);

  assert.equal(requests.length, 6);
  assert.equal(requests[0].viewId, requests[1].viewId,
    'resuming the same decision must update last_seen_at without breaking timing_reliable');
  assert.notEqual(requests[1].viewId, requests[2].viewId,
    'a new decision requires a distinct observation identity');
  assert.match(requests[0].viewId, /^[a-f0-9-]{36}$/i);
  assert.equal(requests[0].revision, 0);
  assert.equal(requests[2].revision, 1);
  assert.equal(requests[0].url, '/draft/v1/runs/11111111-1111-4111-8111-111111111111/view');
  assert.equal(requests[3].viewId, requests[0].viewId, 'pick must use the observed UUID');
  assert.equal(requests[3].activeMs, 2700, 'pick must send measured native foreground time');
  assert.equal(requests[3].cardId, 'card-a');
  assert.equal(requests[4].viewId, requests[2].viewId);
  assert.equal(requests[4].activeMs, 1300);
  assert.equal(requests[5].activeMs, undefined, 'unmeasured picks never invent timing');
  assert.equal(requests[5].viewId, undefined, 'unmeasured picks never imply a reliable view');
});

test('native result-share arrivals and starts retain attribution without changing the selected day', async () => {
  const requests = [];
  const api = compileModule('src/api/draftRun.ts', {
    'expo-application': { nativeApplicationVersion: '1.3', nativeBuildVersion: '6' },
    'react-native': { Platform: { OS: 'ios' } },
    '@/src/api/client': {
      requestJson: async (url, options) => { requests.push({ url, ...options }); return { ok: true }; },
    },
  });
  const session = { playerToken: 'synthetic-player-token' };
  await api.recordDailyShareArrival(session, 'latest', true);
  await api.startDailyDraftRun(session, 'latest', 'result_share');
  await api.startDailyDraftRun(session, 'latest');
  assert.equal(requests[0].url, '/growth/v1/events');
  assert.deepEqual(requests[0].body.events, [{ name: 'daily_share_arrival', props: {
    source: 'result_share', daily: true, kind: 'dated', set: 'latest', context: 'ios',
  } }]);
  assert.deepEqual(requests[1].body, { daily: true, environment: 'latest', source: 'result_share' });
  assert.deepEqual(requests[2].body, { daily: true, environment: 'latest' });
  assert.equal(requests[0].mobileSessionToken, session.playerToken);
  assert.equal(requests[1].clientPlatform, 'ios');
  assert.equal(requests[2].clientPlatform, 'ios');
  assert.equal(requests[0].clientPlatform, 'ios', 'selected share-arrival telemetry carries bounded native OS');
  assert.equal(requests[0].mobileAccountToken, undefined, 'guest arrivals remain anonymous');
  assert.equal(requests[0].credentials, 'omit');
  const signedIn = { ...session, accountToken: 'synthetic-account-token' };
  await api.recordDailyShareArrival(signedIn, 'latest', false);
  assert.equal(requests[3].url, '/growth/v1/events');
  assert.equal(requests[3].mobileSessionToken, session.playerToken);
  assert.equal(requests[3].clientPlatform, 'ios');
  assert.equal(requests[3].mobileAccountToken, signedIn.accountToken);
  assert.equal(requests[3].credentials, 'omit');
  assert.deepEqual(requests[3].body.events, [{ name: 'daily_share_arrival', props: {
    source: 'result_share', daily: true, kind: 'undated', set: 'latest', context: 'ios',
  } }]);
  assert.ok(!JSON.stringify(requests[3].body).includes(signedIn.accountToken));
});

test('Android start and final-pick requests pass the same bounded platform', async () => {
  const requests = [];
  const api = compileModule('src/api/draftRun.ts', {
    'expo-application': {},
    'react-native': { Platform: { OS: 'android' } },
    '@/src/api/client': { requestJson: async (url, options) => { requests.push(options); return { ok: true }; } },
  });
  const session = { playerToken: 'synthetic-player-token' };
  await api.startDailyDraftRun(session);
  await api.submitDraftRunPick({ id: 'synthetic-run', revision: 7, answers: Array(7).fill({}), current: { puzzle_id: 'last-pick' } }, 'card-a', session);
  assert.deepEqual(requests.map(r => r.clientPlatform), ['android', 'android']);
});

test('missing or unsupported React Native Platform never crashes module loading or asserts an OS', async () => {
  for (const rn of [{}, { Platform: { OS: 'web' } }]) {
    const requests = [];
    const api = compileModule('src/api/draftRun.ts', {
      'expo-application': {},
      'react-native': rn,
      '@/src/api/client': { requestJson: async (url, options) => { requests.push(options); return { ok: true }; } },
    });
    const session = { playerToken: 'synthetic-player-token' };
    await api.startDailyDraftRun(session, 'mixed');
    await api.recordDailyShareArrival(session, 'mixed', true);
    assert.deepEqual(requests.map(r => r.clientPlatform), [undefined, undefined]);
  }
});

test('Daily sharing sends only coarse action metadata and separates attempts from completed actions',async()=>{
  const requests=[];
  const api=compileModule('src/api/draftRun.ts',{
    'expo-application':{},'react-native':{Platform:{OS:'ios'}},
    '@/src/api/client':{requestJson:async (url,options)=>requests.push({url,...options})},
  });
  const actions=[
    ['run','share_sheet','attempt','share_click'],
    ['run','share_sheet','ios_confirmed','share_completed'],
    ['day','share_sheet','dismissed','share_outcome'],
    ['day','share_sheet','chooser_opened','share_outcome'],
    ['day','copy_button','failed','share_outcome'],
    ['day','copy_button','copied','share_completed'],
  ];
  for(const [scope,method,outcome,name] of actions){
    await api.recordDailyShareAction({playerToken:'fixture'},'latest',scope,method,outcome);
    const r=requests.at(-1);
    assert.equal(r.url,'/growth/v1/events');
    assert.equal(r.clientPlatform,'ios');
    const props={surface:'app_daily_result',context:scope==='day'?'daily_set':'daily_result',set:'latest',method,outcome,
      destination_set:scope==='day'?'mixed':'latest',share_scope:scope==='day'?'all_three':'single'};
    assert.deepEqual(r.body.events,[{name,props}]);
  }
});
