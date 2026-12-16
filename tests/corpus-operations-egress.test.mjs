import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {workflowRunBlocks} from './workflow-run-blocks.mjs';

test('scheduled corpus operations only deep-scan newly ingested sets',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  assert.match(workflow,/name: Verify newly ingested Candidate health/);
  assert.match(workflow,/pending=\$\(cat generated\/corpus-operations\/pending\.txt\)/);
  assert.match(workflow,/sets=\$\(cat generated\/corpus-operations\/validated-sets\.txt 2>\/dev\/null \|\| cat generated\/corpus-operations\/pending\.txt 2>\/dev\/null \|\| true\)/);
  assert.match(workflow,/No loaded catalog and no newly ingested corpus candidates; skipping deep payload health scan\./);
  assert.match(workflow,/IFS=',' read -r -a set_args <<< "\$sets"/);
  assert.match(workflow,/node scripts\/check-corpus-health\.mjs "\$RUNNER_TEMP\/corpus\.connection" "\$\{set_args\[@\]\}"/);
  assert.doesNotMatch(workflow,/\n  retained-health:\n/);
  assert.doesNotMatch(workflow,/node scripts\/check-corpus-health\.mjs "\$RUNNER_TEMP\/corpus-health\.connection"/);
  assert.match(workflow,/if \[\[ "\$TARGET" == development \]\]; then\s+node scripts\/candidate-gameplay-canary\.mjs "\$RUNNER_TEMP\/corpus\.connection"/);
  // The snapshots this run loaded are named exactly and must pass, on both targets.
  assert.match(workflow,/node scripts\/candidate-gameplay-canary\.mjs "\$RUNNER_TEMP\/corpus\.connection" "\$\{snapshot_args\[@\]\}"/);
});

test('V7 new-set puzzle output leaves the job only sealed and is opened from the same bundle in production',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  const step=name=>workflow.split(`      - name: ${name}\n`)[1]?.split('\n      - ')[0]||'';
  assert.match(step('Seal the V7 promotion payload'),/v7-corpus-scores-seal\.mjs seal "\$RUNNER_TEMP\/v7-promotion\.tar" generated\/corpus-promotion\/v7-promotion\.sealed/);
  assert.match(step('Remove clear V7 puzzle files'),/if: \$\{\{ always\(\) && inputs\.v7_fit_run_id != ''/);
  assert.ok(workflow.indexOf('name: Remove clear V7 puzzle files')<workflow.indexOf('uses: actions/cache/save@0057852bfaa89a56745cba8c7296529d2fc39830'));
  assert.ok(workflow.indexOf('name: Remove clear V7 puzzle files')<workflow.indexOf('uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'));
  assert.match(workflow,/uses: actions\/cache\/save@0057852bfaa89a56745cba8c7296529d2fc39830\n        if: \$\{\{ always\(\) && \(inputs\.target \|\| 'development'\) != 'production' && \(inputs\.v7_fit_run_id \|\| ''\) == '' \}\}/);
  const production=step('Require reviewed development artifact for production');
  assert.match(production,/v7-corpus-scores-seal\.mjs open "\$sealed"/);
  assert.match(production,/cmp "\$RUNNER_TEMP\/v7-promotion\/catalog\.json" generated\/corpus-candidates\/catalog\.json/);
  assert.ok(production.indexOf('corpus_promotion_provenance.py verify')<production.indexOf('v7-corpus-scores-seal.mjs open'));
});

test('a V7 run uploads only an explicit sealed allowlist, never a set directory',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  const uploads=workflow.split('      - uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02\n').slice(1).map(block=>block.split('\n      - ')[0]);
  assert.equal(uploads.length,4);
  for(const block of uploads) {
    const v7=/\(inputs\.v7_fit_run_id \|\| ''\) != ''/.test(block),legacy=/\(inputs\.v7_fit_run_id \|\| ''\) == ''/.test(block);
    assert.ok(v7!==legacy,'Every upload must be scoped to exactly one of the V7 or importer paths');
    if(!v7)continue;
    const paths=block.split('path: |\n')[1].trim().split('\n').map(line=>line.trim());
    for(const entry of paths) {
      assert.doesNotMatch(entry,/[*?]|\/$/,'V7 uploads name files, never globs or directories: '+entry);
      assert.ok(['generated/corpus-operations/discovery.json','generated/corpus-operations/pending.txt','generated/corpus-operations/validated-sets.txt',
        'generated/corpus-promotion/v7-promotion.sealed','generated/corpus-promotion/v7-promotion.json','generated/corpus-candidates/catalog.json'].includes(entry),entry);
    }
  }
});

