import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const script='.github/scripts/play-exact-internal-release.mjs';
const aabBytes=Buffer.from('reviewed signed aab');
const digest=createHash('sha256').update(aabBytes).digest('hex');

function run(scenario,mode='--reuse-existing'){
  const dir=mkdtempSync(join(tmpdir(),'play-reuse-'));
  const aab=join(dir,'app-release.aab'),log=join(dir,'calls.log');
  writeFileSync(aab,aabBytes);
  const result=spawnSync(process.execPath,['--import','./tests/support/play-fetch-mock.mjs',script,aab,'101383',mode],{
    env:{...process.env,PLAY_ACCESS_TOKEN:'fixture-only',PLAY_MOCK:JSON.stringify(scenario),PLAY_MOCK_LOG:log},encoding:'utf8',
  });
  const calls=existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];
  return {...result,calls,has:(method,part)=>calls.some(c=>c.method===method&&c.url.includes(part))};
}

test('Production reuses a bundle Play already holds without touching any track',()=>{
  const r=run({bundles:[{versionCode:101383,sha256:digest}]});
  assert.equal(r.status,0,r.stderr);
  const out=JSON.parse(r.stdout);
  assert.equal(out.versionCode,'101383');
  assert.equal(out.reusedExistingBundle,true);
  assert.equal(out.committed,false);
  assert.ok(!r.has('POST','/upload/'),'no second upload');
  assert.ok(!r.has('PUT','/tracks/'),'no track change');
  assert.ok(!r.has('POST',':commit'),'no commit');
  assert.ok(r.has('DELETE','/edits/edit-1'),'the unused edit is discarded');
});

test('Production refuses a held bundle whose digest differs from the reviewed AAB',()=>{
  const r=run({bundles:[{versionCode:101383,sha256:'0'.repeat(64)}]});
  assert.notEqual(r.status,0);
  assert.match(r.stderr,/digest does not match the reviewed signed AAB/);
  assert.ok(!r.has('POST',':commit'));
  assert.ok(!r.has('PUT','/tracks/'));
});

test('Production still uploads a new bundle as a draft when Play does not hold it',()=>{
  const r=run({bundles:[],uploaded:{versionCode:101383,sha256:digest}});
  assert.equal(r.status,0,r.stderr);
  const out=JSON.parse(r.stdout);
  assert.equal(out.releaseStatus,'draft');
  assert.equal(out.committed,true);
  assert.ok(r.has('POST','/upload/'));
  assert.ok(r.has('PUT','/tracks/internal'));
  assert.ok(r.has('POST',':commit'));
});

test('the Production workflow asks the upload step to reuse a held bundle',()=>{
  const workflow=readFileSync('.github/workflows/android-exact-aab-production.yml','utf8');
  assert.match(workflow,/play-exact-internal-release\.mjs[^\n]*\n?[^\n]*--reuse-existing/);
});
