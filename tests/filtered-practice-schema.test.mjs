import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('consolidated filtered schema stays on isolated backend CI path only',()=>{
 const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8'));
 const names=['0092_filtered_practice_attributes.sql','0093_filtered_practice_details.sql'];
 for(const name of names){
  assert.ok(manifest.ordered.includes(name));
  assert.deepEqual(Object.entries(manifest.release_paths).filter(([,p])=>p.migrations.includes(name)).map(([k])=>k),['backend-gate-backlog']);
 }
 const schema=fs.readFileSync('migrations/'+names[0],'utf8'),writer=fs.readFileSync('migrations/'+names[1],'utf8');
 assert.match(schema,/CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_facts/);
 assert.match(schema,/CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_cutoffs/);
 assert.doesNotMatch(schema,/CREATE TABLE IF NOT EXISTS draft_run_filter_strength_ranks/);
 assert.match(writer,/pg_advisory_xact_lock/);
 assert.match(writer,/DELETE FROM draft_run_filtered_practice_ready WHERE set_id=selected_set/);
 assert.match(writer,/current_revision IS DISTINCT FROM expected_revision/);
 assert.match(writer,/before_ties\+ties\/2\.0/);
});
