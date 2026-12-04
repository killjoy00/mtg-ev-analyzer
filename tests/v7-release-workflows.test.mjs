// Issue #1863 step 6: the v7 rebuild and release workflows cannot run without
// the owner's request file, never run on push, read the request before any
// data, keep private files out of uploads, and stay modelled on v6.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {validateRequest} from '../scripts/v7-release-request.mjs';
import modelVersions from '../model-versions.json' with {type:'json'};
import {validateCandidate,cutoverMapping,componentPlan,carriedComponentManifest,ACTIVATE_SQL,ROLLBACK_SQL} from '../scripts/v7-corpus-release.mjs';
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

test('modelled on v6: stage, prepare-difficulty, activate, rollback, verify-active; owner-gated migration only here',()=>{
  assert.match(release,/options: \[stage, prepare-difficulty, activate, rollback, verify-active\]/);
  assert.match(release,/group: packone-corpus-mutation/);
  assert.match(release,/psql "\$connection" -v ON_ERROR_STOP=1 --single-transaction -f migrations\/0089_v7_findability_serving_policies\.sql/);
  assert.equal(release.match(/migrations\/\d{4}_/g).length,2);
  assert.match(release,/migrations\/0090_v7_difficulty_quantiles\.sql/);
  assert.match(release,/node scripts\/v7-corpus-release\.mjs .* prepare-difficulty/);
  assert.match(release,/node scripts\/v7-corpus-release\.mjs .* verify-difficulty-supply/);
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
  const prepare={...activate,action:'prepare-difficulty'};
  assert.equal(validateRequest('release',prepare,{...inputs,action:prepare.action,stage_run_id:prepare.stage_run_id,bridge_commit:prepare.bridge_commit}),prepare);
  assert.throws(()=>validateRequest('release',{...prepare,target:'production'},{...inputs,target:'production',action:prepare.action,stage_run_id:prepare.stage_run_id,bridge_commit:prepare.bridge_commit}),/development target/);
  const build={operation:'rebuild-v7-corpus',corpus_version:modelVersions.v7.corpus_version,model_version:modelVersions.v7.model_version,
    shipped_refit_run_id:'987654321',supplement_run_ids:[],owner_approval:'Owner approved building the v7 corpus.'};
  assert.equal(validateRequest('rebuild',build,{shipped_refit_run_id:'987654321'}),build);
  assert.equal(validateRequest('rebuild',build,{shipped_refit_run_id:'987654321',supplement_run_ids:''}),build);
  // Split supplement runs are named in the request and must equal the dispatched ones, in order.
  const split={...build,supplement_run_ids:['987654999','987655000']};
  const both={shipped_refit_run_id:'987654321',supplement_run_ids:'987654999 987655000'};
  assert.equal(validateRequest('rebuild',split,both),split);
  assert.equal(validateRequest('rebuild',split,{...both,supplement_run_ids:' 987654999  987655000 '}),split);
  assert.throws(()=>validateRequest('rebuild',split,{shipped_refit_run_id:'987654321'}),/supplement runs/);
  assert.throws(()=>validateRequest('rebuild',split,{...both,supplement_run_ids:'987654999'}),/supplement runs/);
  assert.throws(()=>validateRequest('rebuild',split,{...both,supplement_run_ids:'987655000 987654999'}),/supplement runs/);
  assert.throws(()=>validateRequest('rebuild',build,both),/supplement runs/);
  for(const bad of [['987654321'],['987654999','987654999'],['x'],[987654999],null,'987654999'])
    assert.throws(()=>validateRequest('rebuild',{...build,supplement_run_ids:bad},{shipped_refit_run_id:'987654321',supplement_run_ids:Array.isArray(bad)?bad.join(' '):String(bad)}),/Invalid supplement runs/);
  const {supplement_run_ids,...legacy}=build;
  assert.throws(()=>validateRequest('rebuild',legacy,{shipped_refit_run_id:'987654321'}),/unexpected or missing/);
  assert.throws(()=>validateRequest('rebuild',{...legacy,supplement_run_id:null},{shipped_refit_run_id:'987654321'}),/unexpected or missing/);
  assert.throws(()=>validateRequest('rebuild',build,{shipped_refit_run_id:'987654322'}),/shipped-refit run/);
  assert.throws(()=>validateRequest('rebuild',{...build,corpus_version:'Bad Name'},{shipped_refit_run_id:'987654321'}),/Invalid/);
  assert.throws(()=>validateRequest('rebuild',{...build,corpus_version:'other-corpus-v11'},{shipped_refit_run_id:'987654321'}),/model-versions\.json v7/);
  assert.throws(()=>validateRequest('rebuild',{...build,model_version:'other-model-v7'},{shipped_refit_run_id:'987654321'}),/model-versions\.json v7/);
  assert.throws(()=>validateRequest('rebuild',{...good},{}),/unexpected/);
});

