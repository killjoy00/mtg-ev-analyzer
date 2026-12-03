// Issue #1863 step 6: the v7 rebuild and release workflows cannot run without
// the owner's request file, never run on push, read the request before any
// data, keep private files out of uploads, and stay modelled on v6.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {validateRequest,REQUEST_FILES} from '../scripts/v7-release-request.mjs';
import {validateCandidate,cutoverMapping,ACTIVATE_SQL,ROLLBACK_SQL} from '../scripts/v7-corpus-release.mjs';
import {v7SnapshotId} from '../scripts/v7-corpus.mjs';

const rebuild=fs.readFileSync('.github/workflows/rebuild-v7-draft-run-corpus.yml','utf8');
const release=fs.readFileSync('.github/workflows/release-v7-corpus.yml','utf8');
const sha='a'.repeat(40),other='b'.repeat(40);

test('neither workflow can start from a push, schedule, PR or another workflow',()=>{
  for(const flow of [rebuild,release]) {
    const triggers=flow.split('\non:\n')[1].split('\n\n')[0];
    assert.match(triggers,/^\s+workflow_dispatch:/);
    assert.doesNotMatch(triggers,/\b(push|pull_request|pull_request_target|schedule|workflow_run|repository_dispatch|release):/);
    assert.match(flow,/github\.ref == 'refs\/heads\/main' && github\.event_name == 'workflow_dispatch'/);
    assert.doesNotMatch(flow,/contains\(github\.event\.head_commit\.message/,'no commit-message tag can launch them');
  }
});

test('the owner request is validated before any connection, storage or database access',()=>{
  for(const [flow,kind] of [[rebuild,'rebuild'],[release,'release']]) {
    const gate=flow.indexOf(`node scripts/v7-release-request.mjs ${kind}`);
    assert.ok(gate>0,kind);
    for(const data of ['neon connection-string','aws s3','psql ','export-parents','download-artifact'])
      if(flow.includes(data))assert.ok(flow.indexOf(data)>gate,`${kind}: ${data} precedes the request gate`);
  }
  assert.ok(rebuild.indexOf('shipped_refit.owner_approved')<rebuild.indexOf('neon connection-string'));
  for(const file of Object.values(REQUEST_FILES))assert.ok(!fs.existsSync(file),file+' is written by the owner only');
});

test('private files never reach an uploaded artifact and are removed',()=>{
  for(const flow of [rebuild,release]) {
    assert.match(flow,/Remove private files\n\s+if: always\(\)\n\s+run: rm -rf "\$RUNNER_TEMP\/v7-private"/);
    for(const upload of flow.split('actions/upload-artifact@').slice(1))
      assert.doesNotMatch(upload.split('\n      - ')[0],/RUNNER_TEMP|v7-private|\.jsonl|\.connection/);
    assert.doesNotMatch(flow.replaceAll('github-actions[bot]',''),/\[[a-z-]+\]/,'no bracketed workflow tag appears in either workflow');
  }
  assert.match(rebuild,/v7-corpus-scores-seal\.mjs seal "\$RUNNER_TEMP\/v7-private\/candidate\.tar"/);
  assert.match(release,/v7-corpus-scores-seal\.mjs seal "\$state" generated\/v7-release-state\.enc/);
});

test('modelled on v6: stage, activate, rollback, verify-active; owner-gated migration only here',()=>{
  assert.match(release,/options: \[stage, activate, rollback, verify-active\]/);
  assert.match(release,/group: packone-corpus-mutation/);
  assert.match(release,/psql "\$connection" -v ON_ERROR_STOP=1 --single-transaction -f migrations\/0089_v7_findability_serving_policies\.sql/);
  assert.equal(release.match(/migrations\/\d{4}_/g).length,1);
  assert.match(release,/node tests\/release-functions-smoke\.mjs "\$TARGET_BRANCH" "\$BRIDGE_COMMIT"/);
  assert.match(release,/node scripts\/verify-serving-quality\.mjs/);
  assert.match(rebuild,/gh api "repos\/\$GITHUB_REPOSITORY\/pulls"[^\n]*\n[^\n]*-F draft=true/);
  assert.doesNotMatch(rebuild,/gh pr merge|pulls\/[^ ]*\/merge/);
});

test('request validation: exact fields, matching inputs and a recorded approval',()=>{
  const good={operation:'release-v7-corpus',target:'development',action:'stage',candidate_run_id:'123456',release_commit:sha,
    stage_run_id:null,bridge_commit:null,owner_approval:'Owner approved staging to development on 2027-01-04.'};
  const inputs={target:'development',action:'stage',candidate_run_id:'123456',release_commit:sha,stage_run_id:'',bridge_commit:''};
  assert.equal(validateRequest('release',good,inputs),good);
  assert.throws(()=>validateRequest('release',null,inputs),/missing/);
  assert.throws(()=>validateRequest('release',{...good,owner_approval:'  '},inputs),/no owner approval/);
  assert.throws(()=>validateRequest('release',{...good,extra:1},inputs),/unexpected/);
  assert.throws(()=>validateRequest('release',good,{...inputs,target:'production'}),/target/);
  assert.throws(()=>validateRequest('release',good,{...inputs,release_commit:other}),/release_commit/);
  assert.throws(()=>validateRequest('release',{...good,action:'activate'},{...inputs,action:'activate'}),/required after staging/);
  const activate={...good,action:'activate',stage_run_id:'654321',bridge_commit:other};
  assert.equal(validateRequest('release',activate,{...inputs,action:'activate',stage_run_id:'654321',bridge_commit:other}),activate);
  assert.throws(()=>validateRequest('release',activate,{...inputs,action:'activate',stage_run_id:'654322',bridge_commit:other}),/stage_run_id/);
  const build={operation:'rebuild-v7-corpus',corpus_version:'joint-fixture-corpus-v11',model_version:'j2-s1-embedding-hl14-norm',
    shipped_refit_run_id:'987654321',owner_approval:'Owner approved building the v7 corpus.'};
  assert.equal(validateRequest('rebuild',build,{shipped_refit_run_id:'987654321'}),build);
  assert.throws(()=>validateRequest('rebuild',build,{shipped_refit_run_id:'987654322'}),/shipped-refit run/);
  assert.throws(()=>validateRequest('rebuild',{...build,corpus_version:'Bad Name'},{shipped_refit_run_id:'987654321'}),/Invalid/);
  assert.throws(()=>validateRequest('rebuild',{...good},{}),/unexpected/);
});

test('candidate and cutover mapping checks',()=>{
  const catalog={format_version:'v7-corpus-candidate-1',corpus_version:'v7x',parent_corpus_version:'v10x',
    sets:[{id:'ktk',file:'ktk.jsonl',sha256:'c'.repeat(64),parents:3,built:3,unscored:0,grade_mismatches:0}]};
  const context={corpusVersion:'v7x',parentVersion:'v10x',mapBCorpora:['v7x'],servingPolicyVersion:'p7',findabilityPolicy:'p7'};
  assert.equal(validateCandidate(catalog,context),catalog);
  assert.throws(()=>validateCandidate(catalog,{...context,mapBCorpora:[]}),/does not list/);
  assert.throws(()=>validateCandidate(catalog,{...context,corpusVersion:'v10x'}),/does not declare/);
  assert.throws(()=>validateCandidate(catalog,{...context,servingPolicyVersion:'p6'}),/findability serving policy/);
  assert.throws(()=>validateCandidate({...catalog,sets:[{...catalog.sets[0],unscored:1}]},context),/incomplete/);
  assert.throws(()=>validateCandidate({...catalog,sets:[{...catalog.sets[0],file:'../x.jsonl'}]},context),/Unsafe/);
  const state={environment:[{set_id:'ktk',active_snapshot_id:'d'.repeat(64)}]};
  assert.deepEqual(cutoverMapping(catalog,state,id=>v7SnapshotId('v7x',id)),
    [{set_id:'ktk',previous_snapshot_id:'d'.repeat(64),target_snapshot_id:v7SnapshotId('v7x','d'.repeat(64))}]);
  assert.throws(()=>cutoverMapping(catalog,{environment:[]},id=>id),/No captured/);
});

test('cutover SQL keeps the v6 compare-and-swap guards',()=>{
  const v6=fs.readFileSync('scripts/v6-corpus-cutover.mjs','utf8');
  const [v6Activate,v6Rollback]=[...v6.matchAll(/const result=\(await query\(`([\s\S]*?)`,/g)].map(m=>m[1]);
  assert.equal(ACTIVATE_SQL,v6Activate,'activation is the reviewed v6 statement');
  // Rollback drops only v6's component pause: v7 carries no Traditional components.
  const withoutComponents=v6Rollback.replace(/    \), components AS \(\n[\s\S]*?RETURNING component_version\n/,'')
    .replace(/\$5,\$6::jsonb/,'$5,$6::jsonb').replace(/,\n      \(SELECT count\(\*\) FROM components\)::int components_paused/,'');
  assert.equal(ROLLBACK_SQL,withoutComponents);
});
