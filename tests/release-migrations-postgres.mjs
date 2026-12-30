// Runs only against the guarded, disposable local PostgreSQL fixture.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import assert from 'node:assert/strict';
import {fixturePool} from './support/postgres-fixture.mjs';
import {verifyLabQueue} from './support/lab-postgres-contract.mjs';
import {applyReleaseMigrations as applyReleaseMigrationsCore,runNontransactionalPsql} from '../scripts/apply-release-migrations.mjs';
import {verifyBaselineSchema} from '../scripts/migration-schema.mjs';
import {V7_DECLARED} from './support/v7-rollout-fixture.mjs';
import {restorePreV7Schema,reapplyV7Migration} from './support/v7-staged-schema.mjs';
// Mirror the production guarded migration executor: concurrent indexes must
// be built by a separate psql session outside the ledger transaction. This
// runs only against fixturePool's guarded local disposable PostgreSQL URL.
const applyReleaseMigrations=(client,options={})=>applyReleaseMigrationsCore(client,{
  runNontransactional:file=>runNontransactionalPsql(file,{databaseUrl:process.env.PACK1_TEST_DATABASE_URL}),
  ...options,
});
const pool=fixturePool(),client=await pool.connect();
const baseline=JSON.parse(fs.readFileSync('migrations/baseline.json'));
const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json'));
const root=fs.mkdtempSync(path.join(os.tmpdir(),'migration-ledger-'));
fs.cpSync('migrations',root+'/migrations',{recursive:true});
const q=(...a)=>client.query(...a);
const state=async()=>JSON.stringify((await q(`SELECT revision,
 (SELECT count(*) FROM draft_run_readiness_jobs) jobs,
 (SELECT count(*) FROM draft_run_serving_snapshots) snapshots,
 (SELECT md5(coalesce(string_agg(to_jsonb(s)::text,'' ORDER BY s.id),'')) FROM draft_run_sessions s) runs,
 (SELECT md5(coalesce(string_agg(to_jsonb(s)::text,'' ORDER BY s.day,s.environment),'')) FROM draft_run_schedules s) dailies,
 (SELECT md5(coalesce(string_agg(to_jsonb(s)::text,'' ORDER BY s.id),'')) FROM game_results s) scores,
 (SELECT md5(coalesce(string_agg(to_jsonb(s)::text,'' ORDER BY s.id),'')) FROM draft_run_shares s) shares
 FROM draft_run_serving_revision`)).rows);
