import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {seasonAdminAction,seasonDeviceAction,seasonEvidenceHash} from '../worker/season-publisher.mjs';
import {fetchSeasonColorGuide,parseSeasonColorRows,seasonColorSource} from '../worker/season-outcome-source.mjs';
import {guideGameOutcomes,CLOSED_SEASON_SQL} from '../scripts/pack-one-season-editorial.mjs';
import {sealSnapshot,openSnapshot,weeklyPublisherRoute} from '../worker/weekly-publisher.mjs';
import {runPairedSeasonTick} from '../scripts/pack-one-weekly-private-runner.mjs';
import {runPairedNativeSeasonTick} from '../scripts/pack-one-weekly-native-runner.mjs';
import {buildSeasonResultsEditorial} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativeSeasonPackage} from '../weekly-native-contract.mjs';
import {buildNativeGuidePresentation,additionalNativePackage} from '../patreon-native-additional-contract.mjs';
import {runSeasonLane} from '../scripts/pack-one-patreon-publisher.mjs';
import {validateSeasonPrepared,seasonCaption} from '../weekly-patreon-contract.mjs';
import {seasonGuideReviewMarkup} from '../admin/patreon-season-review.mjs';
import {seasonArticle,guideArticle,corpusGuideArticle,fixtureSnapshot,milestone} from './fixtures/pack-one-season-articles.mjs';

