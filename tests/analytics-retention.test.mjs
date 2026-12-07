import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('current retention views use the Pacific product calendar without rewriting migration 0006',()=>{
  const historical=fs.readFileSync('migrations/0006_retention_funnels.sql','utf8');
  const pacific=fs.readFileSync('migrations/0035_pacific_daily_calendar.sql','utf8');
  const canonical=fs.readFileSync('analytics/retention_funnel.sql','utf8');
  assert.match(historical,/America\/New_York/,'historical migration 0006 remains immutable');
  assert.doesNotMatch(pacific,/America\/New_York/);
  assert.match(pacific,/America\/Los_Angeles/g);
  assert.doesNotMatch(canonical,/America\/New_York/);
  assert.match(canonical,/America\/Los_Angeles/);
});


// Migration 0042 is the serving-revision snapshot boundary.
test('release schema verification requires Pacific retention views', () => {
  const source = fs.readFileSync('scripts/verify-neon-schema.mjs', 'utf8');
  assert.ok(source.includes('analytics_retention_cohorts'));
  assert.ok(source.includes('analytics_daily_next_day_retention'));
  assert.ok(source.includes('America/Los_Angeles'));
  assert.ok(source.includes('America/New_York'));
  assert.ok(source.includes('Missing release schema prerequisite'));
  assert.ok(source.includes("registered migrations"));
});

test('the additive isolation migration counts Custom Practice in the career funnel and first encounters',()=>{
 const migration=fs.readFileSync('migrations/0097_custom_practice_measurement_exclusion.sql','utf8');
 assert.match(migration,/CREATE OR REPLACE VIEW analytics_player_career_funnel AS/);
 // Custom Practice is activity: it starts and completes careers like any run.
 assert.match(migration,/'cube_started','custom_practice_started'\)\) first_start_at/);
 assert.doesNotMatch(migration.split('analytics_player_career_funnel AS')[1],/practice_filters/);
 assert.doesNotMatch(migration,/ps\.practice_filters IS NULL/);
 assert.doesNotMatch(migration,/old\.practice_filters IS NULL/);
 assert.match(migration,/WHERE s\.practice_filters IS NULL;/);
 const membership=fs.readFileSync('analytics/membership_funnel.sql','utf8');
 assert.doesNotMatch(membership,/s\.practice_filters IS NULL/);
 assert.match(membership,/s\.practice_filters IS NOT NULL OR s\.environment='powered-cube'/);
 const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8'));
 assert.deepEqual(Object.entries(manifest.release_paths).filter(([,x])=>x.migrations.includes('0097_custom_practice_measurement_exclusion.sql')).map(([key])=>key).sort(),['backend-gate-backlog','launch-distributed','launch-load','secure-auth-release']);
});
