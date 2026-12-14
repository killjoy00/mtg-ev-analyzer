import test from 'node:test';
import assert from 'node:assert/strict';
import {weeklyCalendar,editorialPreparationAllowed,editorialOperationsAdmin,editorialCalendar,notifyGuideApproval} from '../worker/patreon-editorial-operations.mjs';
import {draftReviewAdmin} from '../worker/patreon-draft-review.mjs';
import {editorialDate,editorialCalendarStatus,editorialHistoryStatus,editorialFailureStage} from '../admin/patreon-editorial-operations.mjs';
const rows=(...r)=>({rows:r});
const now=new Date('2026-12-10T22:00:00Z');
test('editorial calendar uses Central dates, stable keys, native cutover and Thursday recovery',()=>{
 const calendar=weeklyCalendar(now);
 assert.deepEqual(calendar.filter(r=>r.kind==='weekly').map(r=>[r.key,r.day]),[['2026-12-13','2026-12-14'],['2026-12-20','2026-12-21']]);
 assert.deepEqual(calendar.filter(r=>r.kind==='pick-of-week').map(r=>[r.key,r.fallback]),[['2026-12-16','2026-12-17'],['2026-12-23','2026-12-24']]);
 const thursday=weeklyCalendar(new Date('2026-12-17T15:00:00Z'));
 assert.equal(thursday.find(r=>r.kind==='pick-of-week').key,'2026-12-16');
 assert.equal(weeklyCalendar(new Date('2027-07-07T04:59:00Z')).find(r=>r.kind==='pick-of-week').day,'2027-07-07');
});
test('guide date comes from actual season; season results wait for a persisted successor',async()=>{
 const s={id:'trk-fixture',set_id:'trk',set_name:'Star Trek',start_date:'2026-12-09',end_date:null};
 const q=async(sql)=>sql.includes('WHERE end_date IS NULL')?rows(s):rows();
 const c=await editorialCalendar(q,now);
 assert.equal(c.find(x=>x.kind==='midseason-guide').day,'2027-01-03');
 assert.equal(c.find(x=>x.kind==='season-results').day,null);
});
test('prepare guard uses stable Wednesday key even on Thursday',async()=>{
 const calls=[],q=async(sql,args)=>{
  if(sql.includes('operations_ready'))return rows({operations_ready:true});
  calls.push(args);return rows({ok:false});
 };
 assert.equal(await editorialPreparationAllowed(q,'pick-of-week',new Date('2026-12-17T16:00:00Z')),false);
 assert.deepEqual(calls,[['pick-of-week','2026-12-16','2026-12-16']]);
});
test('owner schedule action rejects unknown kinds, stale editions and unconfirmed skips',async()=>{
 const calls=[],q=async(sql,args)=>{
  if(sql.includes('operations_ready'))return rows({operations_ready:true});
  if(sql.includes('FROM draft_run_seasons'))return rows();
  if(sql.includes('editorial_skip(')){calls.push(args);return rows({ok:true});}
  if(sql.startsWith('UPDATE patreon_editorial_schedule')){calls.push(args);return rows({paused:args[1]});}
  throw Error('unexpected query');
 };
 const o={query:q,owner:'owner',now};
 await assert.rejects(editorialOperationsAdmin({action:'draft-admin-schedule',kind:'lab',paused:true},o),/schedule-invalid/);
 await assert.rejects(editorialOperationsAdmin({action:'draft-admin-skip',kind:'pick-of-week',key:'2026-12-09',confirmed:true},o),/not-current-or-upcoming/);
 await assert.rejects(editorialOperationsAdmin({action:'draft-admin-skip',kind:'weekly',key:'2026-12-13',confirmed:false},o),/skip-invalid/);
 assert.deepEqual(await editorialOperationsAdmin({action:'draft-admin-schedule',kind:'weekly',paused:true},o),{status:'paused'});
 assert.deepEqual(await editorialOperationsAdmin({action:'draft-admin-skip',kind:'pick-of-week',key:'2026-12-16',confirmed:true},o),{status:'skipped'});
 assert.deepEqual(calls,[['weekly',true],['pick-of-week','2026-12-16','2026-12-16']]);
});
test('manual recovery is bound to owner, exact draft, immutable receipt and current names',async()=>{
 const h='a'.repeat(64),id='12345',edition='weekly:2026-12-13';
 const d={edition_key:edition,kind:'weekly',receipt_key:'2026-12-13',title:'Fixture',draft_id:id,ticket_sha256:h,body_sha256:h,manifest_sha256:h,ready_at:null,public_confirmed_at:null};
 const r={title:'Fixture',state:'review',last_status:'review-before-confirm-inline-upload',admitted_at:'2026-12-14',snapshot_ticket_sha256:h,body_sha256:h,manifest_sha256:h};
 let blocked=0,writes=0;
 const q=async(sql,args)=>{
  if(sql.includes('operations_ready'))return rows({operations_ready:true});
  if(sql.startsWith('SELECT edition_key,kind'))return args[1]==='owner'&&args[2]===id?rows(d):rows();
  if(sql.includes('FROM patreon_weekly_native_runs r'))return rows(r);
  if(sql.includes('patreon_weekly_native_pending_names'))return rows({total:1,blocked});
  if(sql.startsWith('UPDATE patreon_editorial_drafts SET recovery_requested_at')){writes++;return rows({edition_key:edition});}
  throw Error('unexpected query '+sql);
 };
 const opts={query:q,owner:'owner',policy:{active:true,available:true}};
 const request={action:'draft-admin-recover',edition,draftId:id,publisherPaused:true,confirmed:true};
 await assert.rejects(draftReviewAdmin({...request,publisherPaused:false},opts),/confirmation-required/);
 await assert.rejects(draftReviewAdmin({...request,draftId:'12346'},opts),/ineligible/);
 await assert.rejects(draftReviewAdmin(request,{...opts,owner:'other'}),/ineligible/);
 blocked=1;await assert.rejects(draftReviewAdmin(request,opts),/ineligible/);assert.equal(writes,0);
 blocked=0;
 const result=await draftReviewAdmin(request,opts);assert.equal(result.status,'manual-review-recorded');assert.equal(result.url,'https://www.patreon.com/PackOne/posts/12345/edit');assert.equal(writes,1);
 d.ready_at='2026-12-14';await assert.rejects(draftReviewAdmin(request,opts),/ineligible/);
});
test('guide approval notice uses an exact evidence key, bounded reservation and no real email',async()=>{
 const h='a'.repeat(64),g={season_id:'fixture',evidence_sha256:h,milestone:'2027-01-03'};
 let sent=0,reserved=false,allow=true;
 const q=async(sql,args)=>{
  if(sql.includes('operations_ready'))return rows({operations_ready:true});
  if(sql.startsWith('SELECT d.season_id'))return rows(g);
  if(sql.startsWith('SELECT pack1_patreon_editorial_allowed'))return rows({ok:allow});
  if(sql.startsWith('INSERT INTO patreon_editorial_guide_notices'))return rows();
  if(sql.includes("SET notification_state='sending'")){
   assert.match(sql,/23 hours/);assert.match(sql,/2 minutes/);assert.match(sql,/emailVerified/);
   if(reserved)return rows();reserved=true;return rows({season_id:g.season_id});
  }
  if(sql.startsWith('UPDATE patreon_editorial_guide_notices'))return rows();
  throw Error('unexpected query '+sql);
 };
 const opts={tokenHash:h,owner:{owner_id:'owner',email:'owner@example.test'},env:{PACK1_RESULTS_RESEND_API_KEY:'re_fixture'},envelopeFor:()=>({subject:'Guide approval',text:'Review in Admin'}),fetcher:async(url,init)=>{
  assert.equal(url,'https://api.resend.com/emails');assert.match(init.headers['Idempotency-Key'],/^packone-guide-approval-[a-f0-9]{64}$/);sent++;return {ok:true,json:async()=>({id:'fixture'})};
 }};
 assert.equal((await notifyGuideApproval(q,opts)).status,'sent');
 assert.equal((await notifyGuideApproval(q,opts)).status,'already-reserved');
 allow=false;assert.equal((await notifyGuideApproval(q,opts)).status,'not-due');assert.equal(sent,1);
});
test('Admin labels use human-readable dates and never imply unsafe readiness',()=>{
 assert.equal(editorialDate('2026-12-14'),'Mon, Dec 14, 2026');
 assert.equal(editorialDate('2026-02-31'),'Date not determined');
 assert.equal(editorialCalendarStatus({kind:'season-results',day:null},true),'Waiting for the next season to start');
 assert.equal(editorialCalendarStatus({skipped:true},true),'Skipped');
 assert.equal(editorialCalendarStatus({guideState:'draft'},true),'Needs guide approval');
 assert.equal(editorialHistoryStatus({registered:true,ready:true,namesCurrent:false}),'Name permissions changed — do not publish');
 assert.equal(editorialHistoryStatus({registered:false}),'Reserved — no registered draft');
 assert.equal(editorialFailureStage('review-before-confirm-inline-upload'),'Inserting images');
});

