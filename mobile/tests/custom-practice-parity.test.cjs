const { compileModule } = require('./support/compile-module.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');

// The native picker reuses the web catalog and must keep the web and server
// wording and pruning, so a saved or linked choice means the same everywhere.
const native = compileModule('src/customPractice.ts', {});

test('native wording matches the server and web for too few picks', async () => {
  const { NOT_ENOUGH_PICKS_MESSAGE } = await import('../../worker/filtered-practice-sampler.mjs');
  assert.equal(native.NOT_ENOUGH_PICKS, NOT_ENOUGH_PICKS_MESSAGE);
});

test('native filter pruning matches the web picker', () => {
  const raw = { packRarity: ['no-rares', 'one-rare'], difficulty: ['hard', 'retired'], gone: ['x'], trophyCardNames: ['Lightning Bolt', 'Lightning Bolt'], split: 'two-way' };
  assert.deepEqual(native.knownFilters(raw), { packRarity: ['no-rares'], difficulty: ['hard'], trophyCardNames: ['Lightning Bolt'] });
  assert.deepEqual(native.knownFilters(null), {});
});

test('filters survive the route parameter and junk is dropped', () => {
  const filters = { difficulty: ['hard'], pickPosition: ['p1p1', 'late'] };
  assert.deepEqual(native.decodeFilters(native.encodeFilters(filters)), filters);
  assert.equal(native.encodeFilters({}), '');
  assert.deepEqual(native.decodeFilters('{'), {});
  assert.deepEqual(native.decodeFilters(JSON.stringify({ difficulty: ['medium-split'] })), {});
});

test('rarity stays single-choice and presets are recognized in any order', () => {
  let filters = native.toggleValue({}, 'packRarity', 'no-rares');
  filters = native.toggleValue(filters, 'packRarity', 'one-rare');
  assert.deepEqual(filters, { packRarity: ['one-rare'] });
  assert.equal(native.activePreset({ split: ['two-way', 'three-way'] }), 'tough-calls');
  assert.equal(native.activePreset({}), null);
  assert.equal(native.matchCountText(1), '1 pick matches');
  assert.equal(native.matchCountText(1284), '1,284 picks match');
});

test('set order and the Sets summary and note match the web', async () => {
  const web = await import('../../custom-practice.mjs');
  const sets = [{ set_id: 'ktk', set_name: 'Khans of Tarkir', release_date: '2014-09-26' }, { set_id: 'hob', set_name: 'The Hobbit', release_date: '2026-11-14' }, { set_id: 'aaa', set_name: 'Alpha', release_date: null }];
  assert.deepEqual(native.orderSets(sets).map((set) => set.set_id), ['hob', 'ktk', 'aaa']);
  assert.equal(native.setSummary([], 30), 'None chosen');
  assert.equal(native.setSummary(['The Hobbit', 'Khans of Tarkir'], 30), 'The Hobbit, Khans of Tarkir');
  assert.equal(native.setSummary(['A', 'B', 'C', 'D'], 30), 'A +3 more');
  assert.equal(native.setSummary(Array.from({ length: 30 }, (_, i) => 'S' + i), 30), 'All sets (30)');
  assert.equal(native.setNote([], 30, false), web.setNote([], 30, false));
  assert.equal(native.setNote(['Reality Fracture'], 30, true), web.setNote(['Reality Fracture'], 30, true));
  assert.equal(native.setNote(['The Hobbit'], 30, false), web.setNote(['The Hobbit'], 30, false));
  assert.equal(native.setNote(['A', 'B'], 30, false), web.setNote(['A', 'B'], 30, false));
  assert.equal(native.setNote(['A', 'B', 'C'], 30, false), web.setNote(['A', 'B', 'C'], 30, false));
  assert.equal(native.setNote(['A', 'B', 'C', 'D'], 30, false), web.setNote(['A', 'B', 'C', 'D'], 30, false));
  assert.equal(native.setNote(['A', 'B', 'C', 'D', 'E'], 30, false), web.setNote(['A', 'B', 'C', 'D', 'E'], 30, false));
  assert.equal(native.setNote(['A', 'B', 'C'], 3, false), web.setNote(['A', 'B', 'C'], 3, false));
});

test('a missing filter route reads as the same update message as web and server', async () => {
  const web = await import('../../custom-practice.mjs');
  assert.equal(native.FILTERS_UPDATING, web.FILTERS_UPDATING);
  const notFound = Object.assign(new Error('Not found.'), { status: 404 });
  assert.equal(native.filterErrorMessage(notFound, 'fallback'), native.FILTERS_UPDATING);
  assert.equal(native.filterErrorMessage(Object.assign(new Error('Choose at least one set.'), { status: 400 }), 'fallback'), 'Choose at least one set.');
  assert.equal(native.filterErrorMessage(null, 'fallback'), 'fallback');
});
