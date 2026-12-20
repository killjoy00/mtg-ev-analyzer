import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {socialReleaseSetting,selectSocialSponsor,readSocialSponsor,creditedQuestion,creditedYoutubeMetadata,matchesQuestionCopy} from '../scripts/social-sponsor-delivery.mjs';
import {motionScenes,motionGraphic,addSocialCredit} from '../scripts/render-social-motion-review.mjs';
import {editorialPlan} from '../scripts/social-editorial.mjs';
import {graphemes} from '../scripts/featured-debate.mjs';
import {uploadVideo} from '../scripts/upload-daily-short.mjs';
const now=new Date('2026-12-11T15:10:00Z');
const env={PACKONE_SOCIAL_SPONSORSHIP_ENABLED:'true',GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer',GITHUB_EVENT_NAME:'schedule'};
const row={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',revision:2,sponsor:'Fictional Card Store',starts_at:'2026-12-11T00:00:00Z',ends_at:'2026-12-12T00:00:00Z',channels:['bluesky','youtube']};
const sponsor=selectSocialSponsor([row],now);
const release=()=>({delivery:'1'});
test('social booking cannot bypass explicit live reviewed release authorization',async()=>{
 let reads=0;
 const options={now,release,rowsFor:async()=>{reads++;return [row];}};
 assert.equal(await readSocialSponsor({...options,env:{}}),null);
 await assert.rejects(readSocialSponsor({...options,env:{...env,GITHUB_REF:'refs/pull/1/merge'}}),/live reviewed main/);
 await assert.rejects(readSocialSponsor({...options,env,release:()=>({delivery:'0'})}),/not been authorized/);
 await assert.rejects(readSocialSponsor({...options,env,release:()=>({delivery:'web-only'})}),/not been authorized/);
 assert.equal(reads,0);
 assert.deepEqual(await readSocialSponsor({...options,env}),sponsor);
 assert.equal(reads,1);
 assert.equal(await readSocialSponsor({now,env,release,rowsFor:async()=>[]}),null);
 await assert.rejects(readSocialSponsor({now,env,release,rowsFor:async()=>{throw Error('private campaign diagnostic');}}),/could not be verified/);
 assert.throws(()=>selectSocialSponsor([row,row],now),/Ambiguous/);
 assert.throws(()=>selectSocialSponsor([{...row,ends_at:now.toISOString()}],now),/Invalid active/);
 assert.throws(()=>selectSocialSponsor([{...row,channels:['youtube','youtube']}],now),/Invalid active/);
 assert.throws(()=>selectSocialSponsor([{...row,sponsor:'bad\nline'}],now),/Invalid active/);
 assert.notEqual(selectSocialSponsor([{...row,revision:3}],now).digest,sponsor.digest);
 assert.notEqual(selectSocialSponsor([{...row,channels:['youtube']}],now).digest,sponsor.digest);
});
test('all seven archived decisions retain spoiler-free graphic, actual question, accessible credit and exact duration',()=>{
 const {examples}=JSON.parse(readFileSync(new URL('./fixtures/social-debate-seven-real.json',import.meta.url)));
 const long=selectSocialSponsor([{...row,sponsor:('Fictional Community Card Shop '.repeat(3)).slice(0,80).trim()}],now);
 for(const f of examples){
  const plan=editorialPlan(f);
  assert.equal(creditedQuestion(plan,null),plan.morning);
  const text=creditedQuestion(plan,long);
  assert.ok(graphemes(text)<=300);
  assert.ok(text.startsWith(long.credit+'\n\n'));
  assert.ok(text.includes(plan.where));
  assert.ok(text.includes(plan.question));
  assert.ok(text.includes('Results later today.'));
  assert.equal(matchesQuestionCopy(text,plan,{sponsored:true}),true);
  assert.equal(matchesQuestionCopy(text+' changed',plan,{sponsored:true}),false);
  assert.equal(matchesQuestionCopy(text,plan),false);
  const graphic=motionGraphic(f,plan,'fixture');
  assert.equal(addSocialCredit(graphic,null),graphic);
  const credited=addSocialCredit(graphic,long.credit);
  assert.match(credited,/class="sponsor-credit"/);
  assert.doesNotMatch(credited,/THE TROPHY DRAFTER PICKED|THE COMMUNITY PICKED/);
  assert.ok(motionScenes(f,plan,'fixture').every(scene=>addSocialCredit(scene.body,long.credit).includes('class="sponsor-credit"')));
  assert.equal(motionScenes(f,plan,'fixture').reduce((n,s)=>n+s.seconds,0),f.tier===3?34:30);
 }
 assert.match(addSocialCredit('<footer>Question</footer>','Sponsored by <fixture>'),/&lt;fixture&gt;/);
});
test('YouTube sponsored upload declares paid promotion without touching normal upload metadata',async()=>{
 const base={snippet:{title:'Fixture #Shorts',description:'Question'},status:{privacyStatus:'public'}};
 assert.equal(creditedYoutubeMetadata(base,null),base);
 const metadata=creditedYoutubeMetadata(base,sponsor);
 assert.equal(metadata.snippet.description,'Sponsored by Fictional Card Store\n\nQuestion');
 assert.equal(metadata.paidProductPlacementDetails.hasPaidProductPlacement,true);
 assert.equal(base.snippet.description,'Question');
 const calls=[];
 const fetchImpl=async(url,init)=>{
  calls.push({url,init});
  if(init.method==='POST')return {ok:true,headers:{get:()=> 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=fixture'}};
  return {ok:true,status:200,json:async()=>({id:'vidAAAAAAAA',status:{privacyStatus:'public'},paidProductPlacementDetails:{hasPaidProductPlacement:true}})};
 };
 const r=await uploadVideo({accessToken:'fixture',day:'2026-12-10',bytes:new Uint8Array(100000),metadata,fetchImpl});
 assert.equal(new URL(calls[0].url).searchParams.get('part'),'snippet,status,paidProductPlacementDetails');
 assert.equal(JSON.parse(calls[0].init.body).paidProductPlacementDetails.hasPaidProductPlacement,true);
 assert.deepEqual(r,{id:'vidAAAAAAAA',visibility:'public',paid_promotion:true});
});
test('sponsored renders cannot leak through the public workflow cache or artifact upload',()=>{
 const w=readFileSync('.github/workflows/daily-social-post.yml','utf8');
 assert.match(w,/Preserve reviewed media[\s\S]{0,240}vars\.PACKONE_SOCIAL_SPONSORSHIP_ENABLED != 'true'/);
 const renderer=readFileSync('scripts/render-social-motion-review.mjs','utf8');
 assert.match(renderer,/social_credit_digest:sponsor\.digest/);
 const publisher=readFileSync('scripts/social-motion-publisher.mjs','utf8');
 assert.match(publisher,/manifest\.social_credit_digest\?\?null/);
 assert.match(publisher,/await receipts\.markPosted\(slot,key,claim\);\s+if\(socialCreditFor/);
});

test('protected provider verification returns only sanitized status, not private metric values',async()=>{
 const {verifySocialReporting}=await import('../scripts/verify-social-reporting.mjs');
 const configured={PACKONE_YOUTUBE_ANALYTICS_CLIENT_ID:'fixture',PACKONE_YOUTUBE_ANALYTICS_CLIENT_SECRET:'fixture',PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN:'fixture',PACKONE_BLUESKY_REPORT_HANDLE:'fixture.bsky.social'};
 const data=await verifySocialReporting({env:configured,now,
  shortReport:async()=>({statistics_available:true,analytics_available:true,latest_channel_day_available:true,videos:[{id:'private-id',title:'private title',lifetime_views:1234}]}),
  inventoryReport:async()=>[{channel:'youtube',status:'available',metrics:{views:1234}},{channel:'bluesky',status:'unavailable',error:'private provider response'}]
 });
 assert.deepEqual(data,{youtube_video_statistics:'available',youtube_analytics:'available',youtube_channel_day:'available',youtube_public_evidence:'available',bluesky_public_evidence:'unavailable'});
 assert.doesNotMatch(JSON.stringify(data),/1234|private|fixture/);
 const off=await verifySocialReporting({env:{},now,shortReport:()=>{throw Error('unexpected')},inventoryReport:()=>{throw Error('unexpected')}});
 assert.ok(Object.values(off).every(v=>v==='not_configured'));
});

test('social delivery stays separate with an explicit stop and no sponsored artifact',()=>{
 const approved={enabled:true,approval:'Owner-approved test release'};
 assert.equal(socialReleaseSetting({enabled:false},''),false);
 assert.equal(socialReleaseSetting(approved,''),true);
 assert.equal(socialReleaseSetting(approved,'false'),false);
 assert.equal(socialReleaseSetting({enabled:false},'true'),true);
 for(const value of [{enabled:true},{...approved,approval:' '},{...approved,partner:'private'}])
   assert.throws(()=>socialReleaseSetting(value,''));
 const workflow=readFileSync('.github/workflows/daily-social-post.yml','utf8');
 assert.match(workflow,/vars\.PACKONE_SOCIAL_SPONSORSHIP_ENABLED != 'true' && steps\.credit\.outputs\.enabled == 'false'/);
 assert.equal(typeof socialReleaseSetting(JSON.parse(readFileSync('.github/social-sponsorship.json','utf8')),''),'boolean');
});