test('candidate, cutover mapping and Traditional component checks',()=>{
  const part=(set_id,kind,corpus_version,source_corpus_version)=>({set_id,kind,corpus_version,source_corpus_version,
    file:`${set_id}.${corpus_version}.jsonl`,sha256:'c'.repeat(64),parents:3,built:3,unscored:0,grade_mismatches:0});
  const components={'trad-v6':'trad-v7','cube-v6':'cube-v7'};
  const catalog={format_version:'v7-corpus-candidate-2',corpus_version:'v7x',model_version:'m7',parent_corpus_version:'v10x',components,
    score_records_not_carried:0,parts:[part('ktk','parent','v7x','v10x'),part('powered-cube','parent','v7x','v10x'),
      part('ktk','component','trad-v7','trad-v6'),part('powered-cube','component','cube-v7','cube-v6')]};
  const context={corpusVersion:'v7x',parentVersion:'v10x',modelVersion:'m7',components,mapBCorpora:['v7x','trad-v7','cube-v7'],
    servingPolicyVersion:'p7',findabilityPolicy:'p7'};
  assert.equal(validateCandidate(catalog,context),catalog);
  assert.throws(()=>validateCandidate(catalog,{...context,mapBCorpora:['v7x']}),/every v7 version/,'components must be listed for Map B');
  assert.throws(()=>validateCandidate(catalog,{...context,corpusVersion:'v10x'}),/does not declare/);
  assert.throws(()=>validateCandidate(catalog,{...context,modelVersion:'m6'}),/does not declare/);
  assert.throws(()=>validateCandidate(catalog,{...context,components:{'trad-v6':'trad-v7'}}),/components differ/);
  assert.throws(()=>validateCandidate(catalog,{...context,servingPolicyVersion:'p6'}),/findability serving policy/);
  assert.throws(()=>validateCandidate({...catalog,score_records_not_carried:2},context),/left out/);
  assert.throws(()=>validateCandidate({...catalog,parts:[{...catalog.parts[0],unscored:1},...catalog.parts.slice(1)]},context),/incomplete/);
  assert.throws(()=>validateCandidate({...catalog,parts:[{...catalog.parts[0],file:'../x.jsonl'},...catalog.parts.slice(1)]},context),/Unsafe/);
  assert.throws(()=>validateCandidate({...catalog,parts:[...catalog.parts,part('fra','component','trad-v7','trad-v6')]},context),/needs its parent part/);
  assert.throws(()=>validateCandidate({...catalog,parts:[...catalog.parts,part('mkm','component','trad-v7','cube-v6')]},context),/identity/);
  assert.throws(()=>validateCandidate({...catalog,parts:[...catalog.parts,catalog.parts[0]]},context),/Duplicate/);
  const state={environment:[{set_id:'ktk',active_snapshot_id:'d'.repeat(64)},{set_id:'powered-cube',active_snapshot_id:'e'.repeat(64)}],
    components:[{set_id:'ktk',component_version:'trad-v6'},{set_id:'powered-cube',component_version:'cube-v6'}]};
  assert.deepEqual(cutoverMapping(catalog,state,id=>v7SnapshotId('v7x',id)),[
    {set_id:'ktk',previous_snapshot_id:'d'.repeat(64),target_snapshot_id:v7SnapshotId('v7x','d'.repeat(64))},
    {set_id:'powered-cube',previous_snapshot_id:'e'.repeat(64),target_snapshot_id:v7SnapshotId('v7x','e'.repeat(64))}]);
  assert.throws(()=>cutoverMapping(catalog,{environment:[]},id=>id),/No captured/);
  // Every Live v6 component captured before staging is carried, and only those.
  assert.equal(componentPlan(catalog,state).length,2);
  assert.throws(()=>componentPlan(catalog,{...state,components:state.components.slice(1)}),/exactly the Live v6/);
  assert.throws(()=>componentPlan(catalog,{...state,components:[...state.components,{set_id:'fra',component_version:'trad-v6'}]}),/exactly the Live v6/);
  const manifest=carriedComponentManifest({id:'ktk',component_version:'trad-v6',model_version:'m6',parent_corpus_version:'v10x',
    serving_window:{first_pick:1,last_pick:8},full_import:{x:1}},{component:'trad-v7',parentVersion:'v7x',modelVersion:'m7',sourceComponent:'trad-v6',sha256:'c'.repeat(64)});
  assert.deepEqual(manifest,{id:'ktk',component_version:'trad-v7',model_version:'m7',parent_corpus_version:'v7x',
    serving_window:{first_pick:1,last_pick:8},v7_source_component:'trad-v6',v7_candidate_sha256:'c'.repeat(64)});
});

