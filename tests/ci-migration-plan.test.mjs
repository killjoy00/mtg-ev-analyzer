import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {migrationPlan} from '../scripts/ci-migration-plan.mjs';
const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json'));
test('CI migrations use the authoritative dependency order, including duplicate prefixes',()=>{
  const full=migrationPlan(manifest,'fresh',{fresh:true});
  const gated=new Set(Object.keys(manifest.owner_gated||{}));
  assert.deepEqual(full,manifest.ordered.filter(name=>!gated.has(name)).map(name=>'migrations/'+name));
  for(const plan of ['backend-gate-backlog','launch-load','launch-distributed']) {
    const selected=migrationPlan(manifest,plan);
    assert.deepEqual(selected,full.filter(path=>manifest.release_paths[plan].migrations.includes(path.slice(11))));
  }
});
test('modified, removed and unregistered migrations fail before database writes',()=>{
  for(const status of ['M','D','R100'])assert.throws(()=>migrationPlan(manifest,'backend-gate-backlog',{changes:[[status,'migrations/0055_creator_event_write_safety.sql']]}),/immutable/);
  assert.throws(()=>migrationPlan(manifest,'backend-gate-backlog',{changes:[['A','migrations/9999_unregistered.sql']]}),/Unregistered/);
  assert.throws(()=>migrationPlan(manifest,'unknown'),/Unknown/);
});

test('merged midseason schedule migration remains in all clone schema plans with no PR migration diff',()=>{
  const migration='migrations/0084_automatic_midseason_schedule.sql';
  for(const plan of ['backend-gate-backlog','launch-load','launch-distributed','secure-auth-release']) {
    const selected=migrationPlan(manifest,plan,{changes:[]});
    const prerequisite=selected.indexOf('migrations/0083_private_patreon_season_receipts.sql');
    assert.ok(prerequisite>=0 && selected.indexOf(migration)>prerequisite,plan);
  }
});

test('owner-gated migrations run only on their own approved release path',()=>{
  const gated=Object.entries(manifest.owner_gated||{});
  assert.ok(gated.some(([name])=>name==='0089_v7_findability_serving_policies.sql'));
  for(const [name,path] of gated) {
    assert.ok(manifest.ordered.includes(name),name);
    assert.ok(!migrationPlan(manifest,'fresh',{fresh:true}).includes('migrations/'+name),name);
    for(const [plan,release] of Object.entries(manifest.release_paths))
      assert.equal(release.migrations.includes(name),plan===path,`${name} must not ride on ${plan}`);
  }
  assert.throws(()=>migrationPlan({...manifest,owner_gated:{'0089_v7_findability_serving_policies.sql':'secure-auth-release'}},'fresh',{fresh:true}),/lacks its release path/);
});

test('an added owner-gated migration brings its whole release path, in order',()=>{
  const manifest={ordered:['0001_a.sql','0002_gate.sql','0003_next.sql'],
    owner_gated:{'0002_gate.sql':'release-x','0003_next.sql':'release-x'},
    release_paths:{'backend-gate-backlog':{migrations:['0001_a.sql']},'release-x':{migrations:['0002_gate.sql','0003_next.sql']}}};
  assert.deepEqual(migrationPlan(manifest,'backend-gate-backlog',{changes:[['A','migrations/0003_next.sql']]}),
    ['migrations/0001_a.sql','migrations/0002_gate.sql','migrations/0003_next.sql']);
  assert.deepEqual(migrationPlan(manifest,'fresh',{fresh:true}),['migrations/0001_a.sql'],'a fresh fixture still holds no gated migration');
});
