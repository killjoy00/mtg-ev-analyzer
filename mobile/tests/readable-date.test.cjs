const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const filename = path.join(process.cwd(), 'src/readableDate.ts');
const compiled = new Module(filename, module);
compiled.filename = filename;
compiled._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, fileName: filename,
}).outputText, filename);
const { readableDate, readableDay } = compiled.exports;
const expected = (value) => new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

test('ISO instants from the profile API become a readable short date', () => {
  for (const value of ['2026-12-19T07:59:59.999Z', '2026-09-27T00:13:12.987Z', '2026-09-26T15:00:00Z', '2026-09-26T17:43:12.987-06:30']) {
    assert.equal(readableDate(value), expected(value), value);
    assert.doesNotMatch(readableDate(value), /T\d|Z$|Invalid/, value);
  }
});
test('missing, raw PostgreSQL and unparseable values return null instead of storage text', () => {
  for (const value of [null, undefined, '', '2026-12-19 07:59:59.9999+00', '2026-09-27 00:13:12.987654+00',
    '2026-12-19', 'not a date', '2026-13-45T99:99:99Z']) {
    assert.equal(readableDate(value), null, String(value));
  }
});
test('year: false gives the compact month and day form and still rejects raw text', () => {
  const value = '2026-12-19T07:59:59.999Z';
  assert.equal(readableDate(value, { year: false }), new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  assert.doesNotMatch(readableDate(value, { year: false }), /2026/);
  assert.equal(readableDate('2026-12-19 07:59:59.9999+00', { year: false }), null);
});

test('Daily calendar dates keep their Pacific day and reject anything else', () => {
  const day = (value, year) => new Date(`${value}T12:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  assert.equal(readableDay('2026-09-14'), day('2026-09-14', true));
  assert.equal(readableDay('2026-09-14', { year: false }), day('2026-09-14', false));
  for (const value of [null, undefined, '', '2026-02-30', '2026-09-14T00:00:00Z', 'not a date']) assert.equal(readableDay(value), '', String(value));
});
