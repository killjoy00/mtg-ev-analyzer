import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWeeklyEditorial} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativeHash,nativeTitle,nativePackage,nativeTextManifest,checkNativePackage,blockText} from '../weekly-native-contract.mjs';
import {matchNativeElements} from '../scripts/pack-one-weekly-native-editor.mjs';
import {runPairedNativeTick} from '../scripts/pack-one-weekly-native-runner.mjs';
import {findPublishedPatreonPost} from '../patreon-post-read.mjs';
const end='2026-12-06',start='2026-11-30';
const board=environment=>({environment,rows:[{rank:1,name:'Fixture Leader',score:98.1,average_score:90,days:5},{rank:2,name:'Fixture B',score:95,average_score:88,days:4}]});
const formats=['mixed','powered-cube','latest'];
const article={start,end,weekly:formats.map(board),seasonName:'Fixture Set',seasonBoards:formats.map(board),perfectDailies:[],hardest:null,easiest:null};
const editorial=buildWeeklyEditorial(article);
const media=editorial.media.map((m,i)=>({...m,png:Buffer.alloc(1000,i+1),width:960,height:480}));
const pack=nativePackage(editorial,media,end);
const prepared={status:'prepared',week_end:end,title:editorial.title,body_sha256:pack.body_sha256,article,ticket:'fixture'};
const receipt={...pack,title:editorial.title,week_end:end,state:'queued'};
const elements=editorial.blocks.map(b=>b.type==='image'?{type:'image',alt:b.alt,width:960,height:480,renderedWidth:350,left:20,right:370,viewport:390,complete:true}:
 {type:b.type==='link'||b.type==='rank'?'p':b.type,text:blockText(b),bold:b.rank===1,links:b.href?[b.href]:[]});
test('semantic and ordered media manifest binds title, links, winner emphasis, image ordering and bytes',()=>{
 assert.equal(nativeTitle(end),editorial.title);
 assert.equal(nativeHash({z:2,a:1}),nativeHash({a:1,z:2}));
 assert.equal(checkNativePackage(pack),true);
 assert.equal(nativeTextManifest(editorial,end).filter(b=>b.type==='image').length,7);
 assert.equal(matchNativeElements(elements,pack,{exact:true,publicView:true}),true);
 assert.equal(matchNativeElements([{type:'p',text:'Unrelated page text',links:[]},...elements],pack,{publicView:true}),true);
 assert.equal(matchNativeElements([...elements,...elements],pack,{publicView:true}),false);
 const changed=structuredClone(elements);changed.find(x=>x.type==='image').alt='Wrong panel';
 assert.equal(matchNativeElements(changed,pack,{exact:true}),false);
 const clipped=structuredClone(elements);clipped.find(x=>x.type==='image').right=700;
 assert.equal(matchNativeElements(clipped,pack,{publicView:true}),false);
 const demoted=structuredClone(elements);demoted.find(x=>x.bold).bold=false;
 assert.equal(matchNativeElements(demoted,pack,{exact:true}),false);
 const stripped=elements.filter(x=>x.type!=='image');
 assert.equal(matchNativeElements(stripped,pack),false,'a text-only or image-gallery fallback cannot pass');
 assert.throws(()=>checkNativePackage({...pack,media_manifest:[...pack.media_manifest].reverse()}),/native-media/);
 assert.throws(()=>checkNativePackage({...pack,body_sha256:'0'.repeat(64)}),/native-body/);
 assert.notEqual(nativePackage(editorial,media.map((m,i)=>i?m:{...m,png:Buffer.alloc(1000,55)}),end).manifest_sha256,pack.manifest_sha256);
});
test('native lane admits before the external draft, confirms just before Publish, and never retries ambiguous submission',async()=>{
 for(const failure of ['none','login','admit','confirm','publish','queue']){
  const events=[];let claimed=false;
  const call=async(action,params={})=>{
   events.push(action);
   if(action==='native-status')return {status:'native-enabled',pending:[]};
   if(action==='native-prepare')return claimed?{status:'receipt-exists'}:prepared;
   if(action==='native-claim'){assert.deepEqual(params.media_manifest,pack.media_manifest);assert.equal(params.body_sha256,pack.body_sha256);claimed=true;return {status:'claimed'};}
   if(action==='native-admit')return {status:failure==='admit'?'identity-changed':'admitted'};
   if(action==='native-confirm')return {status:failure==='confirm'?'identity-changed':'publish-confirmed'};
   if(action==='native-queued'){if(failure==='queue')throw Error('fixture timeout');return {status:'queued-awaiting-verification'};}
   if(action==='native-review'){assert.ok(['admission','confirmation','publish','receipt'].includes(params.failure_stage));return {status:'review-required'};}
   assert.fail(action);
  };
  const openEditor=async()=>{events.push('open');if(failure==='login')throw Error('fixture');return {close:async()=>events.push('close')};};
  const capture=async()=>({...editorial,media});
  const publish=async({onSubmit})=>{
   events.push('draft');await onSubmit();events.push('publish-click');
   if(failure==='publish')throw Error('fixture timeout');
   return {submitted:true};
  };
  const options={call,capture,openEditor,publish};
  const first=await runPairedNativeTick(options);
  assert.equal(first.status,({none:'queued-awaiting-verification',login:'editor-login-required',admit:'review-admission',confirm:'review-confirmation',publish:'review-publish',queue:'review-receipt'})[failure]);
  if(failure==='login'){assert.ok(!events.includes('native-claim'));continue;}
  assert.ok(events.indexOf('native-claim')<events.indexOf('native-admit'));
  if(failure==='admit')assert.ok(!events.includes('draft'));
  else assert.ok(events.indexOf('native-admit')<events.indexOf('draft')&&events.indexOf('draft')<events.indexOf('native-confirm'));
  if(['admit','confirm'].includes(failure))assert.ok(!events.includes('publish-click'));
  else assert.ok(events.indexOf('native-confirm')<events.indexOf('publish-click'));
  await runPairedNativeTick(options);
  assert.equal(events.filter(a=>a==='native-claim').length,1);
  assert.ok(events.filter(a=>a==='publish-click').length<=1);
 }
});
test('native reconciliation requires exact official URL and independent visual verification; no writer on reconciliation',async()=>{
 for(const verified of [false,true]){
  const calls=[];
  const result=await runPairedNativeTick({call:async(action,params)=>{
   calls.push(action);
   if(action==='native-status')return {status:'native-disabled',pending:[receipt]};
   if(action==='native-find')return {found:{url:'https://www.patreon.com/posts/999',publishedAt:'2026-12-07T18:30:00Z'}};
   if(action==='native-finish'){assert.equal(params.body_sha256,pack.body_sha256);assert.equal(params.manifest_sha256,pack.manifest_sha256);return {status:'verified'};}
   if(action==='native-prepare')return {status:'native-disabled'};
   assert.fail(action);
  },verify:async()=>verified,openEditor:async()=>assert.fail('must not reopen a pending handoff')});
  assert.equal(result.status,verified?'verified':'review-required');
  assert.equal(calls.includes('native-finish'),verified);
 }
});
test('official complete campaign read refuses a deleted-post claim if old ID survives under another title',async()=>{
 const options={title:'old title',token:'fixture',campaignId:'123',absentId:'44',fetchImpl:async()=>Response.json({data:[{id:'44',attributes:{title:'renamed'}}]})};
 await assert.rejects(()=>findPublishedPatreonPost(options),/patreon-original-post-still-present/);
 assert.equal(await findPublishedPatreonPost({...options,fetchImpl:async()=>Response.json({data:[]})}),null);
});
