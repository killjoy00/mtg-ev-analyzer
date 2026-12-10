// Real isolated PostgreSQL season contract. Never run on a live database.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {SEASON_WRAP_SQL} from '../scripts/pack-one-season-wrap.mjs';
import {fixturePool,textTypes} from './support/postgres-fixture.mjs';
const pool=fixturePool(),client=await pool.connect();
const q=(text,values=[])=>client.query({text,values,types:textTypes});
const first=async(...args)=>(await q(...args)).rows[0];
const migration=readFileSync('migrations/0083_private_patreon_season_receipts.sql','utf8'),nativeMigration=readFileSync('migrations/0103_native_season_results.sql','utf8');
const at='2021-01-15T18:00:00Z',day='2021-01-15',old='season-fixture-'+randomUUID(),next='season-fixture-'+randomUUID();
const key='pack-one-season:results:'+old,guideKey='pack-one-season:guide:'+next,hash='a'.repeat(64),link='https://www.patreon.com/posts/999999999997';
try{
 await q('BEGIN');
 // Fixture calendar is isolated inside rollback. Keep old product rows intact.
 await q("UPDATE draft_run_seasons SET end_date=start_date WHERE end_date IS NULL");
 await q('INSERT INTO draft_run_seasons(id,set_id,set_name,set_release_date,start_date,end_date,established_by_day) VALUES($1,$1,$2,$3,$3,$4,$3),($5,$5,$6,$7,$7,NULL,$7)',[old,'Fixture old','2020-12-01','2021-01-14',next,'Fixture next',day]);
 await q('UPDATE draft_run_season_reconciliation_state SET last_reconciled_day=$1 WHERE singleton',[day]);
 await q("UPDATE results_launch SET launch_at='2020-01-01T00:00:00Z' WHERE singleton");
 await q(nativeMigration);
 const legacyClaim=async(k,kind,sid,milestone)=>q("INSERT INTO patreon_season_runs(post_key,kind,season_id,milestone,evidence_sha256,title,body,state,image_sha256,image_width,image_height,snapshot_ticket_sha256) VALUES($1,$2,$3,$4,$5,'Fixture post','Fixture body','claimed',$5,960,4000,$5)",[k,kind,sid,milestone,hash]);
 const claim=async(k,kind,sid,milestone)=>kind==='season-results'?
  q("INSERT INTO patreon_season_runs(post_key,kind,season_id,milestone,evidence_sha256,title,body,state,transport,native_text_manifest,native_body_sha256,native_media_manifest,native_manifest_sha256,snapshot_ticket_sha256) VALUES($1,$2,$3,$4,$5,'Fixture post','Fixture body','claimed','native','[{}]'::jsonb,$5,'[{},{},{},{}]'::jsonb,$5,$5)",[k,kind,sid,milestone,hash]):legacyClaim(k,kind,sid,milestone);
 await q('SAVEPOINT old_client');
 await assert.rejects(()=>legacyClaim(key,'season-results',old,day),/SEASON_NATIVE_REQUIRED/);
 await q('ROLLBACK TO SAVEPOINT old_client');
 await claim(key,'season-results',old,day);
 await q('SAVEPOINT immutable');
 await assert.rejects(()=>q("UPDATE patreon_season_runs SET native_manifest_sha256=$2 WHERE post_key=$1",[key,'c'.repeat(64)]),/SEASON_TRANSPORT_IMMUTABLE/);
 await q('ROLLBACK TO SAVEPOINT immutable');
 const admit=(k,rows)=>first('SELECT pack1_patreon_season_admit($1,$2::jsonb) ok',[k,JSON.stringify(rows)]);
 assert.equal((await admit(key,[])).ok,'f','default-disabled and wrong date');
 // Freeze the season gate clock and cutoff in this disposable transaction only.
 // Use a historical fixture timestamp so the shared, unmodified publication
 // helper's now() guard is exercised without accepting future publication.
 const freeze=sql=>sql.replaceAll('clock_timestamp()', "('"+at+"'::timestamptz)").replaceAll('2026-11-30T15:33:00Z','2020-01-01T00:00:00Z');
 await q(freeze(migration));
 await q(freeze(nativeMigration));
 assert.equal((await admit(key,[])).ok,'f','owner has not enabled results');
 await q('UPDATE patreon_season_config SET results_enabled_from=$1 WHERE singleton',[day]);
 const make=async()=>{
  const auth_id=randomUUID(),player=randomUUID(),name='Fixture '+player.slice(0,8);
  await q('INSERT INTO neon_auth."user"(id,name,email,"emailVerified","createdAt") VALUES($1::uuid,$2,$3,true,now())',[auth_id,'Fixture',auth_id+'@example.invalid']);
  await q('INSERT INTO players(id,display_name,username_owned) VALUES($1,$2,true)',[player,name]);
  await q('INSERT INTO account_links(auth_user_id,player_id) VALUES($1,$2)',[auth_id,player]);
  return {auth_id,player,name};
 };
 const a=await make(),b=await make(),c=await make();
 // Exercise the same real score/identity and schedule aggregation before
 // testing the receipt. Insert only synthetic first-attempt records.
 const format='mixed',fixtureDay='2020-12-01';
 for(const [person,value] of [[a,100],[b,80],[c,60]])await q("INSERT INTO scores(player_id,challenge_date,set_id,mode,score,grade,selections_json,details_json,is_featured) VALUES($1::uuid,$2::date,$3,'draft_run',$4,'A','[]'::jsonb,jsonb_build_object('corpus_version','season-fixture'),true)",[person.player,fixtureDay,format,value]);
 const aggregate=await first(SEASON_WRAP_SQL,[fixtureDay,fixtureDay,'{mixed,powered-cube,latest}','{season-fixture}']);
 const parse=v=>typeof v==='string'?JSON.parse(v):v;
 assert.deepEqual(parse(aggregate.summary),{players:3,completed:3,perfect:1});
 await q("UPDATE scores SET details_json=jsonb_build_object('corpus_version','older-season-fixture') WHERE player_id=$1 AND challenge_date=$2::date AND mode='draft_run'",[a.player,fixtureDay]);
 const allCorpora=await first(SEASON_WRAP_SQL,[fixtureDay,fixtureDay,'{mixed,powered-cube,latest}',null]);
 assert.deepEqual(parse(allCorpora.summary),{players:3,completed:3,perfect:1});
 const restricted=await first(SEASON_WRAP_SQL,[fixtureDay,fixtureDay,'{mixed,powered-cube,latest}','{season-fixture}']);
 assert.deepEqual(parse(restricted.summary),{players:2,completed:2,perfect:0});
 assert.equal(parse(aggregate.attendance).length,3);assert.equal(parse(aggregate.toughest).length,0);
 const placements=[a,b,c].map(({auth_id,name})=>({auth_id,name}));
 await q('INSERT INTO results_preferences(auth_user_id,exclude_publications) VALUES($1,true)',[b.auth_id]);
 assert.equal((await admit(key,placements)).ok,'f');
 await q('UPDATE results_preferences SET exclude_publications=false WHERE auth_user_id=$1',[b.auth_id]);
 await q('UPDATE players SET public_identity_hidden_at=now() WHERE id=$1',[c.player]);
 assert.equal((await admit(key,placements)).ok,'f');
 await q('UPDATE players SET public_identity_hidden_at=NULL WHERE id=$1',[c.player]);
 assert.equal((await admit(key,placements)).ok,'t');
 assert.equal((await admit(key,placements)).ok,'f','no second handoff');
 const confirm=(rows=placements)=>first('SELECT pack1_patreon_season_native_confirm($1,$2::jsonb) ok',[key,JSON.stringify(rows)]);
 assert.equal((await confirm(placements.slice(0,1))).ok,'f','exact admitted placements required');
 await q('UPDATE results_preferences SET exclude_publications=true WHERE auth_user_id=$1',[b.auth_id]);
 assert.equal((await confirm()).ok,'f','changed consent before Publish blocks confirmation');
 await q('UPDATE results_preferences SET exclude_publications=false WHERE auth_user_id=$1',[b.auth_id]);
 assert.equal((await confirm()).ok,'t');
 assert.equal((await confirm()).ok,'f','one-shot publish confirmation');
 await q('SELECT * FROM pack1_begin_account_deletion($1::uuid,$2::uuid)',[b.auth_id,b.player]);
 const pending=await first('SELECT auth_user_id,deletion_requested_at FROM patreon_season_pending_names WHERE post_key=$1 AND name_to_remove=$2',[key,b.name]);
 assert.equal(pending.auth_user_id,null);assert.ok(pending.deletion_requested_at);
 await q('INSERT INTO results_preferences(auth_user_id,exclude_publications) VALUES($1,true)',[c.auth_id]);
 const finish=()=>first('SELECT pack1_patreon_season_finish($1,$2,$3::timestamptz) ok',[key,link,at]);
 assert.equal((await finish()).ok,'t');assert.equal((await finish()).ok,'t');
 const records=(await q('SELECT p.auth_user_id,p.name_to_remove,t.reason FROM results_publications p LEFT JOIN results_removal_tasks t ON p.id=t.publication_id WHERE p.link=$1',[link])).rows;
 assert.equal(records.length,3);
 assert.equal(records.find(r=>r.name_to_remove===a.name).auth_user_id,a.auth_id);
 assert.equal(records.find(r=>r.name_to_remove===b.name).reason,'deletion');
 assert.equal(records.find(r=>r.name_to_remove===c.name).reason,'request');
 await q('SAVEPOINT legacy_guide');
 await claim(guideKey,'midseason-guide',next,day);
 assert.equal((await admit(guideKey,[])).ok,'f','unapproved guide cannot queue');
 await q("INSERT INTO patreon_midseason_plans(season_id,reviewed_on,revision) VALUES($1,$2,$3)",[next,day,hash]);
 const autoPlan=await first('SELECT next_set_id,next_start FROM patreon_midseason_plans WHERE season_id=$1',[next]);
 assert.equal(autoPlan.next_set_id,null);assert.equal(autoPlan.next_start,null);
 await q("INSERT INTO patreon_midseason_drafts(season_id,milestone,plan_revision,evidence_sha256,title,body,article) VALUES($1,$2,$3,$3,'Fixture post','Fixture body','{}')",[next,day,hash]);
 assert.equal((await admit(guideKey,[])).ok,'f');
 await q("UPDATE patreon_midseason_drafts SET state='approved',approved_at=$2 WHERE season_id=$1",[next,at]);
 assert.equal((await admit(guideKey,[placements[0]])).ok,'f','guide cannot contain names');
 assert.equal((await admit(guideKey,[])).ok,'t');
 assert.equal((await admit(guideKey,[])).ok,'f');
 await q('ROLLBACK TO SAVEPOINT legacy_guide');
 // Exercise the actual new migration in the isolated transaction, including
 // the default dormant fence and its exact future-milestone behavior.
 const additional=readFileSync('migrations/0108_native_patreon_additional_formats.sql','utf8');
 await q(freeze(additional));
 const enabled=()=>first('SELECT pack1_patreon_native_guide_enabled($1::date) ok',[day]);
 assert.equal((await enabled()).ok,'f');
 const nativeGuide=()=>q("INSERT INTO patreon_season_runs(post_key,kind,season_id,milestone,evidence_sha256,title,body,state,transport,native_text_manifest,native_body_sha256,native_media_manifest,native_manifest_sha256,snapshot_ticket_sha256) VALUES($1,'midseason-guide',$2,$3,$4,'Fixture post','Fixture body','claimed','native','[{}]'::jsonb,$4,'[{},{},{},{}]'::jsonb,$4,$4)",[guideKey,next,day,hash]);
 await q('SAVEPOINT disabled_native');
 await assert.rejects(nativeGuide,/GUIDE_TRANSPORT_REQUIRED/);
 await q('ROLLBACK TO SAVEPOINT disabled_native');
 await q("UPDATE patreon_season_config SET native_guides_enabled_from=$1::date+1 WHERE singleton",[day]);
 assert.equal((await enabled()).ok,'f','later activation cannot retroactively switch a frozen guide');
 await q('UPDATE patreon_season_config SET native_guides_enabled_from=$1 WHERE singleton',[day]);
 assert.equal((await enabled()).ok,'t');
 await q('SAVEPOINT obsolete_guide');
 await assert.rejects(()=>legacyClaim(guideKey,'midseason-guide',next,day),/GUIDE_TRANSPORT_REQUIRED/);
 await q('ROLLBACK TO SAVEPOINT obsolete_guide');
 await nativeGuide();
 assert.equal((await admit(guideKey,[])).ok,'f','no approval, no admission');
 const confirmGuide=()=>first('SELECT pack1_patreon_guide_native_confirm($1) ok',[guideKey]);
 assert.equal((await confirmGuide()).ok,'f');
 await q("INSERT INTO patreon_midseason_plans(season_id,reviewed_on,revision) VALUES($1,$2,$3)",[next,day,hash]);
 await q("INSERT INTO patreon_midseason_drafts(season_id,milestone,plan_revision,evidence_sha256,title,body,article) VALUES($1,$2,$3,$3,'Fixture post','Fixture body','{}')",[next,day,hash]);
 assert.equal((await admit(guideKey,[])).ok,'f');
 await q("UPDATE patreon_midseason_drafts SET state='approved',approved_at=$2 WHERE season_id=$1",[next,at]);
 assert.equal((await admit(guideKey,[placements[0]])).ok,'f');
 assert.equal((await admit(guideKey,[])).ok,'t');
 assert.equal((await admit(guideKey,[])).ok,'f');
 assert.equal((await confirmGuide()).ok,'t');
 assert.equal((await confirmGuide()).ok,'f','one-shot confirmation');
 assert.equal(Number((await first('SELECT count(*)::int count FROM patreon_season_pending_names WHERE post_key=$1',[guideKey])).count),0);
 const guideLink='https://www.patreon.com/posts/999999999996';
 assert.equal((await first('SELECT pack1_patreon_season_finish($1,$2,$3::timestamptz) ok',[guideKey,guideLink,at])).ok,'t');
 // A date-free headline still has a unique Wednesday receipt. Changing
 // evidence, the media manifest or a verified receipt is forbidden.
 const pickDay='2026-12-16',pickLink='https://www.patreon.com/posts/999999999995';
 const pickClaim=()=>q("INSERT INTO patreon_native_pick_runs(publication_day,edition_sha256,feed,title,state,text_manifest,media_manifest,body_sha256,manifest_sha256,snapshot_ticket_sha256) VALUES($1,$2,'{}','Pack One Pick of the Week','claimed','[{},{},{}]','[{}]',$2,$2,$2) ON CONFLICT DO NOTHING RETURNING publication_day",[pickDay,hash]);
 assert.equal((await pickClaim()).rowCount,1);assert.equal((await pickClaim()).rowCount,0);
 await q('SAVEPOINT pick_immutable');
 await assert.rejects(()=>q('UPDATE patreon_native_pick_runs SET edition_sha256=$2 WHERE publication_day=$1',[pickDay,'b'.repeat(64)]),/PICK_NATIVE_RECEIPT_IMMUTABLE/);
 await q('ROLLBACK TO SAVEPOINT pick_immutable');
 await q("UPDATE patreon_native_pick_runs SET state='handoff',admitted_at=clock_timestamp(),last_status='admitted' WHERE publication_day=$1",[pickDay]);
 const review=readFileSync('migrations/0109_patreon_editorial_review.sql','utf8');
 await q(review);
 assert.equal((await first('SELECT enabled_from FROM patreon_editorial_review_config WHERE singleton')).enabled_from,null);
 await q("UPDATE patreon_editorial_review_config SET enabled_from='2020-01-01' WHERE singleton");
 await q('SAVEPOINT draft_fence');
 await assert.rejects(()=>q("UPDATE patreon_native_pick_runs SET last_status='publish-confirmed' WHERE publication_day=$1",[pickDay]),/PATREON_DRAFT_ONLY/);
 await q('ROLLBACK TO SAVEPOINT draft_fence');
 const draftKey='pick-of-week:'+pickDay;
 await q("INSERT INTO patreon_editorial_drafts(edition_key,kind,receipt_key,title,owner_auth_id,draft_id,ticket_sha256,body_sha256,manifest_sha256) VALUES($1,'pick-of-week',$2,'Fixture',$3,'999999999994',$4,$4,$4)",[draftKey,pickDay,a.auth_id,hash]);
 assert.equal((await first('SELECT ready_at FROM patreon_editorial_drafts WHERE edition_key=$1',[draftKey])).ready_at,null);
 await q('SAVEPOINT draft_duplicate');
 await assert.rejects(()=>q("INSERT INTO patreon_editorial_drafts(edition_key,kind,receipt_key,title,owner_auth_id,draft_id,ticket_sha256,body_sha256,manifest_sha256) VALUES($1,'pick-of-week',$2,'Fixture',$3,'999999999993',$4,$4,$4)",[draftKey,pickDay,a.auth_id,hash]),/duplicate key/);
 await q('ROLLBACK TO SAVEPOINT draft_duplicate');
 await q("UPDATE patreon_editorial_drafts SET ready_at=clock_timestamp() WHERE edition_key=$1",[draftKey]);
 assert.equal((await first('SELECT notification_state FROM patreon_editorial_drafts WHERE edition_key=$1',[draftKey])).notification_state,'pending');
 await q("UPDATE patreon_editorial_review_config SET enabled_from=NULL WHERE singleton"); // disposable fixture only
 await q("UPDATE patreon_native_pick_runs SET last_status='publish-confirmed' WHERE publication_day=$1",[pickDay]);
 await q("UPDATE patreon_native_pick_runs SET state='verified',last_status='verified',public_url=$2,published_at=clock_timestamp(),verified_at=clock_timestamp() WHERE publication_day=$1",[pickDay,pickLink]);
 await q('SAVEPOINT pick_verified');
 await assert.rejects(()=>q("UPDATE patreon_native_pick_runs SET state='review' WHERE publication_day=$1",[pickDay]),/PICK_NATIVE_RECEIPT_IMMUTABLE/);
 await q('ROLLBACK TO SAVEPOINT pick_verified');
 console.log('PASS season receipt, cutoff, consent, deletion/removal, legacy and native approved guide, native Pick immutable receipt and no duplicate handoff');
}finally{await q('ROLLBACK').catch(()=>{});client.release();await pool.end();}
