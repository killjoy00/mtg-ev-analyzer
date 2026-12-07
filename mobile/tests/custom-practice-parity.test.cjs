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