const env={PACK1_RATE_LIMIT_SECRET:'fixture-secret-for-unit-tests-0000000',PACKONE_WEEKLY_PATREON_READ_TOKEN:'fixture-read-token'};
const tokenHash='a'.repeat(64),imageHash='b'.repeat(64),pubUrl='https://www.patreon.com/posts/987654';
const close=new Date('2026-12-31T18:01:00Z'),midpoint=new Date('2026-12-26T18:01:00Z');
const guideGate={setId:'fixture',start:'2026-12-01',end:'2026-12-25',milestone:'2026-12-26'};
const closed={id:'fixture',set_id:'fixture',set_name:'Fixture Set',start_date:seasonArticle.start,end_date:seasonArticle.end,successor_id:'next',successor_start:milestone,successor_set_id:'next',successor_name:'Next Fixture Set'};
const open={id:'fixture',set_id:'fixture',set_name:'Fixture Set',start_date:guideArticle.start,end_date:null};
const raw=guideArticle.outcomes.rows.map(r=>({is_summary:false,short_name:r.colors,color_name:'Fixture ('+r.colors+')',wins:r.wins,games:r.games}));
raw.push({is_summary:true,color_name:'Two-color',wins:11100,games:20000});
test('bounded dated source must contain exact non-splash rows and matching summary, no fabricated win counts',async()=>{
 const parsed=parseSeasonColorRows(raw,guideGate);
 assert.ok(parsed);assert.equal(parsed.results.baseline.wins,11100);
 assert.equal(guideGameOutcomes(parsed,guideGate).period,'DATE_RANGE');
 assert.equal(parseSeasonColorRows(raw.slice(0,-1),guideGate),null);
 assert.equal(parseSeasonColorRows([...raw,{...raw[0],short_name:'UW',color_name:'Duplicate (UW)'}],guideGate),null);
 assert.equal(parseSeasonColorRows(raw.map((r,i)=>i===0?{...r,wins:undefined}:r),guideGate),null);
 assert.equal(parseSeasonColorRows(raw.map((r,i)=>i===10?{...r,wins:1}:r),guideGate),null);
 let requests=0;
 const found=await fetchSeasonColorGuide(guideGate,{fetchImpl:async(url,options)=>{requests++;assert.equal(url,seasonColorSource(guideGate));assert.equal(options.redirect,'error');return new Response(JSON.stringify(raw));}});
 assert.equal(requests,1);assert.deepEqual(found,parsed);
 assert.equal(await fetchSeasonColorGuide(guideGate,{fetchImpl:async()=>new Response('',{status:429})}),null);
 assert.throws(()=>seasonCaption('midseason-guide','Fixture Set','2026-12-01','2026-12-24',parsed.results.sourceUrl),/season-invalid-source/);
});
function fixture({now=close,resultsEnabled=true,withPlan=false,allowAdmission=true,initialSnapshot=null,attempted=false,firstParty=null,nativeCutover=false,guideCutover=false}={}){
 let time=now,plan=withPlan?{season_id:'fixture',next_set_id:'next',next_start:'2026-12-31',reviewed_on:'2026-12-01',revision:'c'.repeat(64),color_count:2,snapshot:initialSnapshot,source_attempted_at:attempted?midpoint.toISOString():null}:null,draft=null,run=null,found=null,sourceCalls=0;
 const q=async(sql,args=[])=>{
  if(sql.includes('AS native_ready'))return {rows:[{native_ready:nativeCutover}]};
  if(sql.includes('AS guide_ready'))return {rows:[{guide_ready:guideCutover}]};
  if(sql.includes('SELECT pack1_patreon_native_guide_enabled'))return {rows:[{enabled:guideCutover}]};
  if(sql.includes('to_regclass'))return {rows:[{ready:true}]};
  if(sql===CLOSED_SEASON_SQL)return {rows:time.toISOString().slice(0,10)===milestone?[closed]:[]};
  if(sql.includes('FROM results_launch'))return {rows:[{active:'t',first_publication_at:'2026-11-30T15:33:00Z',launch_at:'2026-11-23T15:33:00Z'}]};
  if(sql.includes('SELECT results_enabled_from'))return {rows:[{results_enabled_from:resultsEnabled?'2026-12-01':null}]};
  if(sql.includes('FROM draft_run_seasons WHERE end_date IS NULL'))return {rows:[open]};
  if(sql.includes('SELECT season_id,next_set_id'))return {rows:plan?[plan]:[]};
  if(sql.startsWith('INSERT INTO patreon_midseason_plans')){if(!plan)plan={season_id:args[0],next_set_id:null,next_start:null,reviewed_on:args[1],revision:args[2],color_count:2,snapshot:null};return {rows:[]};}
  if(sql.includes('SELECT season_id,milestone'))return {rows:draft?[draft]:[]};
  if(sql.includes('SELECT post_key,kind,season_id,milestone')&&sql.includes("transport='native' AND state IN"))return {rows:run?.transport==='native'&&run.kind===args[0]&&run.admitted_at&&run.state!=='verified'?[run]:[]};
  if(sql.includes('SELECT post_key,kind,season_id,milestone'))return {rows:run&&run.post_key===args[0]&&(!sql.includes("transport='native'")||run.transport==='native')?[run]:[]};
  if(sql.includes('SELECT post_key,title,body,state'))return {rows:run&&run.admitted_at&&run.state!=='verified'&&(!sql.includes("transport='legacy'")||run.transport!=='native')?[run]:[]};
  if(sql.includes('SELECT post_key,kind,season_id,state'))return {rows:run?[run]:[]};
  if(sql.startsWith('UPDATE patreon_midseason_plans SET source_attempted_at')){if(!plan||plan.source_attempted_at)return {rows:[]};plan.source_attempted_at=time.toISOString();return {rows:[{season_id:'fixture'}]};}
  if(sql.startsWith('UPDATE patreon_midseason_plans SET snapshot=')){if(!plan||JSON.stringify(plan.snapshot&&typeof plan.snapshot==='string'?JSON.parse(plan.snapshot):plan.snapshot)!==JSON.stringify(args[3]?JSON.parse(args[3]):null))return {rows:[]};plan.snapshot=args[2];return {rows:[{season_id:'fixture'}]};}
  if(sql.startsWith('INSERT INTO patreon_midseason_drafts')){if(draft)return {rows:[]};draft={season_id:args[0],milestone:args[1],plan_revision:args[2],evidence_sha256:args[3],title:args[4],body:args[5],article:args[6],state:'draft',approved_at:null};return {rows:[{season_id:args[0]}]};}
  if(sql.startsWith('UPDATE patreon_midseason_drafts d SET')){if(!draft||draft.state!=='draft'||draft.evidence_sha256!==args[1])return {rows:[]};draft.state=args[2];draft.approved_at=time.toISOString();return {rows:[{season_id:'fixture'}]};}
  if(sql.startsWith('INSERT INTO patreon_season_runs')&&sql.includes("'claimed','native'")){
   if(run)return {rows:[]};
   run={post_key:args[0],kind:args[11],season_id:args[1],milestone:args[2],evidence_sha256:args[3],title:args[4],body:args[5],state:'claimed',transport:'native',image_sha256:null,native_body_sha256:args[6],native_manifest_sha256:args[7],native_text_manifest:args[8],native_media_manifest:args[9],snapshot_ticket_sha256:args[10],admitted_at:null,last_status:'claimed'};
   return {rows:[{post_key:run.post_key}]};
  }
  if(sql.startsWith('INSERT INTO patreon_season_runs')){if(run)return {rows:[]};run={post_key:args[0],kind:args[1],season_id:args[2],milestone:args[3],evidence_sha256:args[4],title:args[5],body:args[6],state:'claimed',image_sha256:args[7],image_width:args[8],image_height:args[9],snapshot_ticket_sha256:args[10],admitted_at:null};return {rows:[{post_key:run.post_key}]};}
  if(sql.includes('SELECT pack1_patreon_season_admit')){if(!allowAdmission||!run||run.state!=='claimed')return {rows:[{ok:false}]};if(run.kind==='midseason-guide')assert.deepEqual(JSON.parse(args[1]),[]);run.state='handoff';run.admitted_at=time.toISOString();run.last_status='admitted';return {rows:[{ok:true}]};}
  if(sql.includes('SELECT pack1_patreon_season_native_confirm')||sql.includes('SELECT pack1_patreon_guide_native_confirm')){
   if(!allowAdmission||run?.transport!=='native'||run.state!=='handoff'||run.last_status!=='admitted')return {rows:[{ok:false}]};
   run.last_status='publish-confirmed';return {rows:[{ok:true}]};
  }
  if(sql.startsWith("UPDATE patreon_season_runs SET state='queued'")){
   if(sql.includes("last_status='publish-confirmed'")&&run.last_status!=='publish-confirmed')return {rows:[]};
   if(run.state==='handoff'){run.state='queued';run.last_status='queued';return {rows:[{state:'queued'}]};}
   return {rows:[]};
  }
  if(sql.startsWith("UPDATE patreon_season_runs SET state='review'")){if(run.state!=='verified')run.state='review';return {rows:[]};}
  if(sql.includes('SELECT pack1_patreon_season_finish')){assert.equal(args[1],pubUrl);run.state='verified';return {rows:[{ok:true}]};}
  throw Error('unexpected fixture SQL: '+sql);
 };
 const clock=()=>time,find=async()=>found;
 const args={query:q,clock,find,tokenHash,seal:d=>sealSnapshot(d,env),open:(t,o)=>openSnapshot(t,env,o),metadata:b=>({hash:b.image_sha256,width:b.width,height:b.height}),collectResults:async()=>fixtureSnapshot(seasonArticle),collectGuide:async(_query,{guide})=>fixtureSnapshot(guide?guideArticle:corpusGuideArticle),loadGuide:async()=>firstParty,fetchColorGuide:async()=>{sourceCalls++;throw Error('unexpected external request');}};
 return {device:(action,p={})=>seasonDeviceAction({action:'season-'+action,...p},args),admin:(action,p={})=>seasonAdminAction({action:'season-admin-'+action,...p},{query:q,clock}),run:()=>run,draft:()=>draft,sourceCalls:()=>sourceCalls,advance:t=>{time=t;},found:()=>{found={title:run.title,url:pubUrl,publishedAt:time.toISOString()};},q};
}
test('season results claim binds image and evidence, keeps placements encrypted, permits only one handoff and requires verified public readback',async()=>{
 const f=fixture();const prepared=await f.device('prepare');
 assert.equal(validateSeasonPrepared(prepared),prepared);assert.equal(prepared.post_key,'pack-one-season:results:fixture');assert.ok(!JSON.stringify(prepared).includes('11111111-1111-4111-8111-111111111111'));
 assert.throws(()=>openSnapshot(prepared.ticket,env,{tokenHash,now:close}),/invalid-snapshot/);
 const ticket=openSnapshot(prepared.ticket,env,{tokenHash,now:close,expectedVersion:2});assert.equal(ticket.evidence,prepared.evidence_sha256);
 assert.deepEqual(ticket.placements,[{auth_id:'11111111-1111-4111-8111-111111111111',name:'Sample Player A'}]);
 assert.throws(()=>validateSeasonPrepared({...prepared,body:'altered'}),/season-invalid-prepared/);
 const params={ticket:prepared.ticket,image_sha256:imageHash,width:960,height:3000};
 assert.equal((await f.device('claim',params)).status,'claimed');
 assert.equal((await f.device('claim',params)).status,'receipt-exists');
 await assert.rejects(()=>f.device('admit',{ticket:params.ticket,image_sha256:'c'.repeat(64)}),/claim-mismatch/);
 assert.equal((await f.device('admit',{ticket:params.ticket,image_sha256:imageHash})).status,'admitted');
 await assert.rejects(()=>f.device('admit',{ticket:params.ticket,image_sha256:imageHash}),/claim-mismatch/);
 await f.device('queued',{ticket:params.ticket,image_sha256:imageHash});
 assert.equal((await f.device('status')).pending.length,1);
 await assert.rejects(()=>f.device('finish',{post_key:prepared.post_key,url:pubUrl,publishedAt:close.toISOString(),visualVerified:false}),/receipt-not-verified/);
 f.found();const read=(await f.device('find',{post_key:prepared.post_key})).found;
 assert.equal((await f.device('finish',{post_key:prepared.post_key,url:read.url,publishedAt:read.publishedAt,visualVerified:true})).status,'verified');
 assert.equal((await f.device('prepare')).status,'outside-window');
});
test('midseason creates one immutable private draft, requires exact owner hash and can queue only after approval',async()=>{
 const f=fixture({now:new Date('2026-12-25T18:01:00Z'),resultsEnabled:false});
 assert.equal((await f.device('prepare')).status,'outside-window');assert.equal(f.draft(),null);
 assert.equal((await f.admin('status')).guideDueOn,'2026-12-26');
 f.advance(midpoint);
 assert.equal((await f.device('prepare')).status,'guide-draft-awaiting-approval');
 assert.equal(f.sourceCalls(),0);assert.equal((await f.device('prepare')).status,'guide-draft-awaiting-approval');assert.equal(f.sourceCalls(),0);
 const status=await f.admin('status');assert.equal(status.draft.state,'draft');assert.equal(f.draft().milestone,'2026-12-26');assert.equal(status.draft.article.end,'2026-12-25');assert.equal(status.draft.article.outcomes,null);assert.equal(status.draft.article.decisions.insight.theme,'color-commitment');
 assert.match(seasonGuideReviewMarkup(status.draft),/Exact caption/);
 await assert.rejects(()=>f.admin('approve',{seasonId:'fixture',hash:'f'.repeat(64)}),/season-draft-changed/);
 assert.equal((await f.admin('approve',{seasonId:'fixture',hash:status.draft.hash})).status,'guide-approved');
 f.advance(new Date('2026-12-27T18:01:00Z'));
 const prepared=await f.device('prepare');assert.equal(prepared.evidence_sha256,status.draft.hash);
 assert.equal(prepared.post_key,'pack-one-season:guide:fixture');
 const ticket=openSnapshot(prepared.ticket,env,{tokenHash,now:new Date('2026-12-27T18:01:00Z'),expectedVersion:2});assert.deepEqual(ticket.placements,[]);
 f.draft().article=JSON.stringify({...guideArticle,seasonName:'Tampered'});
 await assert.rejects(()=>f.device('prepare'),/season-draft-invalid/);
});
test('a missed milestone does not generate a late private draft',async()=>{
 const f=fixture({now:new Date('2026-12-27T18:01:00Z'),resultsEnabled:false});
 assert.equal((await f.device('prepare')).status,'outside-window');assert.equal(f.draft(),null);
});
test('midpoint can recover from stale cache and a prior unavailable upstream attempt using the reviewed first-party snapshot',async()=>{
 const reviewed={id:'fixture',reviewedAt:'2026-12-25',archetypes:[guideArticle.decisions.insight.higherPlan,guideArticle.decisions.insight.lowerPlan],results:{format:'PremierDraft',userGroup:'all',period:'ALL_TIME',splashes:false,colorCount:2,retrievedAt:'2026-12-25',sourceUrl:guideArticle.outcomes.sourceUrl,rows:guideArticle.outcomes.rows.map(({colors,wins,games})=>({colors,wins,games})),baseline:{wins:11100,games:20000}}};
 const stale={...reviewed,results:{...reviewed.results,retrievedAt:'2026-12-01'}};
 const f=fixture({now:midpoint,resultsEnabled:false,withPlan:true,initialSnapshot:stale,attempted:true,firstParty:reviewed});
 assert.equal((await f.device('prepare')).status,'guide-draft-awaiting-approval');
 assert.equal(f.sourceCalls(),0);
 const status=await f.admin('status');assert.equal(status.draft.state,'draft');assert.ok(status.draft.article.outcomes);
});
test('private desktop queues only after admission; an ambiguous handoff is never retried',async()=>{
 const f=fixture(),actions=[];
 const call=(action,params)=>f.device(action.replace(/^season-/,''),params);
 const jpeg=Buffer.alloc(6000,1);jpeg[0]=255;jpeg[1]=216;jpeg[2]=255;
 const tick=()=>runPairedSeasonTick({call,bridge:async(action)=>{actions.push(action);if(action==='stage')return {id:'fixture-draft'};throw Error('ambiguous');},capture:async()=>({jpeg,width:960,height:3000}),verify:async()=>true});
 assert.equal((await tick()).status,'review-required');
 await tick();assert.deepEqual(actions,['stage','queue']);
});


