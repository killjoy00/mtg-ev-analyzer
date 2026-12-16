import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createLinter} from '../scripts/lint-tracked-js.mjs';

test('new modules use runtime-specific globals and fail on correctness defects',async()=>{
  const lint=createLinter();
  for(const [filePath,valid,invalid] of [
    ['scripts/new.mjs','process.cwd()','document'],
    ['worker/new.mjs','new Response()','document'],
    ['edge/new.mjs','self.addEventListener("fetch",()=>{})','document'],
    ['new.mjs','document.title','process'],
    ['tests/new.cjs','module.exports = require("node:path")','window'],
  ]) {
    const [ok]=await lint.lintText(valid,{filePath});
    assert.deepEqual(ok.messages,[],filePath);
    const [bad]=await lint.lintText(invalid+'.missing()',{filePath});
    assert.equal(bad.messages[0].ruleId,'no-undef',filePath);
  }
  const [result]=await lint.lintText(`
    import {unused} from './new.mjs';
    export function broken() {
      return new Promise(async resolve=>{ resolve(1); });
      console.log(2);
    }`,{filePath:'scripts/new.mjs'});
  assert.deepEqual(result.messages.map(m=>m.ruleId).sort(),['no-async-promise-executor','no-unreachable','no-unused-vars']);
  const [omission]=await lint.lintText(
    'export function publicRecord(row){const {privateId,...safe}=row;return safe;}',
    {filePath:'worker/record.mjs'});
  assert.deepEqual(omission.messages,[]);
  const [old]=await lint.lintText('const {start_status}=row;export const row={};',
    {filePath:'worker/admin-account-deletion.mjs'});
  assert.deepEqual(old.messages.map(m=>m.ruleId),['no-unused-vars']);
});

test('offline fast gate runs lint with exact package pins',()=>{
  const pkg=JSON.parse(readFileSync('package.json'));
  assert.match(pkg.scripts['test:fast'],/npm run lint/);
  for(const name of ['eslint','globals'])assert.match(pkg.devDependencies[name],/^\d+\.\d+\.\d+$/);
});
