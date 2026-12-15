const { compileModule } = require('./support/compile-module.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');

const run = { id: 'abc-42', answers: [{ puzzle: { puzzle_id: 'one' } }] };
function load(store) {
  return compileModule('src/revealResume.ts', {
    '@/src/config': { config: { screenshots: { fixtures: false } } },
    'expo-secure-store': store,
  });
}

test('recovery requires the authorized run, exact answer count and matching puzzle', async () => {
  let raw = JSON.stringify({ count: 1, round: 0, puzzleId: 'one' });
  const { restoreRevealResume } = load({ getItemAsync: async () => raw });
  assert.equal(await restoreRevealResume(run), 0);
  assert.equal(await restoreRevealResume({ ...run, id: '../other' }), undefined);
  assert.equal(await restoreRevealResume({ ...run, answers: [...run.answers, ...run.answers] }), undefined);
  raw = JSON.stringify({ count: 1, round: 0, puzzleId: 'two' });
  assert.equal(await restoreRevealResume(run), undefined);
  raw = '{';
  assert.equal(await restoreRevealResume(run), undefined);
});

test('a delayed write cannot restore feedback after advancing or completing a run', async () => {
  const writes = [];
  const gate = Promise.withResolvers();
  const done = Promise.withResolvers();
  const { saveRevealResume, restoreRevealResume } = load({
    async setItemAsync(key, raw) { await gate.promise; writes.push(JSON.parse(raw)); },
    async deleteItemAsync() { done.resolve(); },
  });
  saveRevealResume(run, 0);
  saveRevealResume(run, null, true);
  assert.equal(await restoreRevealResume(run), null);
  saveRevealResume({ ...run, complete: true }, null);
  gate.resolve();
  await done.promise;
  assert.deepEqual(writes, [{ count: 1, round: 0, puzzleId: 'one' }, { count: 1, round: null, puzzleId: null }]);
  assert.equal(await restoreRevealResume(run), undefined);
});