const nativeEditorial=buildSeasonResultsEditorial(seasonArticle);
const nativeMedia=nativeEditorial.media.map((m,i)=>({...m,width:960,height:480,png:Buffer.alloc(1000,i+1)}));
const nativePack=nativeSeasonPackage(nativeEditorial,nativeMedia,seasonArticle.seasonName);
test('native results cutover preserves the season key, fences composite prepare and binds exact content before one-shot confirmation',async()=>{
 const f=fixture({nativeCutover:true});
 assert.equal((await f.device('prepare')).status,'outside-window','obsolete client cannot prepare a composite');
 const p=await f.device('native-prepare');
 assert.equal(p.status,'prepared');assert.equal(p.body_sha256,nativePack.body_sha256);assert.equal(p.post_key,'pack-one-season:results:fixture');
 assert.throws(()=>openSnapshot(p.ticket,env,{tokenHash,now:close,expectedVersion:2}),/invalid-snapshot/);
 const data=openSnapshot(p.ticket,env,{tokenHash,now:close,expectedVersion:5});
 assert.equal(data.body_sha256,nativePack.body_sha256);
 assert.equal(data.placements.length,1);assert.ok(!JSON.stringify(p).includes(data.placements[0].auth_id));
 const params={ticket:p.ticket,manifest_sha256:nativePack.manifest_sha256};
 const claim={...params,body_sha256:nativePack.body_sha256,media_manifest:nativePack.media_manifest};
 await assert.rejects(()=>f.device('native-claim',{...claim,body_sha256:'c'.repeat(64)}),/native-body-mismatch/);
 await assert.rejects(()=>f.device('native-claim',{...claim,media_manifest:[...claim.media_manifest].reverse()}),/native-media-invalid/);
 assert.equal((await f.device('native-claim',claim)).status,'claimed');
 assert.equal((await f.device('native-claim',claim)).status,'receipt-exists');
 assert.equal(f.run().transport,'native');
 assert.equal((await f.device('native-admit',params)).status,'admitted');
 assert.equal((await f.device('status')).pending.length,0,'old client cannot reconcile native as composite');
 await assert.rejects(()=>f.device('native-queued',params),/native-publish-confirmation-required/);
 assert.equal((await f.device('native-confirm',params)).status,'publish-confirmed');
 assert.equal((await f.device('native-confirm',params)).status,'identity-changed');
 assert.equal((await f.device('native-queued',params)).status,'queued-awaiting-verification');
 const r=(await f.device('native-status')).pending[0];
 assert.equal(r.manifest_sha256,nativePack.manifest_sha256);
 f.found();
 const read=(await f.device('native-find',{post_key:r.post_key})).found;
 const finish={post_key:r.post_key,url:read.url,publishedAt:read.publishedAt,body_sha256:r.body_sha256,manifest_sha256:r.manifest_sha256,visualVerified:true};
 await assert.rejects(()=>f.device('native-finish',{...finish,visualVerified:false}),/receipt-not-verified/);
 assert.equal((await f.device('native-finish',finish)).status,'verified');
 assert.equal((await f.device('native-prepare')).status,'already-verified');
});
test('native season shared runner publishes only after admission and confirm, then independently reconciles exact native package',async()=>{
 const f=fixture({nativeCutover:true}),events=[];
 const call=async(action,p={})=>{events.push(action);return f.device(action.slice(7),p)};
 const opts={call,capture:async()=>({...nativeEditorial,media:nativeMedia}),openEditor:async()=>({close:async()=>{}}),
  publish:async({editorial,pack,onSubmit})=>{
   assert.deepEqual(editorial,nativeEditorial);assert.equal(pack.body_sha256,nativePack.body_sha256);
   assert.equal(f.run().state,'handoff');events.push('draft');await onSubmit();
   assert.equal(f.run().last_status,'publish-confirmed');events.push('publish');return {submitted:true};
  },verify:async r=>{assert.equal(r.manifest_sha256,nativePack.manifest_sha256);assert.equal(r.url,pubUrl);return true;}};
 assert.equal((await runPairedNativeSeasonTick(opts)).status,'queued-awaiting-verification');
 assert.ok(events.indexOf('season-native-admit')<events.indexOf('draft'));
 assert.ok(events.indexOf('season-native-confirm')<events.indexOf('publish'));
 f.found();assert.equal((await runPairedNativeSeasonTick(opts)).status,'verified');
 assert.equal(events.filter(x=>x==='publish').length,1);
});
test('native season lane refuses old backend or missing migration without calling the legacy results bridge',async()=>{
 const never=()=>assert.fail('no legacy fallback');
 await assert.rejects(()=>runSeasonLane({call:async()=>{throw Error('old backend');},legacy:never}),/old backend/);
 assert.equal((await runSeasonLane({call:async()=>({status:'schema-unavailable',pending:[]}),legacy:never})).status,'schema-unavailable');
 assert.equal((await runSeasonLane({native:async()=>({status:'outside-window'}),guide:async()=>({status:'schema-unavailable'}),legacy:async()=>({status:'guide-draft-awaiting-approval'})})).status,'guide-draft-awaiting-approval');
});

