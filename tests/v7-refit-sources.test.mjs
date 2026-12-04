// Issue #1863: the rebuild takes each format's sealed scores from the main
// shipped-refit run, or from split supplement runs that together cover exactly
// the formats whose main-run job failed (over the 360-minute job limit).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {refitSources,summarySets,MAIN_WORKFLOW,SPLIT_WORKFLOW} from '../scripts/v7-refit-sources.mjs';

const main=(conclusion='success')=>({id:'47154526208',status:'completed',conclusion,workflowName:MAIN_WORKFLOW});
const jobs=(failed=[])=>['mom','dmu','snc'].map(s=>({name:'Shipped refit - '+s,status:'completed',conclusion:failed.includes(s)?'failure':'success'}));

const run=(id,extra={})=>({id,status:'completed',conclusion:'success',workflowName:SPLIT_WORKFLOW,...extra});
const mom={run:run('47200000000'),sets:['mom']},dmuSnc={run:run('47200000001'),sets:['dmu','snc']};

test('a successful main run needs no supplement',()=>{
  assert.deepEqual(refitSources({main:main(),mainJobs:jobs()}),{});
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom'])}),/did not succeed/);
  assert.throws(()=>refitSources({main:{...main(),workflowName:'Other'},mainJobs:jobs()}),/not a completed shipped-refit run/);
  assert.throws(()=>refitSources({main:{...main(),status:'in_progress'},mainJobs:jobs()}),/not a completed/);
});

test('the supplements together cover exactly the failed formats, each once',()=>{
  assert.deepEqual(refitSources({main:main('failure'),mainJobs:jobs(['mom']),supplements:[mom]}),{mom:'47200000000'});
  assert.deepEqual(refitSources({main:main('failure'),mainJobs:jobs(['mom','dmu','snc']),supplements:[mom,dmuSnc]}),
    {dmu:'47200000001',mom:'47200000000',snc:'47200000001'});
  // timed-out jobs report cancelled
  assert.deepEqual(refitSources({main:main('cancelled'),mainJobs:jobs(['mom']).map(j=>j.name.endsWith('mom')?{...j,conclusion:'cancelled'}:j),
    supplements:[mom]}),{mom:'47200000000'});
  for(const [failed,supplied] of [[['mom'],[dmuSnc]],[['mom'],[mom,dmuSnc]],[['mom','dmu','snc'],[mom]],[['mom','dmu'],[mom,dmuSnc]],[[],[mom]]])
    assert.throws(()=>refitSources({main:main(failed.length?'failure':'success'),mainJobs:jobs(failed),supplements:supplied}),/exactly the main run's failed formats/);
  const failedAll={main:main('failure'),mainJobs:jobs(['mom','dmu','snc'])};
  assert.throws(()=>refitSources({...failedAll,supplements:[mom,dmuSnc,{run:run('47200000002'),sets:['mom']}]}),/more than one supplement run/);
  assert.throws(()=>refitSources({...failedAll,supplements:[mom,{...dmuSnc,run:run('47200000000')}]}),/Invalid supplement run/);
  assert.throws(()=>refitSources({...failedAll,supplements:[mom,{...dmuSnc,sets:[]}]}),/Invalid supplement formats/);
  assert.throws(()=>refitSources({...failedAll,supplements:[mom,{...dmuSnc,sets:['dmu','dmu','snc']}]}),/Invalid supplement formats/);
  const one={main:main('failure'),mainJobs:jobs(['mom'])};
  assert.throws(()=>refitSources({...one,supplements:[{...mom,run:run('47200000000',{conclusion:'failure'})}]}),/not a successful shipped-refit split/);
  assert.throws(()=>refitSources({...one,supplements:[{...mom,run:run('47200000000',{workflowName:MAIN_WORKFLOW})}]}),/split run/);
  assert.throws(()=>refitSources({...one,supplements:[{...mom,run:run(main().id)}]}),/Invalid supplement run/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:[...jobs(['mom']),{name:'Aggregate',status:'completed',conclusion:'success'}],supplements:[mom]}),/Unexpected job/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:[...jobs(['mom']),jobs()[1]],supplements:[mom]}),/Duplicate job/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom']).map(j=>({...j,status:'in_progress'})),supplements:[mom]}),/not completed/);
});