// 0113 widens two baseline environment checks; restore the reviewed ones.
const restoreBaselineEnvironments=async()=>{
 for(const table of ['draft_run_sessions','draft_run_schedules'])
  await q(`ALTER TABLE ${table} DROP CONSTRAINT ${table}_environment_check, ADD CONSTRAINT ${table}_environment_check CHECK(environment IN ('mixed','powered-cube','latest'))`);
};
const revision=async()=>BigInt((await q('SELECT revision FROM draft_run_serving_revision')).rows[0].revision);
try {
 // Retain a legacy stored replay of a completed fixture run, so preservation
 // cannot pass vacuously against an empty shares table.
 await q(`INSERT INTO draft_run_shares(id,session_id,display_name,score,puzzle_ids)
   SELECT 'dddddddddddddddddddddddd',id,'Fixture replay',score,puzzle_ids
   FROM draft_run_sessions WHERE score IS NOT NULL ORDER BY id LIMIT 1
   ON CONFLICT(session_id) DO NOTHING`);
 const histories=(await q(`SELECT
   EXISTS(SELECT 1 FROM draft_run_sessions) runs,
   EXISTS(SELECT 1 FROM draft_run_schedules) dailies,
   EXISTS(SELECT 1 FROM game_results) scores,
   EXISTS(SELECT 1 FROM draft_run_shares) replays`)).rows[0];
 assert.ok(Object.values(histories).every(Boolean),'All preserved history fixtures must be populated');
 // In the declared v7 rollout state the fixture also holds the owner-gated 0089,
 // which production applies only after its ledger exists. Return to the schema
 // just before 0089 for the first-ledger test; 0089 is applied again below.
 if(V7_DECLARED) {
   const restored=await restorePreV7Schema(q);
   assert.ok(restored.includes('function:pack1_build_serving_snapshot(text,text,text)'),'The declared fixture held 0089 and is returned to the schema before it');
 }
 // 0097 replaces two baseline reporting views. The first-ledger contract
 // deliberately verifies the OLD reviewed baseline, not the post-feature
 // fixture. Prove the actual verifier detects these exact view changes,
 // restore their immutable migration definitions; the release runner then applies 0097.
 // No production baseline fingerprint is edited or relaxed.
 const reviewedViewNames=['analytics_player_career_funnel','draft_run_measurements'];
 const viewEvidence=async()=>(await q("SELECT c.relname,pg_get_viewdef(c.oid) definition FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='v' AND c.relname=ANY($1::text[]) ORDER BY c.relname",[reviewedViewNames])).rows;
 const installedCustomViews=await viewEvidence();
 assert.equal(installedCustomViews.length,2);
 assert.ok(installedCustomViews.find(row=>row.relname==='draft_run_measurements').definition.includes('practice_filters'));
 assert.ok(installedCustomViews.find(row=>row.relname==='analytics_player_career_funnel').definition.includes('custom_practice_started'));
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Migration baseline schema mismatch:.*view:analytics_player_career_funnel.*view:draft_run_measurements/);
 const retention=fs.readFileSync('migrations/0006_retention_funnels.sql','utf8').split('-- statement')[0];
 const historicalMeasurement=fs.readFileSync('migrations/0014_eight_pick_runs.sql','utf8').split('CREATE OR REPLACE VIEW draft_run_measurements AS')[1].split('-- Auditable release-date')[0];
 await q(retention);
 await q('CREATE OR REPLACE VIEW draft_run_measurements AS'+historicalMeasurement);
 assert.ok((await viewEvidence()).every(row=>!row.definition.includes('practice_filters')&&!row.definition.includes('custom_practice_started')));
 // 0113 admits the Flashback Daily after the frozen baseline. Prove the
 // verifier rejects the widened environment checks, then restore the reviewed
 // three-environment constraints; the release runner must reapply 0113.
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Migration baseline schema mismatch:.*constraint:draft_run_schedules\.draft_run_schedules_environment_check.*constraint:draft_run_sessions\.draft_run_sessions_environment_check/);
 await restoreBaselineEnvironments();
 // prepare-test-database applies the complete current manifest before this
 // suite. Recreate the frozen production baseline for the first-ledger test:
 // 0074's known new trigger must be absent until the release runner installs it.
 // Prove the real baseline verifier rejects it before changing the fixture.
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_results_on_deletion/);
 await q('DROP TRIGGER pack1_results_on_deletion ON account_deletion_operations');
 await q('DROP TRIGGER pack1_patreon_weekly_on_deletion ON account_deletion_operations');
 // 0099 adds native recap pending-deletion capture after the frozen baseline.
 // Check the guard rejects it, then remove only this later fixture trigger.
 const nativeTriggerEvidence=async()=>(await q("SELECT pg_get_triggerdef(t.oid) definition,t.tgenabled,pg_get_functiondef(t.tgfoid) function_definition FROM pg_trigger t WHERE t.tgrelid='public.account_deletion_operations'::regclass AND t.tgname='pack1_patreon_weekly_native_on_deletion' AND NOT t.tgisinternal")).rows;
 const installedNativeGuard=await nativeTriggerEvidence();
 assert.equal(installedNativeGuard.length,1);
 assert.equal(installedNativeGuard[0].tgenabled,'O');
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_patreon_weekly_native_on_deletion/);
 await q('DROP TRIGGER pack1_patreon_weekly_native_on_deletion ON account_deletion_operations');
 assert.deepEqual(await nativeTriggerEvidence(),[]);
 await q('DROP TRIGGER pack1_patreon_season_on_deletion ON account_deletion_operations');
 // Recreate the original baseline, then prove 0085 restores this new trigger.
 await q('DROP TRIGGER pack1_lab_task_immutable ON pack1_lab_task_jobs');
 // 0088 is also newer than the immutable 0066 baseline. Prove the guard
 // rejects this extra trigger, then remove only this post-baseline fixture
 // object. The real reviewed release must recreate it and record 0088.
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_sponsorship_campaign_write_lock/);
 await q('DROP TRIGGER pack1_sponsorship_campaign_write_lock ON public.pack1_sponsorship_campaigns');
 // 0114 adds the Flashback calendar write guard after the frozen baseline.
 // Prove the guard rejects it, then remove only this trigger; the reviewed
 // release must recreate it and record 0114.
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_flashback_event_write_lock/);
 await q('DROP TRIGGER pack1_flashback_event_write_lock ON public.pack1_flashback_events');
 // The fixture includes 0111; restore exactly the pre-0111 campaign schema
 // before replaying the reviewed release. Do not loosen production admission.
 await q(`ALTER TABLE public.pack1_sponsorship_campaigns
   DROP CONSTRAINT pack1_sponsorship_inventory_v2,
   DROP CONSTRAINT pack1_presenting_sponsorship_scope,
   DROP CONSTRAINT pack1_sponsorship_presenting_home_exclusive,
   DROP CONSTRAINT pack1_sponsorship_leaderboard_exclusive,
   DROP COLUMN presentation,
   ADD CONSTRAINT pack1_sponsorship_campaigns_inventory_check CHECK(
    cardinality(inventory) BETWEEN 1 AND 7 AND array_ndims(inventory)=1
    AND array_position(inventory,NULL) IS NULL
    AND inventory <@ ARRAY['home_banner','format_home:mixed','daily_result:mixed','format_home:powered-cube','daily_result:powered-cube','format_home:latest','daily_result:latest']::text[])`);

 // 0087 is a post-baseline migration, not part of the frozen production
 // baseline. The all-migrations fixture already installed its trigger.
 // Prove the verifier rejects that exact extra trigger, then recreate the
 // baseline state for the reviewed executor. Do not loosen baseline checks.
 const mergeTriggerEvidence=async()=>(await q(`SELECT pg_get_triggerdef(t.oid) definition,t.tgenabled,
   pg_get_functiondef(t.tgfoid) function_definition FROM pg_trigger t
   WHERE t.tgrelid='public.draft_run_sessions'::regclass AND t.tgname='draft_run_merged_result_attribution' AND NOT t.tgisinternal`)).rows;
 const installedMergeGuard=await mergeTriggerEvidence();
 assert.equal(installedMergeGuard.length,1);
 assert.equal(installedMergeGuard[0].tgenabled,'O');
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*draft_run_merged_result_attribution/);
 await q('DROP TRIGGER draft_run_merged_result_attribution ON draft_run_sessions');
 assert.deepEqual(await mergeTriggerEvidence(),[]);
 // 0103 is later than the frozen production baseline. Prove the extra
 // trigger is rejected and restore it through the reviewed ledger.
 const seasonTransportEvidence=async()=>(await q("SELECT pg_get_triggerdef(t.oid) definition,t.tgenabled,pg_get_functiondef(t.tgfoid) function_definition FROM pg_trigger t WHERE t.tgrelid='public.patreon_season_runs'::regclass AND t.tgname='pack1_patreon_season_transport_guard' AND NOT t.tgisinternal")).rows;
 const installedSeasonTransport=await seasonTransportEvidence();
 assert.equal(installedSeasonTransport.length,1);
 assert.equal(installedSeasonTransport[0].tgenabled,'O');
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_patreon_season_transport_guard/);
 await q('DROP TRIGGER pack1_patreon_season_transport_guard ON patreon_season_runs');
 assert.deepEqual(await seasonTransportEvidence(),[]);
 // 0106 is intentionally outside the immutable production baseline.
 // Prove the verifier rejects the exact new guard and only then remove
 // this later fixture trigger. The reviewed ledger must reinstall it.
 const pickTriggerEvidence=async()=>(await q("SELECT pg_get_triggerdef(t.oid) definition,t.tgenabled,pg_get_functiondef(t.tgfoid) function_definition FROM pg_trigger t WHERE t.tgrelid='public.patreon_native_pick_runs'::regclass AND t.tgname='pack1_patreon_pick_native_immutable' AND NOT t.tgisinternal")).rows;
 const installedPickGuard=await pickTriggerEvidence();
 assert.equal(installedPickGuard.length,1);
 assert.equal(installedPickGuard[0].tgenabled,'O');
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_patreon_pick_native_immutable/);
 await q('DROP TRIGGER pack1_patreon_pick_native_immutable ON patreon_native_pick_runs');
 assert.deepEqual(await pickTriggerEvidence(),[]);
 // Restore the exact pre-0109 fixture state, and require reviewed replay
 // to recreate all three guards. No production baseline is relaxed.
 const draftFenceEvidence=async()=>(await q("SELECT c.relname,pg_get_triggerdef(t.oid) definition,t.tgenabled,pg_get_functiondef(t.tgfoid) function_definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND t.tgname='pack1_patreon_editorial_review_fence' AND NOT t.tgisinternal ORDER BY c.relname")).rows;
 const installedDraftFence=await draftFenceEvidence();
 assert.equal(installedDraftFence.length,3);
 assert.ok(installedDraftFence.every(r=>r.tgenabled==='O'));
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_patreon_editorial_review_fence/);
 for(const table of ['patreon_native_pick_runs','patreon_season_runs','patreon_weekly_native_runs'])await q('DROP TRIGGER pack1_patreon_editorial_review_fence ON '+table);
 assert.deepEqual(await draftFenceEvidence(),[]);
 const scheduleFenceEvidence=async()=>(await q("SELECT c.relname,pg_get_triggerdef(t.oid) definition,t.tgenabled,pg_get_functiondef(t.tgfoid) function_definition FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND t.tgname='pack1_patreon_editorial_schedule_fence' AND NOT t.tgisinternal ORDER BY c.relname")).rows;
 const installedScheduleFence=await scheduleFenceEvidence();
 assert.equal(installedScheduleFence.length,3);
 assert.ok(installedScheduleFence.every(r=>r.tgenabled==='O'));
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*pack1_patreon_editorial_schedule_fence/);
 for(const table of ['patreon_native_pick_runs','patreon_season_runs','patreon_weekly_native_runs'])await q('DROP TRIGGER pack1_patreon_editorial_schedule_fence ON '+table);
 assert.deepEqual(await scheduleFenceEvidence(),[]);
 assert.equal(await verifyBaselineSchema(q,baseline.schema),true,'Frozen baseline passes only after removing reviewed post-baseline fixture triggers');
 const before=await state();
 const first=await applyReleaseMigrations(client,{baseline});
 // Every release migration after the frozen baseline executes once.
 const afterBaseline=manifest.release_paths['secure-auth-release'].migrations.filter(m=>!Object.hasOwn(baseline.migrations,m));
 assert.deepEqual(afterBaseline,['0067_restore_serving_invalidation.sql','0068_puzzle_selection_features.sql','0069_v6_colour_components.sql','0070_v6_bridge_baseline_membership.sql','0071_habits_completed_covering_index.sql','0072_admin_trends_completed_covering_index.sql','0073_habits_acquisition_first_touch_idx.sql','0074_results_privacy_controls.sql','0075_results_privacy_launch.sql','0076_results_email_delivery.sql','0077_clear_easy_features.sql','0078_separate_news_email_consent.sql','0079_results_news_audience_guard.sql','0080_public_standings_eligibility.sql','0081_private_patreon_weekly_receipts.sql','0082_weekly_publisher_pairing.sql','0083_private_patreon_season_receipts.sql','0084_automatic_midseason_schedule.sql','0085_pack_one_lab.sql','0086_google_play_subscriptions.sql','0087_platform_attribution.sql','0088_sponsorship_campaigns.sql','0091_v7_rating_serving_lookup.sql','0092_filtered_practice_attributes.sql','0093_filtered_practice_details.sql','0094_filtered_practice_matrix.sql','0095_filtered_practice_sessions.sql','0096_filtered_practice_usage_index.sql','0097_custom_practice_measurement_exclusion.sql','0098_player_daily_predictions.sql','0099_weekly_native_publication.sql','0100_weekly_native_recovery.sql','0103_native_season_results.sql','0108_native_patreon_additional_formats.sql','0109_patreon_editorial_review.sql','0110_patreon_editorial_operations.sql','0111_presenting_sponsorship.sql','0112_sponsorship_social_scope.sql','0113_flashback_daily.sql','0114_flashback_events.sql','0115_patreon_weekly_unregistered_retry.sql','0116_flashback_standings.sql','0117_short_campaigns.sql']);
 assert.equal(first.applied,afterBaseline.length);
 // Custom Practice ships through the reviewed release runner, not a side path.
 assert.deepEqual((await q("SELECT name,state,method FROM public.pack1_applied_migrations WHERE name ~ '^009[2-7]_' ORDER BY name")).rows.map(r=>[r.name,r.state,r.method]),afterBaseline.filter(m=>/^009[2-7]_/.test(m)).map(m=>[m,'applied','executed']));
 assert.deepEqual(await viewEvidence(),installedCustomViews,'The release runner installs the Custom Practice reporting views');
 assert.deepEqual(await mergeTriggerEvidence(),installedMergeGuard,'Reviewed 0087 restores the exact enabled merge trigger and function');
 assert.deepEqual(await nativeTriggerEvidence(),installedNativeGuard,'Reviewed 0099 restores the exact enabled native publication deletion trigger and function');
 assert.deepEqual(await seasonTransportEvidence(),installedSeasonTransport,'Reviewed 0103 and 0106 restores the exact enabled transport fence');
 assert.deepEqual(await pickTriggerEvidence(),installedPickGuard,'Reviewed 0106 restores the exact enabled native Pick immutable guard');
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0108_native_patreon_additional_formats.sql'")).rows,[{state:'applied',method:'executed'}]);
 assert.deepEqual(await draftFenceEvidence(),installedDraftFence,'Reviewed 0109 restores all exact enabled draft-only guards');
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0109_patreon_editorial_review.sql'")).rows,[{state:'applied',method:'executed'}]);
 assert.equal((await q('SELECT enabled_from FROM patreon_editorial_review_config WHERE singleton')).rows[0].enabled_from,null,'Draft-only activation is dormant after migration');
 assert.deepEqual(await scheduleFenceEvidence(),installedScheduleFence,'0110 restores exact reservation fences');
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0110_patreon_editorial_operations.sql'")).rows,[{state:'applied',method:'executed'}]);
 assert.equal((await q('SELECT count(*)::int AS n FROM patreon_editorial_schedule WHERE NOT paused AND resume_after IS NULL')).rows[0].n,4);
 // A disposable fixture transaction exercises actual PostgreSQL skip and
 // pause fences; rollback leaves the original dormant policy intact.
 await q('BEGIN');
 try{
  await q("UPDATE patreon_editorial_review_config SET enabled_from=current_date-1 WHERE singleton");
  const allowed=async(kind,key,date)=>(await q('SELECT pack1_patreon_editorial_allowed($1,$2,$3::date) ok',[kind,key,date])).rows[0].ok;
  const skip=async(kind,key,date)=>(await q('SELECT pack1_patreon_editorial_skip($1,$2,$3::date) ok',[kind,key,date])).rows[0].ok;
  const week='2099-01-04',following='2099-01-11',pick='2099-01-07',h='a'.repeat(64);
  const claim=key=>q("INSERT INTO patreon_weekly_native_runs(week_end,title,state,text_manifest,body_sha256,manifest_sha256,media_manifest,snapshot_ticket_sha256) VALUES($1::date,'Fixture recap','claimed','[{}]'::jsonb,$2,$2,'[{}]'::jsonb,$2)",[key,h]);
  const refused=async fn=>{await q('SAVEPOINT schedule_refusal');try{await assert.rejects(fn,/PATREON_EDITION_PAUSED_OR_SKIPPED/);}finally{await q('ROLLBACK TO SAVEPOINT schedule_refusal');await q('RELEASE SAVEPOINT schedule_refusal');}};
  assert.equal(await allowed('weekly',week,'2099-01-05'),true);
  assert.equal(await skip('weekly',week,'2099-01-05'),true);
  assert.equal(await skip('weekly',week,'2099-01-05'),true);
  assert.equal(await allowed('weekly',week,'2099-01-05'),false);
  assert.equal(await allowed('weekly',following,'2099-01-12'),true);
  await refused(()=>claim(week));
  await claim(following);
  assert.equal(await skip('weekly',following,'2099-01-12'),false,'Reserved receipt may not be skipped');
  assert.equal((await q('SELECT state FROM patreon_weekly_native_runs WHERE week_end=$1::date',[following])).rows[0].state,'claimed');
  await q("UPDATE patreon_editorial_schedule SET paused=true WHERE kind='pick-of-week'");
  await refused(()=>q("INSERT INTO patreon_native_pick_runs(publication_day,edition_sha256,feed,title,state,text_manifest,media_manifest,body_sha256,manifest_sha256,snapshot_ticket_sha256) VALUES($1,$2,'{}','Pack One Pick of the Week','claimed','[{},{},{}]','[{}]',$2,$2,$2)",[pick,h]));
  await q("UPDATE patreon_editorial_schedule SET paused=false,resume_after='2099-01-07' WHERE kind='pick-of-week'");
  assert.equal(await allowed('pick-of-week',pick,pick),false,'Resume cannot backfill the interrupted date');
  assert.equal(await allowed('pick-of-week','2099-01-14','2099-01-14'),true);
  assert.equal(await skip('season-results','pack-one-season:results:fixture',null),true);
  assert.equal(await allowed('season-results','pack-one-season:results:fixture','2099-02-01'),false,'Unknown successor date still honors the exact season skip');
  assert.equal(await allowed('midseason-guide','pack-one-season:guide:fixture','2099-02-01'),true);
  // Same-day retry is one-shot, preserves the failed receipt and never
  // releases a later-stage, registered, privacy-blocked or recent attempt.
  const retryWeek='2099-01-11',hash='b'.repeat(64);
  assert.equal((await q("SELECT pack1_patreon_weekly_retry_window('2026-12-13','2026-12-14T18:00:00Z') ok")).rows[0].ok,true);
  for(const stamp of ['2026-12-14T17:59:59Z','2026-12-15T18:00:00Z','2026-12-21T18:00:00Z'])
   assert.equal((await q("SELECT pack1_patreon_weekly_retry_window('2026-12-13',$1::timestamptz) ok",[stamp])).rows[0].ok,false);
  // Override only the pure clock predicate inside this rolled-back fixture;
  // the deployed mutation always consults its own real clock.
  await q("CREATE OR REPLACE FUNCTION pack1_patreon_weekly_retry_window(p_week date,p_now timestamptz) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $fixture$ SELECT p_week='2099-01-11'::date $fixture$");
  await q("UPDATE patreon_weekly_native_config SET enabled=true WHERE singleton");
  const retry=async(h=hash)=>(await q("SELECT pack1_patreon_weekly_retry_unregistered($1::date,$2) ok",[retryWeek,h])).rows[0].ok;
  await q("UPDATE patreon_weekly_native_runs SET state='review',last_status='review-before-confirm-create',admitted_at=clock_timestamp(),snapshot_ticket_sha256=$2 WHERE week_end=$1::date",[retryWeek,hash]);
  assert.equal(await retry(),false,'old encrypted ticket must expire first');
  await q("UPDATE patreon_weekly_native_runs SET claimed_at=clock_timestamp()-interval '21 minutes' WHERE week_end=$1::date",[retryWeek]);
  assert.equal(await retry(h),false,'wrong receipt hash');
  await q("UPDATE patreon_weekly_native_runs SET last_status='review-before-confirm-text' WHERE week_end=$1::date",[retryWeek]);
  assert.equal(await retry(),false,'later-stage failures never qualify');
  await q("UPDATE patreon_weekly_native_runs SET last_status='review-before-confirm-create' WHERE week_end=$1::date",[retryWeek]);
  await q("INSERT INTO patreon_weekly_native_pending_names(week_end,name_to_remove,deletion_requested_at) VALUES($1::date,'Synthetic deletion hold',clock_timestamp())",[retryWeek]);
  assert.equal(await retry(),false,'deletion evidence stays intact');
  await q("DELETE FROM patreon_weekly_native_pending_names WHERE week_end=$1::date",[retryWeek]);
  await q("INSERT INTO patreon_editorial_drafts(edition_key,kind,receipt_key,title,draft_id,ticket_sha256,body_sha256,manifest_sha256) VALUES('weekly:'||$1,'weekly',$1,'Fixture recap','123456789',$2,$2,$2)",[retryWeek,hash]);
  assert.equal(await retry(),false,'a registered draft blocks retirement');
  await q("DELETE FROM patreon_editorial_drafts WHERE edition_key='weekly:'||$1",[retryWeek]);
  await q("UPDATE patreon_editorial_schedule SET paused=true WHERE kind='weekly'");
  assert.equal(await retry(),false,'schedule pause blocks retirement');
  await q("UPDATE patreon_editorial_schedule SET paused=false WHERE kind='weekly'");
  assert.equal(await retry(),true);
  assert.equal((await q("SELECT count(*)::int n FROM patreon_weekly_native_runs WHERE week_end=$1::date",[retryWeek])).rows[0].n,0);
  const retired=(await q("SELECT receipt->>'last_status' stage,cleanup_attested FROM patreon_weekly_native_retired_attempts WHERE week_end=$1::date AND snapshot_ticket_sha256=$2",[retryWeek,hash])).rows;
  assert.deepEqual(retired,[{stage:'review-before-confirm-create',cleanup_attested:true}]);
  await claim(retryWeek);
  await q("UPDATE patreon_weekly_native_runs SET state='review',last_status='review-before-confirm-create',admitted_at=clock_timestamp(),claimed_at=clock_timestamp()-interval '21 minutes' WHERE week_end=$1::date",[retryWeek]);
  assert.equal(await retry(h),false,'no second retirement even for a new receipt');
 }finally{await q('ROLLBACK');}
 assert.equal((await q('SELECT native_guides_enabled_from FROM patreon_season_config WHERE singleton')).rows[0].native_guides_enabled_from,null,'New native guide cutover remains dormant');
 assert.equal((await q("SELECT to_regclass('public.patreon_native_pick_runs') IS NOT NULL AND to_regprocedure('public.pack1_patreon_guide_native_confirm(text)') IS NOT NULL AS ok")).rows[0].ok,true);
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0099_weekly_native_publication.sql'")).rows,[{state:'applied',method:'executed'}]);
 assert.equal((await q('SELECT enabled FROM patreon_weekly_native_config WHERE singleton')).rows[0].enabled,false,'Native recaps remain disabled after migration');
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0100_weekly_native_recovery.sql'")).rows,[{state:'applied',method:'executed'}]);
 assert.equal((await q("SELECT to_regprocedure('pack1_patreon_weekly_native_rearm(date,text)') IS NOT NULL ok")).rows[0].ok,true);
 // This is the reviewed release path, not just the dev schema replay. Verify
 // every Play persistence boundary is present after the real release runner.
 const playSchema=(await q(`SELECT
   to_regclass('google_play_account_refs') IS NOT NULL refs,
   to_regclass('google_play_subscription_entitlements') IS NOT NULL subscriptions,
   to_regclass('google_play_reconcile_queue') IS NOT NULL queue,
   to_regclass('google_play_retired_refs') IS NOT NULL retired_refs,
   to_regclass('google_play_retired_tokens') IS NOT NULL retired_tokens,
   to_regclass('google_play_voided_orders') IS NOT NULL voided_orders,
   to_regclass('google_play_voided_cursor') IS NOT NULL voided_cursor,
   to_regprocedure('pack1_apply_google_play_subscription_state(uuid,text,text,text,text,text,text,timestamp with time zone,timestamp with time zone,boolean,boolean,bigint,timestamp with time zone,boolean)') IS NOT NULL apply_state,
   to_regprocedure('pack1_deny_google_play_subscription_state(uuid,text,text,text,text,bigint,timestamp with time zone,boolean)') IS NOT NULL deny_state,
   to_regprocedure('pack1_apply_google_play_resubscription(uuid,text,text,text,text,text,timestamp with time zone,timestamp with time zone,boolean,bigint,timestamp with time zone,text,text)') IS NOT NULL recover,
   to_regprocedure('pack1_retire_google_play_account(uuid)') IS NOT NULL retire,
   to_regprocedure('pack1_claim_google_play_ack(uuid,text)') IS NOT NULL claim_ack,
   to_regprocedure('pack1_claim_google_play_reconciliation(uuid)') IS NOT NULL claim_reconcile,
   to_regprocedure('pack1_record_google_play_voided_order(text,text)') IS NOT NULL voided_record`)).rows[0];
 assert.ok(Object.values(playSchema).every(Boolean),'Reviewed release installs the Play billing schema');
 assert.equal((await q("SELECT count(*)::int n FROM google_play_voided_cursor WHERE singleton AND last_complete_ms IS NULL")).rows[0].n,1);

 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_lab_task_immutable' AND tgrelid='public.pack1_lab_task_jobs'::regclass AND tgenabled='O'")).rows[0].n,1,'Reviewed release restores the Lab task immutability guard');
 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_sponsorship_campaign_write_lock' AND tgrelid='public.pack1_sponsorship_campaigns'::regclass AND tgenabled='O' AND NOT tgisinternal AND tgtype=30 AND tgfoid=to_regprocedure('public.pack1_lock_sponsorship_campaign_write()')")).rows[0].n,1,'Reviewed release restores the campaign serialization guard');
 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_flashback_event_write_lock' AND tgrelid='public.pack1_flashback_events'::regclass AND tgenabled='O' AND NOT tgisinternal")).rows[0].n,1,'Reviewed release restores the Flashback calendar write guard');
 assert.deepEqual((await q("SELECT set_id,starts_on::text,ends_on::text FROM public.pack1_flashback_events ORDER BY starts_on")).rows.map(r=>[r.set_id,r.starts_on,r.ends_on]),[['tla','2027-01-05','2027-01-11'],['dsk','2027-01-12','2027-01-18'],['lci','2027-01-19','2027-01-25'],['fin','2027-01-26','2027-02-01']],'0114 seeds the owner-approved January events exactly once');
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0088_sponsorship_campaigns.sql'")).rows,[{state:'applied',method:'executed'}],'0088 is executed, not grandfathered into the baseline');
 assert.equal((await q("SELECT count(*)::int n FROM pg_constraint WHERE conrelid='public.pack1_sponsorship_campaigns'::regclass AND contype='x'")).rows[0].n,9);
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0111_presenting_sponsorship.sql'")).rows,[{state:'applied',method:'executed'}]);
 // 0091 builds the v7 rating lookup only where v7's findability column exists.
 const v7Ratings=(await q("SELECT count(*)::int n FROM information_schema.columns WHERE table_schema='public' AND table_name='draft_run_puzzle_ratings' AND column_name='findability'")).rows[0].n===1;
 assert.equal((await q("SELECT count(*)::int n FROM pg_indexes WHERE schemaname='public' AND indexname='draft_run_rating_v7_serving_lookup_idx' AND indexdef LIKE '%INCLUDE (band, rating, top_two_ratio, target_support_ratio, findability)%' AND indexdef LIKE '%gameplay-risk-v1%'")).rows[0].n,v7Ratings?1:0,'Reviewed release builds the v7 rating lookup exactly when v7 ratings exist');
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0091_v7_rating_serving_lookup.sql'")).rows,[{state:'applied',method:'executed'}]);
 // 0098 is additive and replay-safe on the all-migrations fixture.
 assert.deepEqual((await q("SELECT state,method FROM public.pack1_applied_migrations WHERE name='0098_player_daily_predictions.sql'")).rows,[{state:'applied',method:'executed'}]);
 const playerDailySchema=(await q(`SELECT
   to_regclass('draft_run_player_daily_batches') IS NOT NULL batches,
   to_regclass('draft_run_player_daily_predictions') IS NOT NULL predictions,
   to_regclass('player_daily_prediction_draw_idx') IS NOT NULL draw_index,
   EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.draft_run_schedules'::regclass AND conname='draft_run_schedules_player_selection_check' AND convalidated) receipt_check`)).rows[0];
 assert.ok(Object.values(playerDailySchema).every(Boolean),'Reviewed release installs the player Daily cache schema and validated receipt check');
 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname LIKE 'player_daily_%' AND tgenabled='O'")).rows[0].n,6,'Reviewed release installs all Daily input invalidation triggers');
 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_results_on_deletion' AND tgenabled='O'")).rows[0].n,1,'Reviewed release restores the deletion publication-removal guard');
 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_patreon_weekly_on_deletion' AND tgenabled='O'")).rows[0].n,1,'Reviewed release restores pending Patreon deletion capture');
 assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_patreon_season_on_deletion' AND tgenabled='O'")).rows[0].n,1,'Reviewed release restores season pending deletion capture');
 assert.deepEqual(await applyReleaseMigrations(client,{baseline}),{applied:0,skipped:manifest.release_paths['secure-auth-release'].migrations.length});
 assert.equal(await state(),before,'Actual release plan must preserve serving/readiness and historical results');
 // Reproduce the isolated backend gate's replay on an already migrated DB.
 // Run the same prelude and immutable migration atomically; the original
 // guard must still be present and the full queue contract below must pass.
 await q('BEGIN');
 try {
   await q(fs.readFileSync('scripts/ci-lab-replay-prelude.sql','utf8'));
   await q(fs.readFileSync('migrations/0085_pack_one_lab.sql','utf8'));
   assert.equal((await q("SELECT count(*)::int n FROM pg_trigger WHERE tgname='pack1_lab_task_immutable' AND tgrelid='public.pack1_lab_task_jobs'::regclass AND tgenabled='O'")).rows[0].n,1);
   await q('COMMIT');
 } catch(error) {await q('ROLLBACK');throw error;}
 assert.equal(await state(),before,'CI replay preserves history and readiness');
 await verifyLabQueue(client);
 assert.equal(await state(),before,'Lab contract rolls back all fixture changes');
 // Two independent sessions are serialized by the ledger advisory lock.
 const other=await pool.connect();
 try {const result=await Promise.all([applyReleaseMigrations(client,{baseline}),applyReleaseMigrations(other,{baseline})]);assert.ok(result.every(r=>r.applied===0));}finally{other.release();}
 // The baseline rejects obsolete/unknown triggers before recording application.
 await q('BEGIN');
 // 0097's reviewed views are post-baseline; restore the baseline definitions
 // inside this rolled-back transaction so only the trigger check is exercised.
 await q(retention);await q('CREATE OR REPLACE VIEW draft_run_measurements AS'+historicalMeasurement);
 await restoreBaselineEnvironments();
 await q('DROP TRIGGER pack1_results_on_deletion ON account_deletion_operations');
 await q("CREATE TRIGGER obsolete_replay AFTER UPDATE ON draft_run_environment_policy FOR EACH STATEMENT EXECUTE FUNCTION pack1_invalidate_serving_inputs()");
 await assert.rejects(verifyBaselineSchema(q,baseline.schema),/Unreviewed baseline triggers:.*obsolete_replay/);
 await q('ROLLBACK');
 const victim=(await q('SELECT p.* FROM draft_run_verified_puzzles p JOIN draft_run_serving_inventory i USING(puzzle_id) ORDER BY p.puzzle_id LIMIT 1')).rows[0];
 assert.ok(victim);
 const invalidates=async(action)=>{await q('BEGIN');try{const old=await revision();await action();assert.ok(await revision()>old);}finally{await q('ROLLBACK');}};
 await invalidates(()=>q("UPDATE draft_run_environment_policy SET status='Paused' WHERE set_id=$1",[victim.set_id]));
 await invalidates(()=>q("INSERT INTO corpus_source_exclusions(set_id,corpus_version,source_draft_hash,reason,evidence) VALUES($1,$2,$3,'fixture','{}')",[victim.set_id,victim.corpus_version,victim.source_draft_hash]));
 await invalidates(()=>q("UPDATE draft_run_verified_puzzles SET interesting=false WHERE puzzle_id=$1",[victim.puzzle_id]));
 await invalidates(()=>q("UPDATE draft_run_puzzle_ratings SET rating=CASE WHEN rating=100 THEN 99 ELSE rating+1 END WHERE puzzle_id=$1",[victim.puzzle_id]));
 // A transaction deliberately coalesces multiple input edits into one bump.
 // Prepare the paused fixture in a separate committed transaction, then test a
 // genuine activation. All mutations are confined to this disposable database.
 await q("UPDATE draft_run_environment_policy SET status='Paused' WHERE set_id=$1",[victim.set_id]);
 try {await invalidates(()=>q("UPDATE draft_run_environment_policy SET status='Live' WHERE set_id=$1",[victim.set_id]));}
 finally {await q("UPDATE draft_run_environment_policy SET status='Live' WHERE set_id=$1",[victim.set_id]);}
 await invalidates(async()=>{
   const p=victim.payload;
   const report=(await q(`INSERT INTO draft_run_decision_reports(puzzle_id,set_id,pick_number,round_number,selected_card_id,selected_card_name,reason,environment,corpus_version,scoring_version,client_platform)
    VALUES($1,$2,$3,1,$4,$5,'uninteresting','mixed',$6,'fixture','web') RETURNING id`,[victim.puzzle_id,victim.set_id,victim.pick_number,p.candidates[0].id,p.candidates[0].name,victim.corpus_version])).rows[0].id;
   await q("SELECT pack1_moderate_reported_pick($1,true,0,'fixture','22222222-2222-4222-8222-222222222222')",[report]);
   const removed=await revision();
   await q("SELECT pack1_moderate_reported_pick($1,false,1,'fixture','22222222-2222-4222-8222-222222222222')",[report]);
   assert.equal(await revision(),removed,'Removal and restoration in one transaction coalesce');
 });
 const add=(name,sql)=>{fs.writeFileSync(root+'/migrations/'+name,sql);return {...manifest,ordered:[...manifest.ordered,name],release_paths:{'secure-auth-release':{migrations:[...manifest.release_paths['secure-auth-release'].migrations,name]}}};};
 const failed='9998_fixture_failure.sql',failedManifest=add(failed,'CREATE TABLE fixture_rollback(id int); SELECT 1/0;');
 await assert.rejects(applyReleaseMigrations(client,{root,baseline,manifest:failedManifest}));
 assert.equal((await q("SELECT to_regclass('fixture_rollback') table_name")).rows[0].table_name,null);
 assert.equal((await q('SELECT name FROM pack1_applied_migrations WHERE name=$1',[failed])).rows.length,0);
 const escape='9997_fixture_transaction_escape.sql';
 const escapePlan=add(escape,'CREATE TABLE fixture_early_commit(id int); COMMIT; -- would split a naive wrapper\nSELECT 1/0;');
 await assert.rejects(applyReleaseMigrations(client,{root,baseline,manifest:escapePlan}));
 assert.equal((await q("SELECT to_regclass('fixture_early_commit') name")).rows[0].name,null,'Transaction control cannot escape DDL/ledger atomicity');
 const include='9996_fixture_include.sql',includePlan=add(include,'\\ir ../unhashed.sql');
 await assert.rejects(applyReleaseMigrations(client,{root,baseline,manifest:includePlan,runNontransactional:()=>{throw Error('Must not execute');}}),/psql meta-commands/);
 const nontransaction='9999_fixture_concurrent.sql',concurrent=add(nontransaction,'CREATE INDEX CONCURRENTLY fixture_index ON players(id);');
 let attempts=0;await assert.rejects(applyReleaseMigrations(client,{root,baseline,manifest:concurrent,runNontransactional:()=>{attempts++;throw Error('interrupted build');}}));
 await assert.rejects(applyReleaseMigrations(client,{root,baseline,manifest:concurrent,runNontransactional:()=>{attempts++;}}),/Incomplete migration/);assert.equal(attempts,1);
 await q('DELETE FROM pack1_applied_migrations WHERE name=$1',[nontransaction]);
 fs.appendFileSync(root+'/migrations/'+Object.keys(baseline.migrations)[0],'\n-- changed');
 await assert.rejects(applyReleaseMigrations(client,{root,baseline}),/Immutable migration changed/);
 const history=s=>JSON.parse(s).map(({revision,jobs,snapshots,...saved})=>saved);
 assert.deepEqual(history(await state()),history(before),'Real input edits preserve all saved history');
 // Apply 0089 again as the v7 release stage does; the staged schema must return exactly.
 if(V7_DECLARED) await reapplyV7Migration(q,process.env.PACK1_TEST_DATABASE_URL);
 // The views survive the later ledger checks and the v7 reapply unchanged.
 assert.deepEqual(await viewEvidence(),installedCustomViews);
 assert.deepEqual(history(await state()),history(before),'Custom Practice view migration preserves saved history');
 console.log('PASS: real release-plan idempotence, baseline drift, concurrent runners, rollback, failed concurrent build, historical preservation and source/removal/rating/activation invalidation.');
} finally {await q('ROLLBACK').catch(()=>{});client.release();await pool.end();fs.rmSync(root,{recursive:true,force:true});}