test('native guide keeps frozen approval and original season identity, never permits a composite or second submission after cutover',async()=>{
 const f=fixture({now:midpoint,resultsEnabled:false,nativeCutover:true,guideCutover:true});
 assert.equal((await f.device('guide-native-prepare')).status,'guide-draft-awaiting-approval');
 assert.equal((await f.device('prepare')).status,'guide-draft-awaiting-approval');
 const status=await f.admin('status');
 await assert.rejects(()=>f.admin('approve',{seasonId:'fixture',hash:'f'.repeat(64)}),/season-draft-changed/);
 await f.admin('approve',{seasonId:'fixture',hash:status.draft.hash});
 assert.equal((await f.device('prepare')).status,'outside-window','old client cannot claim the same approved guide');
 const p=await f.device('guide-native-prepare');
 assert.equal(p.status,'prepared');
 assert.equal(p.post_key,'pack-one-season:guide:fixture');
 assert.equal(p.evidence_sha256,status.draft.hash);
 assert.deepEqual(openSnapshot(p.ticket,env,{tokenHash,now:midpoint,expectedVersion:6}).placements,[]);
 const {editorial}=buildNativeGuidePresentation(p.article);
 const media=editorial.media.map((m,i)=>({...m,png:Buffer.alloc(1000,i+1),width:960,height:480}));
 const pack=additionalNativePackage(editorial,media,{kind:'midseason-guide',seasonName:p.article.seasonName});
 assert.equal(pack.body_sha256,p.body_sha256);
 const params={ticket:p.ticket,manifest_sha256:pack.manifest_sha256};
 const claim={...params,body_sha256:pack.body_sha256,media_manifest:pack.media_manifest};
 assert.equal((await f.device('guide-native-claim',claim)).status,'claimed');
 assert.equal((await f.device('guide-native-claim',claim)).status,'receipt-exists');
 await assert.rejects(()=>f.device('native-admit',params),/invalid-snapshot/);
 assert.equal((await f.device('guide-native-admit',params)).status,'admitted');
 assert.equal((await f.device('status')).pending.length,0);
 assert.equal((await f.device('native-status')).pending.length,0);
 await assert.rejects(()=>f.device('guide-native-queued',params),/native-publish-confirmation-required/);
 assert.equal((await f.device('guide-native-confirm',params)).status,'publish-confirmed');
 assert.equal((await f.device('guide-native-confirm',params)).status,'identity-changed');
 assert.equal((await f.device('guide-native-queued',params)).status,'queued-awaiting-verification');
 const r=(await f.device('guide-native-status')).pending[0];
 f.found();const read=(await f.device('guide-native-find',{post_key:r.post_key})).found;
 const finish={post_key:r.post_key,url:read.url,publishedAt:read.publishedAt,body_sha256:r.body_sha256,manifest_sha256:r.manifest_sha256,visualVerified:true};
 await assert.rejects(()=>f.device('guide-native-finish',{...finish,visualVerified:false}),/receipt-not-verified/);
 assert.equal((await f.device('guide-native-finish',finish)).status,'verified');
 assert.equal((await f.device('guide-native-prepare')).status,'already-verified');
});