test('owner publication readback never treats an absent or wrong registered ID as published',async()=>{
 const h='a'.repeat(64),id='12345',edition='pick-of-week:2026-12-16';
 const d={edition_key:edition,kind:'pick-of-week',receipt_key:'2026-12-16',title:'Fixture',draft_id:id,ticket_sha256:h,body_sha256:h,manifest_sha256:h,ready_at:'2026-12-16',public_confirmed_at:null};
 const r={title:'Fixture',state:'handoff',last_status:'admitted',admitted_at:'2026-12-16',snapshot_ticket_sha256:h,body_sha256:h,manifest_sha256:h};
 let found=[],writes=0;
 const q=async(sql,args)=>{
  if(sql.includes('operations_ready'))return rows({operations_ready:true});
  if(sql.startsWith('SELECT edition_key,kind'))return rows(d);
  if(sql.includes('FROM patreon_native_pick_runs r'))return rows(r);
  if(sql.includes('pack1_patreon_editorial_record_publication')){assert.equal(args[0],edition);assert.equal(args[2],id);writes++;return rows({ok:true});}
  throw Error('unexpected query');
 };
 const options={query:q,owner:'owner',policy:{available:true,active:true},read:async({ids})=>{assert.deepEqual(ids,[id]);return found;}};
 const action={action:'draft-admin-check-publication',edition,draftId:id};
 assert.deepEqual(await draftReviewAdmin(action,options),{status:'publication-unconfirmed'});
 found=[{id:'12346',url:'https://www.patreon.com/posts/12346',publishedAt:'2026-12-16T15:00:00Z'}];
 await assert.rejects(draftReviewAdmin(action,options),/readback-invalid/);
 assert.equal(writes,0);
 found=[{id,url:'https://www.patreon.com/posts/12345',publishedAt:'2026-12-16T15:00:00Z'}];
 assert.deepEqual(await draftReviewAdmin(action,options),{status:'owner-published'});assert.equal(writes,1);
 assert.equal(editorialHistoryStatus({published:true,ownerPublished:true}),'Published by owner — edits not verified');
 assert.equal(editorialHistoryStatus({registered:true,saved:true,namesCurrent:true}),'Saved draft — needs review');
});

