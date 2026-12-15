const test = require('node:test');
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');

test('the installed Expo router resolves a callable decoder for query-string 7', () => {
  const router = createRequire(require.resolve('expo-router'));
  const query = router('query-string');
  const decode = createRequire(router.resolve('query-string'))('decode-uri-component');
  assert.equal(typeof decode, 'function');
  const sample = {challenge: 'Café + x&y', next: '/daily?round=3', token: 'a/b+c='};
  assert.deepEqual({...query.parse(query.stringify(sample))}, sample);
  assert.deepEqual(query.parse('pick=one&pick=two').pick, ['one', 'two']);
  assert.equal(query.parse('v=a+b%2Bc').v, 'a b+c');
  assert.equal(query.parse('v=%E2%9C%93%ZZ').v, '✓%ZZ');
});

test('the installed Expo fingerprint tool resolves its reviewed file matcher', () => {
  const fingerprint = createRequire(require.resolve('@expo/fingerprint'));
  const {minimatch} = fingerprint('minimatch');
  assert.equal(minimatch('app/home.tsx', 'app/**/*.tsx'), true);
  assert.equal(minimatch('app/home.js', 'app/**/*.tsx'), false);
  assert.equal(fingerprint('minimatch/package.json').version, '11.0.13');
});
