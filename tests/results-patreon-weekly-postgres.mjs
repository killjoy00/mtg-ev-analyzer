// Real migration contracts on the guarded disposable local PostgreSQL fixture.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fixturePool,textTypes} from './support/postgres-fixture.mjs';
const pool=fixturePool(),client=await pool.connect();
const q=(text,values=[])=>client.query({text,values,types:textTypes});
const first=async(...args)=>(await q(...args)).rows[0];
const week='2020-01-05',at='2020-01-06T18:00:00Z';
const title='Fixture weekly receipt',link='https://www.patreon.com/posts/999999999999';
const migration=readFileSync('migrations/0081_private_patreon_weekly_receipts.sql','utf8');
try{
 await q('BEGIN');
 await q("UPDATE results_launch SET launch_at='2019-12-01T00:00:00Z'::timestamptz WHERE singleton");
 await q("INSERT INTO patreon_weekly_runs(week_end,title,state,image_sha256,image_width,image_height) VALUES($1::date,$2,'claimed',$3,1580,7000)",[week,title,'a'.repeat(64)]);
 // Unmodified production admission must reject a past week regardless of CI clock.
 assert.equal((await first('SELECT pack1_patreon_weekly_admit($1::date,$2::jsonb) ok',[week,'[]'])).ok,'f');
 // Freeze ONLY the disposable fixture's clock and cutoff so CI can exercise
 // the full Monday path before the real launch date. Never use this SQL in production.
 await q(migration.replaceAll('clock_timestamp()', "('"+at+"'::timestamptz)").replaceAll('2026-11-30T15:33:00Z','2020-01-01T00:00:00Z'));
 const make=async()=>{
  const auth_id=randomUUID(),player=randomUUID(),name='Fixture '+player.slice(0,8);
  await q('INSERT INTO neon_auth."user"(id,name,email,"emailVerified","createdAt") VALUES($1::uuid,$2,$3,true,now())',[auth_id,'Isolated fixture',auth_id+'@example.invalid']);
  await q('INSERT INTO players(id,display_name,username_owned) VALUES($1::uuid,$2,true)',[player,name]);
  await q('INSERT INTO account_links(auth_user_id,player_id) VALUES($1::uuid,$2::uuid)',[auth_id,player]);
  return {auth_id,name,player};
 };
 const a=await make(),b=await make(),c=await make();
 const eligible=await first('SELECT pack1_patreon_weekly_name($1::uuid) name',[a.auth_id]);assert.equal(eligible.name,a.name);
 const placements=[a,b,c,a].map(({auth_id,name})=>({auth_id,name}));
 const admit=rows=>first('SELECT pack1_patreon_weekly_admit($1::date,$2::jsonb) ok',[week,JSON.stringify(rows)]);
 await q('INSERT INTO results_preferences(auth_user_id,exclude_publications) VALUES($1::uuid,true)',[b.auth_id]);
 assert.equal((await admit(placements)).ok,'f','opted-out name blocks the exact snapshot');
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_pending_names WHERE week_end=$1::date',[week])).n,'0');
 await q('UPDATE results_preferences SET exclude_publications=false WHERE auth_user_id=$1::uuid',[b.auth_id]);
 await q('UPDATE players SET public_identity_hidden_at=now() WHERE id=$1::uuid',[c.player]);
 assert.equal((await admit(placements)).ok,'f','hidden identity blocks the exact snapshot');
 await q('UPDATE players SET public_identity_hidden_at=NULL WHERE id=$1::uuid',[c.player]);
 assert.equal((await admit(placements)).ok,'t');
 assert.equal((await admit(placements)).ok,'f','admitted receipt cannot submit twice');
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_pending_names WHERE week_end=$1::date',[week])).n,'3');
 // Deletion after the handoff: the tombstone detaches the identity and
 // retains only the name/removal deadline for an already possible post.
 await q('SELECT * FROM pack1_begin_account_deletion($1::uuid,$2::uuid)',[b.auth_id,b.player]);
 const pending=await first('SELECT auth_user_id,deletion_requested_at FROM patreon_weekly_pending_names WHERE week_end=$1::date AND name_to_remove=$2',[week,b.name]);
 assert.equal(pending.auth_user_id,null);assert.ok(pending.deletion_requested_at);
 // A different player opts out after handoff: remove the original name.
 await q('INSERT INTO results_preferences(auth_user_id,exclude_publications) VALUES($1::uuid,true)',[c.auth_id]);
 const finish=(url=link)=>first('SELECT pack1_patreon_weekly_finish($1::date,$2,$3::timestamptz) ok',[week,url,at]);
 assert.equal((await finish()).ok,'t');
 assert.equal((await finish()).ok,'t','verified receipt reconciles idempotently');
 assert.equal((await finish('https://www.patreon.com/posts/999999999998')).ok,'f');
 const records=(await q('SELECT p.auth_user_id,p.name_to_remove,t.reason,t.requested_at,t.due_at=t.requested_at+interval \'28 days\' exact FROM results_publications p LEFT JOIN results_removal_tasks t ON p.id=t.publication_id WHERE p.link=$1',[link])).rows;
 assert.equal(records.length,3);
 assert.equal(records.find(r=>r.name_to_remove===a.name).auth_user_id,a.auth_id);
 assert.equal(records.find(r=>r.name_to_remove===a.name).reason,null);
 const deleted=records.find(r=>r.name_to_remove===b.name);
 assert.equal(deleted.auth_user_id,null);assert.equal(deleted.reason,'deletion');assert.equal(deleted.requested_at,pending.deletion_requested_at);assert.equal(deleted.exact,'t');
 const opted=records.find(r=>r.name_to_remove===c.name);
 assert.equal(opted.auth_user_id,null);assert.equal(opted.reason,'request');assert.equal(opted.exact,'t');
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_pending_names WHERE week_end=$1::date',[week])).n,'0');
 // The paired endpoint keeps account IDs on the server; only a token hash
 // is retained. Exercise real SQL constraints and claim-ticket binding.
 const hash='a'.repeat(64),nextHash='b'.repeat(64);
 await q("INSERT INTO patreon_weekly_publisher_pairing(owner_auth_id,token_sha256,notice_confirmed_at) VALUES($1::uuid,$2,now())",[a.auth_id,hash]);
 assert.equal((await first('SELECT token_sha256 FROM patreon_weekly_publisher_pairing WHERE singleton')).token_sha256,hash);
 await q('UPDATE patreon_weekly_publisher_pairing SET token_sha256=$1 WHERE singleton',[nextHash]);
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_publisher_pairing WHERE token_sha256=$1',[hash])).n,'0');
 await q('UPDATE patreon_weekly_runs SET snapshot_ticket_sha256=$2 WHERE week_end=$1::date',[week,hash]);
 assert.equal((await first('SELECT snapshot_ticket_sha256 FROM patreon_weekly_runs WHERE week_end=$1::date',[week])).snapshot_ticket_sha256,hash);
 await q('DELETE FROM patreon_weekly_publisher_pairing WHERE singleton');
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_publisher_pairing')).n,'0');
 // Exercise the real native migration with synthetic data and frozen fixture
 // clock only. The original legacy receipt must survive the correction.
 const nativeMigration=readFileSync('migrations/0099_weekly_native_publication.sql','utf8');
 await q(nativeMigration.replaceAll('clock_timestamp()', "('"+at+"'::timestamptz)").replaceAll('statement_timestamp()', "('"+at+"'::timestamptz)").replaceAll('2026-11-30T15:33:00Z','2020-01-01T00:00:00Z').replaceAll('2026-12-06','2020-01-05'));
 const d=await make(),nativePlacements=[a,d].map(({auth_id,name})=>({auth_id,name})),nativeLink='https://www.patreon.com/posts/999999999997';
 await q("INSERT INTO patreon_weekly_native_runs(week_end,title,state,text_manifest,body_sha256,manifest_sha256,media_manifest,snapshot_ticket_sha256) VALUES($1::date,'Fixture native recap','claimed','[{}]'::jsonb,$2,$2,'[{}]'::jsonb,$2)",[week,hash]);
 const nativeAdmit=()=>first('SELECT pack1_patreon_weekly_native_admit($1::date,$2::jsonb) ok',[week,JSON.stringify(nativePlacements)]);
 const nativeConfirm=()=>first('SELECT pack1_patreon_weekly_native_confirm($1::date,$2::jsonb) ok',[week,JSON.stringify(nativePlacements)]);
 assert.equal((await nativeAdmit()).ok,'f','disabled native publisher cannot admit');
 await q('UPDATE patreon_weekly_native_config SET enabled=true WHERE singleton');
 assert.equal((await nativeAdmit()).ok,'f','legacy receipt blocks replacement absent owner authorization');
 await q("INSERT INTO patreon_weekly_native_replacements(week_end,original_public_url,authorized_at,expires_at) VALUES($1::date,$2,$3::timestamptz,$3::timestamptz+interval '7 days')",[week,link,at]);
 await q('INSERT INTO results_preferences(auth_user_id,exclude_publications) VALUES($1::uuid,true)',[d.auth_id]);
 assert.equal((await nativeAdmit()).ok,'f','opted-out name prevents external draft');
 await q('UPDATE results_preferences SET exclude_publications=false WHERE auth_user_id=$1::uuid',[d.auth_id]);
 assert.equal((await nativeAdmit()).ok,'t');
 assert.equal((await nativeAdmit()).ok,'f','same native receipt cannot admit twice');
 const recoverySql=readFileSync('migrations/0100_weekly_native_recovery.sql','utf8');
 await q(recoverySql.replaceAll('clock_timestamp()', "('"+at+"'::timestamptz)"));
 const rearm=(ticket=hash)=>first('SELECT pack1_patreon_weekly_native_rearm($1::date,$2) ok',[week,ticket]);
 await q("UPDATE patreon_weekly_native_runs SET state='review',last_status='review-before-confirm-audience',claimed_at=$2::timestamptz WHERE week_end=$1::date",[week,at]);
 assert.equal((await rearm()).ok,'f','must pause recaps before recovery');
 await q('UPDATE patreon_weekly_native_config SET enabled=false WHERE singleton');
 assert.equal((await rearm()).ok,'f','old 20 minute ticket window has not elapsed');
 await q("UPDATE patreon_weekly_native_runs SET claimed_at=$2::timestamptz-interval '21 minutes' WHERE week_end=$1::date",[week,at]);
 assert.equal((await rearm(nextHash)).ok,'f','stale attempt cannot be retired');
 await q("UPDATE patreon_weekly_native_pending_names SET deletion_requested_at=$2::timestamptz WHERE week_end=$1::date AND auth_user_id=$3::uuid",[week,at,d.auth_id]);
 assert.equal((await rearm()).ok,'f','never discard pending deletion evidence');
 await q("UPDATE patreon_weekly_native_pending_names SET deletion_requested_at=NULL WHERE week_end=$1::date AND auth_user_id=$2::uuid",[week,d.auth_id]);
 assert.equal((await rearm()).ok,'t');
 const archived=await first('SELECT pending_name_count,cleanup_attested,receipt FROM patreon_weekly_native_retired_attempts WHERE snapshot_ticket_sha256=$1',[hash]);
 assert.equal(Number(archived.pending_name_count),2);
 assert.equal(archived.cleanup_attested,'t');
 const archivedReceipt=typeof archived.receipt==='string'?JSON.parse(archived.receipt):archived.receipt;
 assert.equal(archivedReceipt.last_status,'review-before-confirm-audience');
 assert.ok(!JSON.stringify(archivedReceipt).includes(a.name));
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_native_pending_names WHERE week_end=$1::date',[week])).n,'0');
 assert.equal((await first('SELECT count(*) n FROM patreon_weekly_native_runs WHERE week_end=$1::date',[week])).n,'0');
 assert.equal((await first('SELECT enabled FROM patreon_weekly_native_config WHERE singleton')).enabled,'f');
 assert.equal((await rearm()).ok,'f','old attempt cannot be rearmed twice');
 await q("INSERT INTO patreon_weekly_native_runs(week_end,title,state,text_manifest,body_sha256,manifest_sha256,media_manifest,snapshot_ticket_sha256) VALUES($1::date,'Fixture native recap','claimed','[{}]'::jsonb,$2,$2,'[{}]'::jsonb,$3)",[week,hash,nextHash]);
 await q('UPDATE patreon_weekly_native_config SET enabled=true WHERE singleton');
 assert.equal((await nativeAdmit()).ok,'t','fresh attempt must pass admission again');
 await q('UPDATE results_preferences SET exclude_publications=true WHERE auth_user_id=$1::uuid',[d.auth_id]);
 assert.equal((await nativeConfirm()).ok,'f','opt-out between draft and Publish prevents confirmation');
 await q('UPDATE results_preferences SET exclude_publications=false WHERE auth_user_id=$1::uuid',[d.auth_id]);
 assert.equal((await nativeConfirm()).ok,'t');
 assert.equal((await nativeConfirm()).ok,'f','Publish confirmation is one-shot');
 await q('SELECT * FROM pack1_begin_account_deletion($1::uuid,$2::uuid)',[d.auth_id,d.player]);
 const nativePending=await first('SELECT auth_user_id,deletion_requested_at FROM patreon_weekly_native_pending_names WHERE week_end=$1::date AND name_to_remove=$2',[week,d.name]);
 assert.equal(nativePending.auth_user_id,null);assert.ok(nativePending.deletion_requested_at);
 const nativeFinish=()=>first('SELECT pack1_patreon_weekly_native_finish($1::date,$2,$3::timestamptz) ok',[week,nativeLink,at]);
 assert.equal((await nativeFinish()).ok,'t');
 assert.equal((await nativeFinish()).ok,'t');
 const nativeRemoved=await first('SELECT p.auth_user_id,t.reason,t.due_at=t.requested_at+interval \'28 days\' exact FROM results_publications p JOIN results_removal_tasks t ON p.id=t.publication_id WHERE p.link=$1 AND p.name_to_remove=$2',[nativeLink,d.name]);
 assert.equal(nativeRemoved.auth_user_id,null);assert.equal(nativeRemoved.reason,'deletion');assert.equal(nativeRemoved.exact,'t');
 assert.equal((await first('SELECT public_url FROM patreon_weekly_runs WHERE week_end=$1::date',[week])).public_url,link);
 assert.equal((await first('SELECT public_url FROM patreon_weekly_native_runs WHERE week_end=$1::date',[week])).public_url,nativeLink);
 console.log('PASS private Patreon receipt, opt-out, pending deletion, removal, pairing rotation and snapshot binding');
}finally{await q('ROLLBACK').catch(()=>{});client.release();await pool.end();}
