import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const NAMES=['0092_filtered_practice_attributes.sql','0093_filtered_practice_details.sql','0094_filtered_practice_matrix.sql','0095_filtered_practice_sessions.sql','0096_filtered_practice_usage_index.sql'];
const read=name=>fs.readFileSync('migrations/'+name,'utf8');
test('filtered Practice schema ships on the production release path and its CI and load fixtures',()=>{
 const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8'));
 const positions=NAMES.map(name=>manifest.ordered.indexOf(name));
 assert.ok(positions.every((p,i)=>p>=0&&(i===0||p>positions[i-1])),'migrations are ordered');
 for(const name of NAMES)assert.deepEqual(Object.entries(manifest.release_paths).filter(([,p])=>p.migrations.includes(name)).map(([k])=>k).sort(),['backend-gate-backlog','launch-distributed','launch-load','secure-auth-release']);
});
test('readiness is tied to the derivation version, layout and every fact writer',()=>{
 const [schema,writer]=NAMES.map(read);
 assert.match(read(NAMES[2]),/CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_matrix\b/);
 for(const table of ['facts','decks','cutoffs','values','ready'])assert.match(schema,new RegExp('CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_'+table+'\\b'));
 assert.match(schema,/layout_sha256 text NOT NULL/);
 assert.match(schema,/pack_color_spells smallint\[\]/);
 assert.match(writer,/pg_advisory_xact_lock/);
 assert.match(writer,/DELETE FROM draft_run_filtered_practice_ready WHERE snapshot_id=snapshot AND set_id=selected_set/);
 assert.match(writer,/current_revision IS DISTINCT FROM expected_revision/);
 assert.match(writer,/before_ties\+ties\/2\.0/);
 assert.match(writer,/do not match the fact schema/);
 assert.match(writer,/processing is incomplete/);
 assert.match(writer,/pack1_filtered_practice_layout\(\)/);
 // Fact and deck writers both drop readiness for the sets they change.
 assert.ok((writer.match(/DELETE FROM draft_run_filtered_practice_ready/g)||[]).length>=3);
});
test('custom sessions are recorded separately and indexed without blocking writes',()=>{
 assert.match(read(NAMES[3]),/ADD COLUMN IF NOT EXISTS practice_filters jsonb/);
 assert.match(read(NAMES[4]),/CREATE INDEX CONCURRENTLY IF NOT EXISTS draft_run_sessions_custom_practice_idx[\s\S]*WHERE practice_filters IS NOT NULL/);
});