test('unregistered Weekly retry requires current due edition, paired owner, cleanup, repaired editor, full absence and one atomic retirement',async()=>{
 const week='2026-12-13',hash='b'.repeat(64);
 const title=(await import('../weekly-native-contract.mjs')).nativeTitle(week);
 let paired=true,candidate=true,available=true,found=null,finds=0,writes=0,failRead=false,accept=true;
 const query=async(sql,args)=>{
  if(sql.includes('FROM patreon_weekly_publisher_pairing'))return paired?rows({ok:true}):rows();
  if(sql.includes('to_regprocedure'))return rows({ok:available});
  if(sql.includes('SELECT r.title,r.snapshot_ticket_sha256')){assert.deepEqual(args,[week]);return candidate?rows({title,snapshot_ticket_sha256:hash}):rows();}
  if(sql.includes('SELECT pack1_patreon_weekly_retry_unregistered(')){assert.deepEqual(args,[week,hash]);writes++;return rows({ok:accept});}
  throw Error('Unexpected query');
 };
 const opts={query,owner:'owner',policy:{active:true,available:true},clock:()=>new Date('2026-12-14T19:05:00Z'),find:async(t)=>{assert.equal(t,title);finds++;if(failRead)throw Error('incomplete provider read');return found;}};
 const action={action:'draft-admin-retry-unregistered-weekly',weekEnd:week,publisherStopped:true,cleanupConfirmed:true,editorTestPassed:true};
 for(const flag of ['publisherStopped','cleanupConfirmed','editorTestPassed'])await assert.rejects(draftReviewAdmin({...action,[flag]:false},opts),/confirmation-required/);
 await assert.rejects(draftReviewAdmin(action,{...opts,clock:()=>new Date('2026-12-15T19:05:00Z')}),/ineligible/);
 paired=false;await assert.rejects(draftReviewAdmin(action,opts),/ineligible/);paired=true;
 available=false;await assert.rejects(draftReviewAdmin(action,opts),/ineligible/);available=true;
 candidate=false;await assert.rejects(draftReviewAdmin(action,opts),/ineligible/);candidate=true;
 assert.equal(finds,0);
 found={id:'123'};await assert.rejects(draftReviewAdmin(action,opts),/existing-post/);found=null;
 failRead=true;await assert.rejects(draftReviewAdmin(action,opts),/incomplete provider read/);failRead=false;
 assert.equal(writes,0);
 accept=false;await assert.rejects(draftReviewAdmin(action,opts),/ineligible/);accept=true;
 assert.deepEqual(await draftReviewAdmin(action,opts),{status:'weekly-retry-authorized'});assert.equal(writes,2);
});
