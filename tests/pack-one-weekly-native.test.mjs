import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildWeeklyEditorial} from '../scripts/pack-one-weekly-editorial.mjs';
import {nativeHash,nativeTitle,nativePackage,nativeTextManifest,checkNativePackage,blockText} from '../weekly-native-contract.mjs';
import {matchNativeElements,loadDiagnosticCheckpoint} from '../scripts/pack-one-weekly-native-editor.mjs';
import {runPairedNativeTick,runNativeEditorDiagnostic} from '../scripts/pack-one-weekly-native-runner.mjs';
import {nativeAdminAction} from '../worker/weekly-native-publisher.mjs';
import {findPublishedPatreonPost,findRegisteredPatreonPublications} from '../patreon-post-read.mjs';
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
test('Weekly omits the owner-removed scoring explanation but retains all tied fifth-place rows',()=>{
 const tied={...article,weekly:formats.map(environment=>({environment,rows:Array.from({length:6},(_,i)=>({rank:Math.min(i+1,5),name:'Fixture '+(i+1),score:100-i,average_score:90,days:5}))}))};
 const result=buildWeeklyEditorial(tied);
 assert.ok(!result.blocks.some(b=>b.text?.includes('Weekly standings use your best three Daily scores')||b.text?.includes('Ties through fifth place are included.')));
 const weeklyBlocks=result.blocks.slice(0,result.blocks.findIndex(b=>b.type==='h2'&&b.text==='Season Watch'));
 assert.equal(weeklyBlocks.filter(b=>b.type==='rank').length,18);
 assert.equal(weeklyBlocks.filter(b=>b.type==='rank'&&b.rank===5).length,6);
});
test('semantic and ordered media manifest binds title, links, winner emphasis, image ordering and bytes',()=>{
 assert.equal(nativeTitle(end),editorial.title);
 assert.equal(nativeHash({z:2,a:1}),nativeHash({a:1,z:2}));
 assert.equal(checkNativePackage(pack),true);
 assert.equal(nativeTextManifest(editorial,end).filter(b=>b.type==='image').length,7);
 assert.equal(matchNativeElements(elements,pack,{exact:true,publicView:true}),true);
 assert.equal(matchNativeElements([{type:'p',text:'Unrelated page text',links:[]},...elements],pack,{publicView:true}),true);
 assert.equal(matchNativeElements([...elements,...elements],pack,{publicView:true}),false);
 const changed=structuredClone(elements);changed.find(x=>x.type==='image').alt='Provider description';
 assert.equal(matchNativeElements(changed,pack,{exact:true}),true,'alt text is optional');
 delete changed.find(x=>x.type==='image').alt;
 assert.equal(matchNativeElements(changed,pack,{exact:true}),true,'missing alt text is optional');
 changed.find(x=>x.type==='image').width=1;
 assert.equal(matchNativeElements(changed,pack,{exact:true}),false,'invalid image dimensions are not optional');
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

test('owner recovery requires explicit cleanup, pause, exact attempt and complete provider absence',async()=>{
 const hash='a'.repeat(64),oldUrl='https://www.patreon.com/posts/12345';
 const body={action:'native-admin-rearm',week_end:end,expected_ticket_sha256:hash,cleanupConfirmed:true};
 for(const problem of ['none','missing-cleanup','enabled','stale','existing','api-error']){
  const calls=[];
  const query=async(sql,args=[])=>{
   calls.push(sql);
   let rows;
   if(sql.includes('to_regclass')||sql.includes('to_regprocedure'))rows=[{ok:true}];
   else if(sql.includes('SELECT enabled'))rows=[{enabled:problem==='enabled'}];
   else if(sql.includes('FROM patreon_weekly_native_runs WHERE'))rows=[{state:'review',snapshot_ticket_sha256:problem==='stale'?'b'.repeat(64):hash,public_url:null}];
   else if(sql.includes('FROM patreon_weekly_native_replacements'))rows=[{original_public_url:oldUrl}];
   else if(sql.includes('SELECT pack1_patreon_weekly_native_rearm'))rows=[{ok:true}];
   else assert.fail(sql);
   return {rows};
  };
  const find=async(title,options)=>{
   calls.push('find:'+title);
   if(problem==='api-error')throw Error('provider unavailable');
   if(options?.absentId)assert.equal(options.absentId,'12345');
   return problem==='existing'&&!options?.absentId?{url:'https://www.patreon.com/posts/99'}:null;
  };
  const run=()=>nativeAdminAction({...body,cleanupConfirmed:problem!=='missing-cleanup'},{query,find});
  if(problem==='none')assert.equal((await run()).status,'retry-armed');
  else await assert.rejects(run);
  assert.equal(calls.some(c=>c.includes('SELECT pack1_patreon_weekly_native_rearm')),problem==='none');
 }
});
test('draft-only diagnostic never accesses production data or invokes the Publish confirmation',async()=>{
 const seen=[];
 const result=await runNativeEditorDiagnostic({
  openEditor:async()=>({close:async()=>seen.push('close')}),
  capture:async fixture=>{
   assert.ok(fixture.weekly.every(b=>b.rows.every(r=>r.name.startsWith('Synthetic test'))));
   const built=buildWeeklyEditorial(fixture);
   return {...built,media:built.media.map((m,i)=>({...m,png:Buffer.alloc(1000,i+1),width:960,height:480}))};
  },
  publish:async opts=>{
   assert.equal(opts.diagnostic,true);assert.equal(opts.onSubmit,undefined);
   assert.equal(checkNativePackage(opts.pack),true);seen.push('draft');
   return {diagnosticVerified:true};
  }
 });
 assert.equal(result,'native-diagnostic-verified');
 assert.deepEqual(seen,['draft','close']);
});

test('diagnostic checkpoint accepts only an exact synthetic package and local numeric draft identity',async()=>{
 const local=await mkdtemp(join(tmpdir(),'packone-diagnostic-'));
 try{
  const env={LOCALAPPDATA:local};
  assert.equal(await loadDiagnosticCheckpoint(env,pack),null);
  const dir=join(local,'PackOnePublisher'),file=join(dir,'native-diagnostic-checkpoint.json');
  await mkdir(dir);
  const valid={version:1,draftId:'123456789',nonce:'abcdef123456',bodyHash:pack.body_sha256};
  await writeFile(file,JSON.stringify(valid));
  assert.deepEqual(await loadDiagnosticCheckpoint(env,pack),valid);
  for(const invalid of [{...valid,draftId:'https://example.invalid'},{...valid,draftId:123},{...valid,nonce:'bad'},{...valid,bodyHash:'0'.repeat(64)},{...valid,account:'other'},{...valid,version:2}]){
   await writeFile(file,JSON.stringify(invalid));
   await assert.rejects(()=>loadDiagnosticCheckpoint(env,pack),e=>e.nativeDiagnosticCode==='native-diagnostic-navigation-existing-draft');
  }
 }finally{await rm(local,{recursive:true,force:true});}
});

test('registered draft readback recognizes edited public identity without weakening creation checks',async()=>{
 const ids=['123','456','789'],pub='2026-12-16T18:00:00Z';
 const data=[
  {id:'123',attributes:{title:'Owner-edited title',is_public:true,published_at:pub,url:'/posts/123'}},
  {id:'456',attributes:{title:'Saved draft',is_public:true,published_at:null,url:'/posts/456'}},
  {id:'789',attributes:{title:'Restricted',is_public:false,published_at:pub,url:'/posts/789'}},
  {id:'999',attributes:{title:'Owner-edited title',is_public:true,published_at:pub,url:'/posts/999'}}
 ];
 const opts={ids,token:'fixture',campaignId:'123',fetchImpl:async()=>Response.json({data})};
 assert.deepEqual(await findRegisteredPatreonPublications(opts),[{id:'123',url:'https://www.patreon.com/posts/123',publishedAt:pub}]);
 await assert.rejects(()=>findRegisteredPatreonPublications({...opts,ids:['123','123']}),/registered-id-invalid/);
 await assert.rejects(()=>findRegisteredPatreonPublications({...opts,fetchImpl:async()=>Response.json({data:[data[0],data[0]]})}),/registered-id-ambiguous/);
 await assert.rejects(()=>findRegisteredPatreonPublications({...opts,fetchImpl:async()=>Response.json({data:[{id:'123',attributes:{...data[0].attributes,url:'/posts/999'}}]})}),/registered-publication-invalid/);
 await assert.rejects(()=>findPublishedPatreonPost({title:'Saved draft',token:'fixture',campaignId:'123',fetchImpl:opts.fetchImpl}),/not-verified-public/);
});
test('restarted draft-only runner never tries to verify an intentionally unpublished draft',async()=>{
 const calls=[];
 const r=await runPairedNativeTick({draftOnly:true,call:async action=>{
  calls.push(action);
  if(action==='draft-write-native-status')return {status:'native-enabled',pending:[{...receipt,state:'handoff',last_status:'admitted'}]};
  if(action==='draft-write-native-prepare')return {status:'receipt-exists'};
  assert.fail(action);
 },verify:async()=>assert.fail('no automatic public verification'),openEditor:async()=>assert.fail('no duplicate draft')});
 assert.equal(r.status,'receipt-exists');
 assert.deepEqual(calls,['draft-write-native-status','draft-write-native-prepare']);
});
