import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {pendingMigrations,readCopyState,OWNER_GATED_MARKERS} from '../scripts/ci-pending-migrations.mjs';
import {migrationIdentity} from '../scripts/apply-release-migrations.mjs';

const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8'));
const {ordered}=manifest;
const path=name=>'migrations/'+name;
const row=(name,over={})=>({name,sha256:migrationIdentity(name),state:'applied',...over});

test('migrations the copy ledger records as applied are not replayed',()=>{
  const planned=['0064_report_linked_pick_removal.sql','0066_removal_aware_serving_carry.sql','0067_restore_serving_invalidation.sql'].map(path);
  assert.deepEqual(pendingMigrations(planned,{ledger:[row('0064_report_linked_pick_removal.sql'),row('0066_removal_aware_serving_carry.sql')],ordered}),
    [path('0067_restore_serving_invalidation.sql')]);
  assert.deepEqual(pendingMigrations(planned,{ledger:[],ordered}),planned,'an empty ledger replays the whole plan');
  assert.deepEqual(pendingMigrations(planned,{ledger:[row('0064_report_linked_pick_removal.sql',{state:'failed'})],ordered}),planned,
    'a failed ledger entry is not treated as applied');
});

test('a ledger entry for changed migration bytes stops the run',()=>{
  assert.throws(()=>pendingMigrations([path('0064_report_linked_pick_removal.sql')],
    {ledger:[row('0064_report_linked_pick_removal.sql',{sha256:'0'.repeat(64)})],ordered}),/identity mismatch/);
});

test('a copy holding the owner-gated v7 release replays nothing ordered before it',()=>{
  // 0049 is held by production outside the ledger and redefines a v7 serving function.
  const planned=manifest.release_paths['backend-gate-backlog'].migrations.map(path);
  assert.ok(planned.includes(path('0049_cross_version_corpus_cutover.sql')));
  const later=ordered.filter(name=>ordered.indexOf(name)>ordered.indexOf('0090_v7_difficulty_quantiles.sql'));
  assert.deepEqual(pendingMigrations(planned,{ledger:[],installed:['0090_v7_difficulty_quantiles.sql'],ordered}),
    planned.filter(p=>later.includes(p.slice('migrations/'.length))),'only migrations ordered after the release replay');
  assert.deepEqual(pendingMigrations(later.map(path),{ledger:[],installed:['0090_v7_difficulty_quantiles.sql'],ordered}),later.map(path),
    'migrations after the release still apply');
  assert.deepEqual(pendingMigrations(planned,{ledger:[],installed:[],ordered}),planned,'without the release, nothing is skipped by order');
});

test('every owner-gated marker names a registered owner-gated migration and a public relation',()=>{
  for(const [name,relation] of Object.entries(OWNER_GATED_MARKERS)) {
    assert.ok(Object.hasOwn(manifest.owner_gated,name),name);
    assert.match(relation,/^public\.[a-z0-9_]+$/);
    const table=relation.slice('public.'.length);
    assert.match(fs.readFileSync('migrations/'+name,'utf8'),new RegExp('CREATE TABLE (IF NOT EXISTS )?'+table+'\\b'),name);
  }
});

test('copy state reads the ledger and owner-gated markers through psql',()=>{
  const calls=[];
  const exec=(cmd,args)=>{
    const sql=args.at(-1);calls.push(sql);
    if(sql.includes("to_regclass('public.pack1_applied_migrations')"))return 't\n';
    if(sql.startsWith('SELECT name,sha256,state'))return `0064_report_linked_pick_removal.sql\t${'a'.repeat(64)}\tapplied\n`;
    if(sql.includes("to_regclass('public.draft_run_v7_difficulty_cuts')"))return 't\n';
    throw Error('unexpected '+sql);
  };
  assert.deepEqual(readCopyState('postgresql://example.invalid/db',{exec}),{
    ledger:[{name:'0064_report_linked_pick_removal.sql',sha256:'a'.repeat(64),state:'applied'}],
    installed:['0090_v7_difficulty_quantiles.sql']});
  const noLedger=(cmd,args)=>args.at(-1).includes('to_regclass')?'f\n':'';
  assert.deepEqual(readCopyState('postgresql://example.invalid/db',{exec:noLedger}),{ledger:[],installed:[]});
});

test('CI gates on production copies filter their replay plans',()=>{
  const backend=fs.readFileSync('.github/workflows/backend-gate.yml','utf8');
  assert.match(backend,/node scripts\/ci-migration-plan\.mjs backend-gate-backlog "\$stack_base_sha" "\$HEAD_SHA" \\\n\s+\| node scripts\/ci-pending-migrations\.mjs > "\$RUNNER_TEMP\/pack1-migrations\.txt"/);
  const performance=fs.readFileSync('.github/workflows/practice-performance.yml','utf8');
  assert.match(performance,/node scripts\/ci-migration-plan\.mjs practice-performance \| node scripts\/ci-pending-migrations\.mjs > "\$RUNNER_TEMP\/practice-migrations\.txt"/);
  const script=fs.readFileSync('scripts/practice-performance.mjs','utf8');
  assert.match(script,/const cacheSchema=cached\?pendingMigrations\(/);
});