test('a V7 artifact is promotable only after exact health, sealing and a clean candidate tree',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  const step=workflow.split('      - name: Verify current run owns promotable artifact\n')[1].split('\n      - ')[0];
  for(const name of ['health','seal','cleanup'])assert.match(step,new RegExp(`_OUTCOME: \\$\\{\\{ steps\\.${name}\\.outcome \\}\\}`));
  for(const id of ['Verify newly ingested Candidate health','Seal the V7 promotion payload','Remove clear V7 puzzle files'])
    assert.match(workflow.split(`      - name: ${id}\n`)[1],/^        id: (health|seal|cleanup)\n/);
  const run=step.split('        run: |\n')[1].split('\n').map(line=>line.startsWith('          ')?line.slice(10):line).join('\n');
  const attempt=({health='success',seal='success',cleanup='success',sealed=true,leftover=false})=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-promotable-'));
    try {
      fs.mkdirSync(path.join(dir,'generated/corpus-candidates'),{recursive:true});fs.mkdirSync(path.join(dir,'generated/corpus-promotion'));fs.mkdirSync(path.join(dir,'bin'));
      fs.writeFileSync(path.join(dir,'generated/corpus-candidates/catalog.json'),'{}');
      if(sealed)for(const f of ['v7-promotion.sealed','v7-promotion.json'])fs.writeFileSync(path.join(dir,'generated/corpus-promotion',f),'x');
      if(leftover)fs.mkdirSync(path.join(dir,'generated/corpus-candidates/trk'));
      fs.writeFileSync(path.join(dir,'bin/python'),'#!/bin/sh\necho rev\n',{mode:0o700});
      const output=path.join(dir,'output');
      let status=0;
      try{execFileSync('bash',['-e','-u','-o','pipefail','-c',run],{cwd:dir,stdio:'pipe',env:{...process.env,PATH:path.join(dir,'bin')+path.delimiter+process.env.PATH,GITHUB_OUTPUT:output,
        V7_FIT_RUN_ID:'123',HEALTH_OUTCOME:health,SEAL_OUTCOME:seal,CLEANUP_OUTCOME:cleanup,GITHUB_RUN_ID:'1',GITHUB_SHA:'s'}});}catch(error){status=error.status;}
      return {status,output:fs.existsSync(output)?fs.readFileSync(output,'utf8'):''};
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  };
  assert.deepEqual(attempt({}),{status:0,output:'promotable=true\n'});
  for(const failure of [{health:'failure'},{health:'skipped'},{seal:'failure'},{cleanup:'failure'},{sealed:false},{leftover:true}])
    assert.deepEqual(attempt(failure),{status:1,output:'promotable=false\n'},JSON.stringify(failure));
});

test('a V7 set that is no longer pending loads only as a resume of the same fit',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  const build=workflow.split('      - name: Build, validate and ingest new Candidates\n')[1].split('\n      - ')[0];
  const v7=build.split('exit 0')[0];
  const rebuilt=v7.indexOf('node scripts/v7-new-set-import.mjs'),pending=v7.indexOf('grep -qx "$set_id"'),load=v7.indexOf('node scripts/load_all_trophies.mjs "$RUNNER_TEMP/corpus.connection"');
  assert.ok(rebuilt>0&&rebuilt<pending&&pending<load);
  assert.match(v7,/grep -qx "\$set_id"; then\s+node scripts\/v7-new-set-resume\.mjs "\$RUNNER_TEMP\/corpus\.connection" generated\/corpus-candidates\/catalog\.json \\\s+\|\| \{ echo "\$set_id is neither a discovered pending set nor a resumable load of this fit" >&2; exit 1; \}/);
});