import {nativeHash as draftHash} from '../weekly-native-contract.mjs';
import {draftEdition,draftReviewDevice,draftReviewPolicy,draftWriteAction,automaticMutation,notifyEditorialDrafts,reconcileEditorialPublications} from '../worker/patreon-draft-review.mjs';
test('draft-only season runner binds exact new draft and stops before confirmation or queue',async()=>{
 const f=fixture({nativeCutover:true}),events=[];
 const call=async(action,p={})=>{
  events.push(action);
  if(action==='draft-register'||action==='draft-ready'){
   assert.equal(p.kind,'season-results');assert.equal(p.draftId,'123456789');
   assert.equal(p.manifest_sha256,nativePack.manifest_sha256);
   if(action==='draft-ready')assert.equal(p.savedVerified,true);
   return {status:action==='draft-register'?'draft-registered':'draft-ready'};
  }
  assert.ok(action.startsWith('draft-write-season-native-'));
  return f.device(action.slice('draft-write-season-'.length),p);
 };
 const result=await runPairedNativeSeasonTick({call,draftOnly:true,capture:async()=>({...nativeEditorial,media:nativeMedia}),openEditor:async()=>({close:async()=>{}}),
  publish:async({draftOnly,onDraftOpened,onSubmit})=>{
   assert.equal(draftOnly,true);assert.equal(onSubmit,undefined);
   assert.equal(f.run().state,'handoff');await onDraftOpened('123456789');
   return {draftSaved:true,draftId:'123456789'};
  }});
 assert.equal(result.status,'draft-ready');
 assert.equal(f.run().last_status,'admitted');
 assert.deepEqual(events.slice(-2),['draft-register','draft-ready']);
 assert.ok(!events.some(a=>/confirm|queued/.test(a)));
});
test('partial or mismatched saved draft cannot become ready and is never resubmitted',async()=>{
 const f=fixture({nativeCutover:true}),events=[];
 const call=async(action,p={})=>{
  events.push(action);
  if(action==='draft-register')return {status:'draft-registered'};
  if(action==='draft-ready')assert.fail('partial draft must never be ready');
  return f.device(action.slice('draft-write-season-'.length),p);
 };
 const result=await runPairedNativeSeasonTick({call,draftOnly:true,capture:async()=>({...nativeEditorial,media:nativeMedia}),openEditor:async()=>({close:async()=>{}}),
  publish:async({onDraftOpened})=>{await onDraftOpened('123456789');return {draftSaved:true,draftId:'987654321'};}});
 assert.equal(result.status,'review-editor');
 assert.ok(!events.some(a=>/confirm|queued|draft-ready/.test(a)));
 assert.equal(f.run().state,'review');
});
test('draft review protocol rejects auto-submit actions and accepts only existing edition shapes',async()=>{
 assert.equal(draftWriteAction('season-guide-native-admit'),true);
 for(const x of ['native-confirm','pick-native-queued','season-native-confirm','season-guide-native-confirm','lab-prepare','prepare']){
  assert.equal(draftWriteAction(x),false);assert.equal(automaticMutation(x),true);
 }
 assert.deepEqual(draftEdition('weekly',{end:'2026-12-13'}),{key:'2026-12-13',edition:'weekly:2026-12-13'});
 assert.throws(()=>draftEdition('midseason-guide',{postKey:'pack-one-season:results:fixture'}));
 assert.throws(()=>draftEdition('pick-of-week',{publication_day:'2026-12-17'}));
 assert.deepEqual(await draftReviewPolicy(async()=>({rows:[{ready:false}]})),{available:false,active:false,from:null});
 await assert.rejects(()=>draftReviewDevice({action:'draft-notify'},{policy:{active:false}}),/draft-only-not-enabled/);
});
test('registered draft and exact admission are required before a complete draft becomes ready',async()=>{
 const kind='season-results',postKey='pack-one-season:results:fixture',ticket='fixture-ticket',ticketHash=draftHash(ticket),bodyHash='b'.repeat(64),manifestHash='c'.repeat(64),owner='11111111-1111-4111-8111-111111111111';
 const data={postKey,title:'Fixture season',body_sha256:bodyHash,placements:[]};
 let saved=null,blocked=0;
 const query=async(sql,args=[])=>{
  if(sql.startsWith('SELECT p.owner_auth_id'))return {rows:[{owner_id:owner,email:'owner@example.invalid'}]};
  if(sql.startsWith('SELECT r.title'))return {rows:[{title:data.title,state:'handoff',last_status:'admitted',admitted_at:'2026-12-10T00:00:00Z',snapshot_ticket_sha256:ticketHash,body_sha256:bodyHash,manifest_sha256:manifestHash}]};
  if(sql.startsWith('SELECT count(*)'))return {rows:[{total:0,blocked,matched:0}]};
  if(sql.startsWith('INSERT INTO patreon_editorial_drafts')){saved??={edition_key:args[0],draft_id:args[5],ticket_sha256:args[6],body_sha256:args[7],manifest_sha256:args[8],owner_auth_id:args[4],ready_at:null};return {rows:[]};}
  if(sql.startsWith('UPDATE patreon_editorial_drafts d SET ready_at')){if(saved&&saved.draft_id===args[1])saved.ready_at='2026-12-10T00:01:00Z';return {rows:[]};}
  if(sql.startsWith('SELECT edition_key,draft_id'))return {rows:saved?[saved]:[]};
  throw Error('unexpected fixture query');
 };
 const args={query,tokenHash:'a'.repeat(64),open:()=>data,policy:{active:true},env:{}};
 const fields={kind,ticket,manifest_sha256:manifestHash,draftId:'123456789'};
 await assert.rejects(()=>draftReviewDevice({action:'draft-ready',...fields,savedVerified:true},args),/draft-receipt-conflict/);
 assert.equal((await draftReviewDevice({action:'draft-register',...fields},args)).status,'draft-registered');
 await assert.rejects(()=>draftReviewDevice({action:'draft-register',...fields,draftId:'123456788'},args),/draft-receipt-conflict/);
 await assert.rejects(()=>draftReviewDevice({action:'draft-ready',...fields,savedVerified:false},args),/draft-invalid-request/);
 blocked=1;await assert.rejects(()=>draftReviewDevice({action:'draft-ready',...fields,savedVerified:true},args),/draft-consent-changed/);
 blocked=0;assert.equal((await draftReviewDevice({action:'draft-ready',...fields,savedVerified:true},args)).status,'draft-ready');
});
test('review email retries the identical idempotency key and never sends a second accepted notification',async()=>{
 const owner='11111111-1111-4111-8111-111111111111',ticket='a'.repeat(64),body='b'.repeat(64),manifest='c'.repeat(64);
 const row={edition_key:'pick-of-week:2026-12-16',kind:'pick-of-week',receipt_key:'2026-12-16',title:'Pack One Pick of the Week',draft_id:'123456789',ticket_sha256:ticket,body_sha256:body,manifest_sha256:manifest};
 let state='pending',mail=0,allowReservation=true;
 const query=async(sql,args=[])=>{
  if(sql.startsWith('SELECT p.owner_auth_id'))return {rows:[{owner_id:owner,email:'owner@example.invalid'}]};
  if(sql.startsWith('SELECT edition_key,kind'))return {rows:state==='sent'?[]:[row]};
  if(sql.startsWith('SELECT r.title'))return {rows:[{state:'handoff',last_status:'admitted',snapshot_ticket_sha256:ticket,body_sha256:body,manifest_sha256:manifest}]};
  if(sql.startsWith("UPDATE patreon_editorial_drafts d SET notification_state='sending'")){
   if(!allowReservation)return {rows:[]};state='sending';return {rows:[{edition_key:row.edition_key}]};
  }
  if(sql.startsWith("UPDATE patreon_editorial_drafts SET notification_state='sent'")){state='sent';return {rows:[]};}
  if(sql.startsWith("UPDATE patreon_editorial_drafts SET notification_state='attention'"))return {rows:[]};
  throw Error('unexpected fixture query');
 };
 const envelopes=[],keys=[];
 const fetcher=async(url,opts)=>{mail++;assert.equal(url,'https://api.resend.com/emails');keys.push(opts.headers['Idempotency-Key']);envelopes.push(opts.body);if(mail===1)throw Error('uncertain delivery');return {ok:true,json:async()=>({id:'fixture-provider-id'})};};
 const options={tokenHash:ticket,env:{PACK1_RESULTS_RESEND_API_KEY:'re_fixture',PACK1_RESULTS_SENDER_EMAIL:'publisher@example.invalid',PACK1_RESULTS_SENDER_NAME:'Pack One'},fetcher};
 await notifyEditorialDrafts(query,options);assert.equal(state,'sending');
 allowReservation=false;await notifyEditorialDrafts(query,options);assert.equal(mail,1);
 allowReservation=true;await notifyEditorialDrafts(query,options);assert.equal(state,'sent');
 await notifyEditorialDrafts(query,options);assert.equal(mail,2);
 assert.equal(keys[0],keys[1]);assert.equal(envelopes[0],envelopes[1]);
 const envelope=JSON.parse(envelopes[0]);assert.deepEqual(envelope.to,['owner@example.invalid']);assert.ok(envelope.text.includes('https://www.patreon.com/PackOne/posts/123456789/edit'));
 assert.match(envelope.text,/The publisher did not publish it/);
});

