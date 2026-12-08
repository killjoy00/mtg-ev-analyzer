const { compileModule } = require('./support/compile-module.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const TestRenderer = require('react-test-renderer');

const { act } = TestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Mounts the production Custom Practice screen with test transport and checks
// the same states as the web picker: live count, not-enough, presets and start.

const host = (name) => function Host(props) { return React.createElement(name, props, props.children); };
const rendered = (node) => node == null ? '' : typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(rendered).join(' ') : rendered(node.children || []);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function settle(ms = 0) { await act(async () => { await wait(ms); for (let i = 0; i < 20; i += 1) await Promise.resolve(); }); }

async function fixture({ capabilities = ['custom_corpus'], saved = null, filtersReady = true } = {}) {
  let readiness = filtersReady;
  const calls = { push: [], counts: [], searches: [], saved: [] };
  const session = { playerToken: `p1_${'1'.repeat(8)}-1111-4111-8111-${'1'.repeat(12)}.${'A'.repeat(43)}`, accountToken: 'B'.repeat(43) };
  const mocks = {
    'expo-router': { router: { push: (value) => calls.push.push(value), back() {} }, useFocusEffect(callback) { React.useEffect(callback, [callback]); } },
    // A Modal renders its contents only while visible, like the real one.
    'react-native': { ActivityIndicator: host('ActivityIndicator'), KeyboardAvoidingView: host('KeyboardAvoidingView'), Platform: { OS: 'ios' },
      Modal: (props) => props.visible ? React.createElement('Modal', props, props.children) : null, Pressable: host('Pressable'), ScrollView: host('ScrollView'),
      StyleSheet: { create: (value) => value, absoluteFill: {} }, Text: host('Text'), TextInput: host('TextInput'), View: host('View') },
    'react-native-safe-area-context': { SafeAreaView: host('SafeAreaView') },
    '@/src/api/guest': { ensureGuestSession: async () => session },
    '@/src/api/draftRun': {
      loadPracticeCapabilities: async () => ({ capabilities }),
      loadPracticeSets: async () => ({ filters_ready: readiness, sets: [{ set_id: 'ktk', set_name: 'Khans of Tarkir', release_date: '2014-09-26' }, { set_id: 'msh', set_name: 'Marvel Super Heroes', release_date: '2026-06-26' }, { set_id: 'hob', set_name: 'The Hobbit', release_date: '2026-11-14' }] }),
      countPracticeFilters: async (_session, request) => {
        calls.counts.push(request);
        return request.filters.packRarity ? { matchingPicks: 5, playable: false } : { matchingPicks: 1284, playable: true };
      },
      searchPracticeFilterValues: async (_session, request) => { calls.searches.push(request); return { values: [{ value: 'Gandalf, Wandering Wizard' }] }; },
    },
    '@/src/storage/customPractice': { readCustomPractice: async () => saved, saveCustomPractice: async (value) => { calls.saved.push(value); } },
    '@/src/theme': { colors: new Proxy({}, { get: () => '#000' }), spacing: new Proxy({}, { get: () => 8 }) },
  };
  const Screen = compileModule('src/screens/custom-practice.tsx', mocks).default;
  let root;
  await act(async () => { root = TestRenderer.create(React.createElement(Screen)); });
  await settle();
  const pressables = () => root.root.findAll((node) => node.type === 'Pressable');
  const find = (label) => pressables().find((node) => node.props.accessibilityLabel === label || rendered(node).replace('✓', '').trim() === label);
  const press = async (label) => { const node = find(label); assert.ok(node, `missing ${label}`); await act(async () => { node.props.onPress(); }); await settle(); };
  const start = () => find('Start practice');
  return { root, calls, find, press, start, setReady: value => { readiness = value; }, text: () => rendered(root.toJSON()), close: () => act(async () => root.unmount()) };
}

test('Custom Practice starts with the latest set chosen and keeps other sets in a sheet', async () => {
  const screen = await fixture();
  try {
    assert.match(screen.text(), /Custom Practice/);
    assert.match(screen.text(), /The Hobbit Latest set/);
    assert.equal(screen.find('Marvel Super Heroes'), undefined, 'other sets stay in the sheet');
    assert.equal(screen.find('Latest set only'), undefined);
    assert.match(screen.text(), /No filters chosen\. You’ll get any picks from these sets\./);
    assert.equal(screen.start().props.disabled, false);
    assert.equal(screen.calls.counts.length, 0, 'no count request without filters');
    await screen.press('Choose other sets');
    assert.equal(screen.find('The Hobbit, latest set').props.accessibilityState.checked, true);
    assert.equal(screen.find('Marvel Super Heroes').props.accessibilityState.checked, false);
    assert.match(screen.text(), /1 set chosen/);
    await screen.press('Done');
    assert.equal(screen.find('Marvel Super Heroes'), undefined);
    // The latest set alone is saved as no sets, so the next release becomes the default.
    await screen.press('Start practice');
    assert.deepEqual(screen.calls.saved, [{ setIds: [], filters: {} }]);
    assert.equal(screen.calls.push[0].params.setIds, 'hob');
  } finally { await screen.close(); }
});

test('a preset shows the live count and starts with its filters', async () => {
  const screen = await fixture();
  try {
    await screen.press('Choose other sets');
    await screen.press('Marvel Super Heroes');
    await screen.press('Done');
    assert.match(screen.text(), /The Hobbit, Marvel Super Heroes Change sets Latest set only/);
    await screen.press('Expert Mode');
    assert.equal(screen.find('Expert Mode').props.accessibilityState.selected, true);
    assert.match(screen.text(), /Checking matching picks…/);
    assert.equal(screen.start().props.disabled, true);
    await settle(400);
    assert.match(screen.text(), /1,284 picks match these filters\./);
    assert.deepEqual(screen.calls.counts.at(-1), { setIds: ['hob', 'msh'], filters: { difficulty: ['hard'] } });
    await screen.press('Start practice');
    assert.deepEqual(screen.calls.push, [{ pathname: '/draft-run',
      params: { mode: 'practice', environment: 'mixed', setIds: 'hob,msh', filters: JSON.stringify({ difficulty: ['hard'] }) } }]);
    assert.deepEqual(screen.calls.saved, [{ setIds: ['hob', 'msh'], filters: { difficulty: ['hard'] } }]);
  } finally { await screen.close(); }
});

test('too few matching picks is explained plainly and Start waits for a change', async () => {
  const screen = await fixture();
  try {
    await screen.press('Pack Composition');
    await screen.press('Rarity: Any');
    await screen.press('Commons only');
    await settle(400);
    assert.match(screen.text(), /Not enough picks match these filters\. Try removing a filter or choosing more sets\./);
    assert.equal(screen.start().props.disabled, true);
    await screen.press('Clear filters');
    assert.match(screen.text(), /No filters chosen/);
    assert.equal(screen.start().props.disabled, false);
  } finally { await screen.close(); }
});

test('card search adds a removable choice from the chosen sets', async () => {
  const screen = await fixture();
  try {
    await screen.press('Pack Composition');
    const input = screen.root.root.findAll((node) => node.type === 'TextInput' && node.props.placeholder === 'Search card names')[0];
    await act(async () => { input.props.onChangeText('gand'); });
    await settle(300);
    assert.deepEqual(screen.calls.searches.at(-1), { kind: 'card', setIds: ['hob'], q: 'gand' });
    await screen.press('Add Gandalf, Wandering Wizard');
    assert.ok(screen.find('Remove Gandalf, Wandering Wizard'));
    await settle(400);
    assert.deepEqual(screen.calls.counts.at(-1).filters, { packCardNames: ['Gandalf, Wandering Wizard'] });
  } finally { await screen.close(); }
});

test('saved choices reopen, and players without Elite see the membership path', async () => {
  const saved = await fixture({ saved: { setIds: ['msh', 'gone'], filters: { difficulty: ['hard'], retired: ['x'] } } });
  try {
    // A saved choice reopens summarized, with a way back to the latest set.
    assert.match(saved.text(), /Marvel Super Heroes Change sets Latest set only/);
    await saved.press('Change sets');
    assert.equal(saved.find('Marvel Super Heroes').props.accessibilityState.checked, true);
    assert.equal(saved.find('The Hobbit, latest set').props.accessibilityState.checked, false);
    await saved.press('Done');
    assert.equal(saved.find('Expert Mode').props.accessibilityState.selected, true);
    await saved.press('Latest set only');
    assert.match(saved.text(), /The Hobbit Latest set Choose other sets/);
  } finally { await saved.close(); }
  const locked = await fixture({ capabilities: [] });
  try {
    assert.match(locked.text(), /Pack One Elite required/);
    await locked.press('Membership');
    assert.deepEqual(locked.calls.push, ['/membership']);
  } finally { await locked.close(); }
});

test('many sets: newest first, search narrows the list, All sets and Clear change every box', async () => {
  const screen = await fixture();
  try {
    await screen.press('Choose other sets');
    const order = screen.root.root.findAll((node) => node.type === 'Pressable' && node.props.accessibilityRole === 'checkbox')
      .slice(0, 3).map((node) => node.props.accessibilityLabel);
    assert.deepEqual(order, ['The Hobbit, latest set', 'Marvel Super Heroes', 'Khans of Tarkir']);
    const search = () => screen.root.root.findAll((node) => node.type === 'TextInput' && node.props.accessibilityLabel === 'Search sets')[0];
    await act(async () => { search().props.onChangeText('khan'); });
    assert.ok(screen.find('Khans of Tarkir'));
    assert.equal(screen.find('The Hobbit, latest set'), undefined);
    await act(async () => { search().props.onChangeText('zzz'); });
    assert.match(screen.text(), /No sets match\. Try another name\./);
    await act(async () => { search().props.onChangeText(''); });
    await screen.press('All sets');
    assert.match(screen.text(), /3 sets chosen/);
    await screen.press('Clear');
    assert.match(screen.text(), /0 sets chosen/);
    // Reopening starts from the full list.
    await act(async () => { search().props.onChangeText('khan'); });
    await screen.press('Done');
    assert.match(screen.text(), /None chosen Choose at least one set\./);
    assert.equal(screen.start().props.disabled, true);
    await screen.press('Change sets');
    assert.equal(search().props.value, '');
    assert.ok(screen.find('The Hobbit, latest set'));
  } finally { await screen.close(); }
});

test('rating rebuild exposes sets only and restores advanced choices after readiness returns', async () => {
 const screen = await fixture({filtersReady:false,saved:{setIds:['msh'],filters:{difficulty:['hard']}}});
 try{
  assert.match(screen.text(), /Filters are updating. You can still practice your chosen sets/);
  assert.equal(screen.find('Expert Mode'),undefined);
  assert.equal(screen.find('Pack Composition'),undefined);
  assert.equal(screen.start().props.disabled,false);
  await screen.press('Change sets');
  await screen.press('The Hobbit, latest set');
  await screen.press('Done');
  await screen.press('Start practice');
  assert.equal(screen.calls.push.at(-1).params.filters,undefined);
  assert.match(screen.calls.push.at(-1).params.setIds,/msh/);
  assert.match(screen.calls.push.at(-1).params.setIds,/hob/);
  assert.equal(screen.calls.counts.length,0);
  screen.setReady(true);await screen.press('Check again');
  assert.ok(screen.find('Expert Mode'));assert.ok(screen.find('Pack Composition'));
  await screen.press('Expert Mode');await settle(400);
  assert.deepEqual(screen.calls.counts.at(-1).filters,{difficulty:['hard']});
 }finally{await screen.close();}
});