test('supplement formats are read from its score summaries',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-refit-sources-'));
  for(const f of ['v7-corpus-scores-mom.json','shipped-fit-mom.json','fold-fits-mom-a.json'])fs.writeFileSync(path.join(dir,f),'{}');
  assert.deepEqual(summarySets(dir),['mom']);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('the rebuild and the split workflow use the sources',()=>{
  const rebuild=fs.readFileSync('.github/workflows/rebuild-v7-draft-run-corpus.yml','utf8');
  assert.match(rebuild,/node scripts\/v7-refit-sources\.mjs "\$RUNNER_TEMP\/main-run\.json" "\$RUNNER_TEMP\/main-jobs\.json" "\$\{pairs\[@\]\}"/);
  assert.match(rebuild,/gh run download "\$id" --repo "\$GITHUB_REPOSITORY" --pattern 'pool-aware-v7-joint-shipped-refit-\*'/);
  assert.match(rebuild,/cp "artifacts\/supplement\/\$source_run\/v7-corpus-scores-\$set_id\.json"/);
  assert.match(rebuild,/source_run=\$\(jq -r --arg s "\$set_id"[^\n]*refit-sources\.json"\)\n\s+\[\[ "\$key" == v7-build\/corpus-scores\/shipped\/\$source_run-\*\/\$set_id\.sealed\.json \]\]/);
  assert.ok(rebuild.indexOf('v7-refit-sources.mjs')<rebuild.indexOf('neon connection-string'),'sources are checked before any data is read');
  const split=fs.readFileSync('.github/workflows/pool-aware-v7-joint-shipped-refit-split.yml','utf8');
  assert.match(split,/^name: Pool-aware v7 joint - shipped refit split$/m);
  assert.equal(split.match(/contains\(github\.event\.head_commit\.message, '\[shipped-refit-split\]'\)/g).length,3,'all three jobs are tag-gated');
  assert.match(split,/paths: \['\.github\/workflows\/pool-aware-v7-joint-shipped-refit-split\.yml'\]/);
  assert.match(split,/--fold-only '\$\{\{ matrix\.folds \}\}' --fold-fits-out/);
  assert.match(split,/--fold-fits-in "\$\{fits\[@\]\}"/);
  assert.match(split,/  folds:\n    needs: tables\n/);
  assert.match(split,/  join:\n    needs: \[tables, folds\]\n/);
  // one table build per format, sealed, opened by every fold job and the join (two builds can differ)
  assert.equal(split.match(/pool_aware_v7_joint_tables\.py --phase shipped/g).length,1,'the tables are built once per format');
  assert.equal(split.match(/node scripts\/v7-split-tables-seal\.mjs seal /g).length,1);
  assert.equal(split.match(/node scripts\/v7-split-tables-seal\.mjs open /g).length,2);
  assert.equal(split.match(/sha256sum "\$tables\.npz"/g).length,2);
  assert.match(split,/\(\( \$\{#fits\[@\]\} == 5 \)\)/);
  assert.match(split,/group: pool-aware-v7-joint-shipped-refit-split-\$\{\{ github\.sha \}\}\n\s+cancel-in-progress: false/);
  assert.match(split,/fail-fast: false\n\s+matrix:\n\s+set: \[[a-z0-9, -]+\]\n\s+group: \[a, b, c, d, e\]/);
  // the tables, fold and join jobs cover the same formats
  const sets=[...split.matchAll(/^\s+set: \[([a-z0-9, -]+)\]$/gm)].map(m=>m[1]);
  assert.equal(sets.length,3);assert.equal(new Set(sets).size,1);
  // the join's artifact name matches the rebuild's download pattern; fold artifacts do not
  assert.match(split,/name: pool-aware-v7-joint-shipped-refit-\$\{\{ matrix\.set \}\}/);
  assert.match(split,/name: pool-aware-v7-joint-fold-fits-\$\{\{ matrix\.set \}\}-\$\{\{ matrix\.group \}\}/);
  assert.ok(!/pool-aware-v7-joint-shipped-refit-/.test('pool-aware-v7-joint-fold-fits-mom-a'));
  // every fold appears in exactly one fold job
  const folds=[...split.matchAll(/folds: '([0-9,]+)'/g)].flatMap(m=>m[1].split(',')).sort();
  assert.deepEqual(folds,['0','1','2','3','4']);
});