test('owner-edited public readback binds exact registered identity, never another post',async()=>{
 const owner='11111111-1111-4111-8111-111111111111',seen=[],rows=[{edition_key:'weekly:2026-12-13',draft_id:'123'},{edition_key:'pick-of-week:2026-12-16',draft_id:'456'}];
 const query=async(sql,args=[])=>{
  if(sql.startsWith('SELECT p.owner_auth_id'))return {rows:[{owner_id:owner,email:'owner@example.invalid'}]};
  if(sql.startsWith('WITH due AS'))return {rows};
  if(sql.startsWith('SELECT pack1_patreon_editorial_record_publication')){seen.push(args);return {rows:[{ok:true}]};}
  assert.fail('unexpected query');
 };
 const opts={tokenHash:'a'.repeat(64),env:{PACKONE_WEEKLY_PATREON_READ_TOKEN:'fixture'},read:async({ids})=>{assert.deepEqual(ids,['123','456']);return [{id:'123',url:'https://www.patreon.com/posts/123',publishedAt:'2026-12-14T19:00:00Z'}];}};
 assert.deepEqual(await reconcileEditorialPublications(query,opts),{status:'public-readback-checked',observed:1});
 assert.deepEqual(seen,[['weekly:2026-12-13',owner,'123','https://www.patreon.com/posts/123','2026-12-14T19:00:00Z']]);
 await assert.rejects(()=>reconcileEditorialPublications(query,{...opts,read:async()=>[{id:'999',url:'https://www.patreon.com/posts/999',publishedAt:'2026-12-14T19:00:00Z'}]}),/draft-public-readback-invalid/);
 assert.equal(seen.length,1);
});
