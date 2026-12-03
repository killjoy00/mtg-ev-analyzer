// Issue #1863: the rebuild takes each format's sealed scores from the main
// shipped-refit run, or from one split supplement run for exactly the formats
// whose main-run job failed (MOM exceeds the 360-minute job limit).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {refitSources,summarySets,MAIN_WORKFLOW,SPLIT_WORKFLOW} from '../scripts/v7-refit-sources.mjs';

const main=(conclusion='success')=>({id:'47154526208',status:'completed',conclusion,workflowName:MAIN_WORKFLOW});
const jobs=(failed=[])=>['mom','dmu','snc'].map(s=>({name:'Shipped refit - '+s,status:'completed',conclusion:failed.includes(s)?'failure':'success'}));
const supplement={id:'47200000000',status:'completed',conclusion:'success',workflowName:SPLIT_WORKFLOW};

test('a successful main run needs no supplement',()=>{
  assert.deepEqual(refitSources({main:main(),mainJobs:jobs()}),{});
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom'])}),/did not succeed/);
  assert.throws(()=>refitSources({main:{...main(),workflowName:'Other'},mainJobs:jobs()}),/not a completed shipped-refit run/);
  assert.throws(()=>refitSources({main:{...main(),status:'in_progress'},mainJobs:jobs()}),/not a completed/);
});

test('the supplement covers exactly the failed formats',()=>{
  assert.deepEqual(refitSources({main:main('failure'),mainJobs:jobs(['mom']),supplement,supplementSets:['mom']}),{mom:'47200000000'});
  // timed-out jobs may report cancelled
  assert.deepEqual(refitSources({main:main('cancelled'),mainJobs:jobs(['mom']).map(j=>j.name.endsWith('mom')?{...j,conclusion:'cancelled'}:j),
    supplement,supplementSets:['mom']}),{mom:'47200000000'});
  for(const [failed,supplied] of [[['mom'],['dmu']],[['mom'],['mom','dmu']],[['mom','dmu'],['mom']],[[],['mom']]])
    assert.throws(()=>refitSources({main:main(failed.length?'failure':'success'),mainJobs:jobs(failed),supplement,supplementSets:supplied}),/exactly the main run's failed formats/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom']),supplement:{...supplement,conclusion:'failure'},supplementSets:['mom']}),/not a successful shipped-refit split/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom']),supplement:{...supplement,workflowName:MAIN_WORKFLOW},supplementSets:['mom']}),/split run/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom']),supplement:{...supplement,id:main().id},supplementSets:['mom']}),/Invalid supplement/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:[...jobs(['mom']),{name:'Aggregate',status:'completed',conclusion:'success'}],supplement,supplementSets:['mom']}),/Unexpected job/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:[...jobs(['mom']),jobs()[1]],supplement,supplementSets:['mom']}),/Duplicate job/);
  assert.throws(()=>refitSources({main:main('failure'),mainJobs:jobs(['mom']).map(j=>({...j,status:'in_progress'})),supplement,supplementSets:['mom']}),/not completed/);
});

test('supplement formats are read from its score summaries',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-refit-sources-'));
  for(const f of ['v7-corpus-scores-mom.json','shipped-fit-mom.json','fold-fits-mom-a.json'])fs.writeFileSync(path.join(dir,f),'{}');
  assert.deepEqual(summarySets(dir),['mom']);
  fs.rmSync(dir,{recursive:true,force:true});
});

test('the rebuild and the split workflow use the sources',()=>{
  const rebuild=fs.readFileSync('.github/workflows/rebuild-v7-draft-run-corpus.yml','utf8');
  assert.match(rebuild,/node scripts\/v7-refit-sources\.mjs "\$RUNNER_TEMP\/main-run\.json" "\$RUNNER_TEMP\/main-jobs\.json" "\$RUNNER_TEMP\/supplement-run\.json" artifacts\/supplement/);
  assert.match(rebuild,/source_run=\$\(jq -r --arg s "\$set_id"[^\n]*refit-sources\.json"\)\n\s+\[\[ "\$key" == v7-build\/corpus-scores\/shipped\/\$source_run-\*\/\$set_id\.sealed\.json \]\]/);
  assert.ok(rebuild.indexOf('v7-refit-sources.mjs')<rebuild.indexOf('neon connection-string'),'sources are checked before any data is read');
  const split=fs.readFileSync('.github/workflows/pool-aware-v7-joint-shipped-refit-split.yml','utf8');
  assert.match(split,/^name: Pool-aware v7 joint - shipped refit split$/m);
  assert.equal(split.match(/contains\(github\.event\.head_commit\.message, '\[shipped-refit-split\]'\)/g).length,2,'both jobs are tag-gated');
  assert.match(split,/paths: \['\.github\/workflows\/pool-aware-v7-joint-shipped-refit-split\.yml'\]/);
  assert.match(split,/--fold-only '\$\{\{ matrix\.folds \}\}' --fold-fits-out/);
  assert.match(split,/--fold-fits-in "\$\{fits\[@\]\}"/);
  assert.match(split,/needs: folds/);
  // the join's artifact name matches the rebuild's download pattern; fold artifacts do not
  assert.match(split,/name: pool-aware-v7-joint-shipped-refit-\$\{\{ matrix\.set \}\}/);
  assert.match(split,/name: pool-aware-v7-joint-fold-fits-\$\{\{ matrix\.set \}\}-\$\{\{ matrix\.group \}\}/);
  assert.ok(!/pool-aware-v7-joint-shipped-refit-/.test('pool-aware-v7-joint-fold-fits-mom-a'));
  // every fold appears in exactly one fold job
  const folds=[...split.matchAll(/folds: '([0-9,]+)'/g)].flatMap(m=>m[1].split(',')).sort();
  assert.deepEqual(folds,['0','1','2','3','4']);
});