test('explicit reviewed corpus health remains a manual-only full deep audit',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-health.yml',import.meta.url),'utf8');
  assert.doesNotMatch(workflow,/schedule:/);
  assert.match(workflow,/TARGET: \$\{\{ inputs\.target \}\}/);
  assert.match(workflow,/node scripts\/check-corpus-health\.mjs "\$RUNNER_TEMP\/health\.connection" \| tee corpus-health-summary\.jsonl/);
});

test('production promotion proves builder run provenance without pinning the whole repository SHA',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  assert.match(workflow,/run_json=\$\(gh run view "\$VALIDATED_RUN_ID" --json conclusion,workflowName,headBranch,headSha\)/);
  assert.match(workflow,/builder_sha=\$\(echo "\$run_json" \| jq -r '\.headSha'\)/);
  assert.match(workflow,/corpus_promotion_provenance\.py verify "\$root\/corpus-candidates\/catalog\.json" --run-id "\$VALIDATED_RUN_ID" --run-sha "\$builder_sha" --revision "\$revision"/);
  assert.doesNotMatch(workflow,/--arg sha "\$GITHUB_SHA"/);
  assert.doesNotMatch(workflow,/\.headSha==\$sha/);
});

test('development cache is revision-keyed and restored catalog provenance is never reused',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  assert.match(workflow,/id: ingestion-revision/);
  assert.match(workflow,/key: corpus-candidates-\$\{\{ steps\.ingestion-revision\.outputs\.revision \}\}-\$\{\{ github\.run_id \}\}/);
  assert.match(workflow,/restore-keys: \|\s+corpus-candidates-\$\{\{ steps\.ingestion-revision\.outputs\.revision \}\}-/);
  assert.doesNotMatch(workflow,/restore-keys: \|[^]*?\n\s+corpus-candidates-\s*(?:\n|$)/);
  assert.match(workflow,/rm -f generated\/corpus-candidates\/catalog\.json/);
});

test('no-pending development rerun cannot mint a promotable artifact and has an explicit recovery path',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-operations.yml',import.meta.url),'utf8');
  assert.match(workflow,/recovery_sets:/);
  assert.match(workflow,/no promotable artifact was produced\. For cache eviction recovery, dispatch development with recovery_sets=<set-id>/);
  assert.match(workflow,/if \[\[ ! -f "\$catalog" \]\]; then\s+echo "promotable=false"/);
  assert.match(workflow,/steps\.artifact\.outputs\.promotable == 'true'/);
  assert.match(workflow,/Referenced development run has no promotable corpus artifact\. Dispatch development with recovery_sets=<set-id>/);
});

test('no scheduled workflow deep-scans retained corpus payloads',()=>{
  const directory=new URL('../.github/workflows/',import.meta.url);
  for(const name of fs.readdirSync(directory).filter(file=>file.endsWith('.yml'))) {
    const workflow=fs.readFileSync(new URL(name,directory),'utf8');
    if(!/^\s+schedule:/m.test(workflow))continue;
    // A trigger path that requests fixture coverage is not a payload command.
    // Continue inspecting all actual inline, literal and folded shell blocks.
    const commands=workflowRunBlocks(workflow);
    if(name==='corpus-operations.yml') {
      for(const call of commands.match(/node scripts\/check-corpus-health\.mjs[^\n]*/g)||[])
        // Scoped to this run's sets, or to the exact snapshots this run loaded.
        assert.match(call,/"\$\{set_args\[@\]\}"|--snapshot "\$snapshot"$/,name+': '+call);
      continue;
    }
    assert.doesNotMatch(commands,/check-corpus-health\.mjs|candidate-gameplay-canary|plan-corpus-health-refresh/,name);
  }
});