test('cutover SQL is the reviewed v6 statement, component pause included',()=>{
  const v6=fs.readFileSync('scripts/v6-corpus-cutover.mjs','utf8');
  const [v6Activate,v6Rollback]=[...v6.matchAll(/const result=\(await query\(`([\s\S]*?)`,/g)].map(m=>m[1]);
  assert.equal(ACTIVATE_SQL,v6Activate,'activation is the reviewed v6 statement');
  assert.equal(ROLLBACK_SQL,v6Rollback,'rollback returns every Live component under the v7 parent to Candidate');
  assert.match(ROLLBACK_SQL,/UPDATE corpus_components SET status='Candidate',status_changed_at=now\(\)\n\s+WHERE parent_version=\$3 AND status='Live'/);
});

test('the v7 release workflow is the one main workflow whose identity may activate, publish and roll back',async()=>{
  const {V7_CORPUS_RELEASE_WORKFLOW}=await import('../worker/trophy-import-auth.mjs');
  assert.ok(V7_CORPUS_RELEASE_WORKFLOW.endsWith('/.github/workflows/release-v7-corpus.yml@refs/heads/main'));
  assert.ok(fs.existsSync('.github/workflows/release-v7-corpus.yml'));
  assert.match(release,/\n  id-token: write\n/,'the release job can request its identity');
  assert.doesNotMatch(rebuild,/id-token: write/,'the rebuild never asks for a publication identity');
  const script=fs.readFileSync('scripts/v7-corpus-release.mjs','utf8');
  assert.ok(script.indexOf('verifyCorpusPublicationToken')<script.indexOf('ACTIVATE_SQL,[mapJson'),'identity is verified before any pointer moves');
});

test('the v7 rating migration keeps the selector functions in sync with 0089',async()=>{
  const {v7DifficultyFunctions}=await import('../scripts/v7-difficulty-migration.mjs');
  const base=fs.readFileSync('migrations/0089_v7_findability_serving_policies.sql','utf8');
  const difficulty=fs.readFileSync('migrations/0090_v7_difficulty_quantiles.sql','utf8');
  assert.ok(difficulty.endsWith(v7DifficultyFunctions(base)+'\n'));
});

test('staged supply counts Traditional and respects existing P1P2 openings',async()=>{
  const {difficultySupply}=await import('../scripts/v7-corpus-release.mjs');
  const inventory=Array.from({length:7},(_,i)=>i+2).flatMap(pick_number=>['easy','medium','hard']
    .map(band=>({set_id:'ecl',pick_number,band,sources:26,puzzles:26,traditional:7})));
  const [available,absent]=difficultySupply(['ecl','powered-cube'],inventory);
  assert.equal(available.opening_pick,2);
  assert.deepEqual(available.counts.slice(0,2).map(r=>r.pick),[2,2]);
  assert.equal(available.counts[0].bands.easy.traditional,7);
  assert.deepEqual(available.missing,[]);
  assert.ok(absent.missing.length);
});