test('scheduled-scan guard ignores trigger metadata but detects actual shell scans',()=>{
  const fixture="on:\n  schedule:\n    - cron: '0 0 * * *'\n  push:\n    paths: ['scripts/check-corpus-health.mjs']\njobs:\n  verify:\n    steps:\n      - name: check-corpus-health.mjs is a trigger\n        run: |\n          node scripts/neon-egress-evidence.mjs\n      - run: echo ready\n";
  const forbidden=/check-corpus-health\.mjs|candidate-gameplay-canary|plan-corpus-health-refresh/;
  assert.doesNotMatch(workflowRunBlocks(fixture),forbidden);
  for(const script of ['check-corpus-health.mjs','candidate-gameplay-canary.mjs','plan-corpus-health-refresh.mjs']) {
    for(const run of [`node scripts/${script}`,`|\n          node scripts/${script}`,`>-\n          node scripts/${script}`]) {
      assert.match(workflowRunBlocks(`jobs:\n  x:\n    steps:\n      - run: ${run}\n`),forbidden);
    }
  }
  assert.doesNotMatch(workflowRunBlocks('jobs:\n  x:\n    steps:\n      - run: |\n          echo ready\n        env:\n          PATH_LABEL: check-corpus-health.mjs\n'),forbidden);
});

test('snapshot health check is manual and scans exactly one named snapshot',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-health-refresh.yml',import.meta.url),'utf8');
  assert.match(workflow,/^name: Corpus snapshot health check$/m);
  assert.doesNotMatch(workflow,/schedule:/);
  assert.match(workflow,/snapshot_id:\s+description:[^\n]*\n\s+type: string\n\s+required: true/);
  assert.match(workflow,/default: development/);
  assert.match(workflow,/\[\[ "\$SNAPSHOT_ID" =~ \^\(\[a-f0-9\]\{64\}\|historical-\[a-f0-9\]\{32\}\)\$ \]\]/);
  assert.match(workflow,/node scripts\/check-corpus-health\.mjs "\$RUNNER_TEMP\/snapshot-health\.connection" --snapshot "\$SNAPSHOT_ID"/);
  assert.deepEqual(workflow.match(/\$\{\{ inputs\.snapshot_id \}\}/g),['${{ inputs.snapshot_id }}']);
  assert.match(workflow,/SNAPSHOT_ID: \$\{\{ inputs\.snapshot_id \}\}/);
  assert.doesNotMatch(workflow,/load_all_trophies|register-corpus-sources|candidate-gameplay-canary|plan-corpus-health-refresh|\/v1\/admin\/corpus/);
});

test('scheduled health evidence report is metadata-only and never fails on old evidence',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/corpus-health-report.yml',import.meta.url),'utf8');
  assert.match(workflow,/schedule:\s+- cron: '37 8 \* \* \*'/);
  assert.match(workflow,/TARGET: \$\{\{ inputs\.target \|\| 'production' \}\}/);
  assert.match(workflow,/node scripts\/corpus-health-freshness\.mjs "\$RUNNER_TEMP\/health-report\.connection" --summary "\$GITHUB_STEP_SUMMARY"/);
  assert.doesNotMatch(workflow,/check-corpus-health|load_all_trophies|register-corpus-sources|candidate-gameplay-canary/);
  const script=fs.readFileSync(new URL('../scripts/corpus-health-freshness.mjs',import.meta.url),'utf8');
  assert.doesNotMatch(script,/draft_run_verified_puzzles|INSERT INTO|UPDATE |DELETE FROM|process\.exit(Code)?\s*[=(]\s*[1-9]/);
});

test('exact snapshot health mode cannot be combined with set-wide selection',()=>{
  const script=fs.readFileSync(new URL('../scripts/check-corpus-health.mjs',import.meta.url),'utf8');
  assert.match(script,/rawArgs\[i\]==='--snapshot'/);
  assert.match(script,/Choose exact --snapshot health or set IDs, not both\./);
  assert.match(script,/WHERE s\.source_snapshot_id=\$2 AND s\.corpus_version=\$1 AND s\.lifecycle_status<>'Retired'/);
});
