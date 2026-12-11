// Synthetic fixtures only. No credentials, provider writes or production data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildRemotePresentation} from '../scripts/pack-one-remote-presentation.mjs';
import {validatePresentation,presentationTextManifest,staticPresentationDocument,presentationKind,presentationTicketVersion} from '../patreon-presentation-contract.mjs';
import {runPairedNativeTick,runPairedNativeSeasonTick,runPairedNativeGuideTick,runPairedNativePickTick} from '../scripts/pack-one-weekly-native-runner.mjs';
import {nativeHash,nativeTextManifest} from '../weekly-native-contract.mjs';
import {pickEditionHash} from '../patreon-native-additional-contract.mjs';
import {PATREON_POLICY} from '../patreon-policy.mjs';
import {weeklyPublisherRoute,openSnapshot} from '../worker/weekly-publisher.mjs';
import {readJson} from '../worker/request-json.mjs';
import {seasonArticle,guideArticle,corpusGuideArticle,fixtureSnapshot} from './fixtures/pack-one-season-articles.mjs';
const revision='a'.repeat(40);
const board=environment=>({environment,rows:[{rank:1,name:'Synthetic test A',score:98.1,average_score:90,days:5},{rank:2,name:'Synthetic test B',score:95,average_score:88,days:4}]});
const weekly={start:'2026-12-07',end:'2026-12-13',weekly:['mixed','powered-cube','latest'].map(board),seasonBoards:[],perfectDailies:[],hardest:null,easiest:null};
const day='2026-12-16';
const feed={version:2,kind:'pick-of-week',publication_day:day,week_start:'2026-12-07',week_end:'2026-12-13',feature_day:'2026-12-12',campaign_id:PATREON_POLICY.campaignId,title:'Pack One Pick of the Week',body:'Fixture Set · P1P3 · 2026-12-12\n\nPlay today’s Daily: https://packone.pro/',public:true,image_path:day+'/featured-cover.jpg',image_sha256:'a'.repeat(64),publication_key:'pick-of-week:'+day};
feed.edition_sha256=pickEditionHash(feed);
const fixtures=[['weekly',weekly,runPairedNativeTick,'native-'],['season-results',seasonArticle,runPairedNativeSeasonTick,'season-native-'],['midseason-guide',guideArticle,runPairedNativeGuideTick,'season-guide-native-'],['midseason-guide',corpusGuideArticle,runPairedNativeGuideTick,'season-guide-native-'],['pick-of-week',feed,runPairedNativePickTick,'pick-native-']];
const rehash=p=>{const {sha256,...payload}=p;return {...payload,sha256:nativeHash(payload)};};
const makePrepared=(kind,article,plan=buildRemotePresentation(kind,article,{revision}))=>{
 const identity=kind==='weekly'?{week_end:article.end}:kind==='pick-of-week'?{publication_day:article.publication_day}:(()=>{const s=fixtureSnapshot(article);return {post_key:s.key,body:s.body,evidence_sha256:'c'.repeat(64)};})();
 return {status:'prepared',...identity,article,presentation:plan,title:plan.editorial.title,body_sha256:nativeHash(presentationTextManifest(kind,plan.editorial,article)),ticket:'fixture'};
};
const validate=(prepared,kind)=>validatePresentation(prepared.presentation,{kind,article:prepared.article,title:prepared.title,bodySha:prepared.body_sha256});
const fixtureRender=async prepared=>({...prepared.presentation.editorial,media:prepared.presentation.editorial.media.map((m,i)=>({...m,png:Buffer.alloc(1000,i+1),width:960,height:480}))});
test('all four formats have deterministic data-only plans and native body hashes; changing copy requires only a new server plan',()=>{
 for(const [kind,article] of fixtures){
  const prepared=makePrepared(kind,article);
  assert.deepEqual(validate(prepared,kind),prepared.presentation);
  assert.deepEqual(buildRemotePresentation(kind,article,{revision}),prepared.presentation);
  const p=structuredClone(prepared.presentation);p.revision='b'.repeat(40);
  const paragraph=p.editorial.blocks.find(b=>b.type==='p'&&!b.bold);
  paragraph.text+=' Revised editorial copy.';
  const changed=makePrepared(kind,article,rehash(p));
  assert.notEqual(changed.presentation.sha256,prepared.presentation.sha256);
  assert.notEqual(changed.body_sha256,prepared.body_sha256);
  assert.deepEqual(validate(changed,kind),changed.presentation);
  assert.throws(()=>validate({...changed,body_sha256:prepared.body_sha256},kind),/presentation-body-mismatch/);
 }
});
test('malformed, stale or executable plans are rejected independently of digest',()=>{
 const prepared=makePrepared('weekly',weekly),plan=prepared.presentation;
 const reject=(mutate,re)=>{const p=structuredClone(plan);mutate(p);assert.throws(()=>validate({...prepared,presentation:rehash(p)},'weekly'),re);};
 reject(p=>p.version=2,/presentation-version/);
 reject(p=>p.kind='season-results',/presentation-version/);
 reject(p=>p.editorial.blocks[0].rawHtml='<script>bad()</script>',/presentation-block/);
 reject(p=>p.editorial.blocks.find(b=>b.type==='link').href='https://example.invalid/',/native-link/);
 for(const bad of ['<script>bad()</script>','<iframe src="https://example.invalid/"></iframe>','<img src="x" onerror="bad()">','<meta http-equiv="refresh" content="0;url=https://example.invalid/">']){
  reject(p=>p.document=p.document.replace('</body>',bad+'</body>'),/presentation-static-document/);
 }
 assert.throws(()=>validate({...prepared,presentation:{...plan,document:plan.document+' '}},'weekly'),/presentation-digest/);
 const brand={css:'body{color:blue}',logo:'data:image/svg+xml;base64,QQ==',ios:'data:image/svg+xml;base64,QQ==',android:'data:image/png;base64,QQ=='};
 const document=staticPresentationDocument(plan.document,brand);
 assert.ok(document.includes("script-src 'none'")&&document.includes("connect-src 'none'")&&document.includes("font-src data:")&&document.includes('body{color:blue}'));
 assert.ok(!document.includes('src="packone-brand-'));
});
test('remote slots are bounded and unique; legacy slot policy stays strict',()=>{
 const plan=buildRemotePresentation('weekly',weekly,{revision});
 const updated=(id)=>{const p=structuredClone(plan);p.editorial.blocks.find(b=>b.type==='image').id=id;p.editorial.media=p.editorial.blocks.filter(b=>b.type==='image').map(({id,alt})=>({id,alt}));return p;};
 const next=updated('panel-new-board');
 assert.doesNotThrow(()=>presentationTextManifest('weekly',next.editorial,weekly));
 assert.throws(()=>nativeTextManifest(next.editorial,weekly.end),/native-image-slot/);
 for(const id of ['__proto__','constructor','panel-#bad','panel-safe\n','panel-'+ 'a'.repeat(65),plan.editorial.media[1].id]){
  assert.throws(()=>presentationTextManifest('weekly',updated(id).editorial,weekly),/native-(?:image-slot|media-order)/);
 }
 const oversized={...plan,document:plan.document.replace('</body>','x'.repeat(650001)+'</body>')};
 const prepared=makePrepared('weekly',weekly,rehash(oversized));
 assert.throws(()=>validate(prepared,'weekly'),/presentation-static-document/);
});
test('every real draft lane consumes updated plans rather than bundled templates; exact digest is sent on claim',async()=>{
 for(const [kind,article,tick,prefix] of fixtures){
  let plan=buildRemotePresentation(kind,article,{revision});
  plan=structuredClone(plan);plan.editorial.blocks.find(b=>b.type==='p'&&!b.bold).text+=' Reviewed remote edit.';
  if(kind!=='pick-of-week'){
   const first=plan.editorial.blocks.find(b=>b.type==='image'),old=first.id;
   first.id='panel-reviewed-layout';
   plan.editorial.media=plan.editorial.blocks.filter(b=>b.type==='image').map(({id,alt})=>({id,alt}));
   plan.document=plan.document.replace('id="'+old+'"','id="'+first.id+'"');
  }
  plan=rehash(plan);
  const prepared=makePrepared(kind,article,plan),actions=[];
  let seen=false;
  const call=async(action,params={})=>{
   actions.push(action);
   if(action==='draft-write-'+prefix+'status')return {status:'available',transport:'native',pending:[]};
   if(action==='draft-write-'+prefix+'prepare'){assert.deepEqual(params,{presentation_version:1});return prepared;}
   if(action==='draft-write-'+prefix+'claim'){assert.equal(params.presentation_sha256,plan.sha256);assert.equal(params.body_sha256,prepared.body_sha256);return {status:'claimed'};}
   if(action==='draft-write-'+prefix+'admit')return {status:'admitted'};
   if(action==='draft-register')return {status:'draft-registered'};
   if(action==='draft-ready'){assert.equal(params.savedVerified,true);return {status:'draft-ready'};}
   assert.fail(action);
  };
  const result=await tick({call,draftOnly:true,remotePresentation:true,preflight:async()=>true,
   capture:()=>assert.fail('installed template must not be used'),remoteCapture:fixtureRender,
   openEditor:async()=>({close:async()=>{}}),publish:async({editorial,draftOnly,onSubmit,onDraftOpened})=>{
    assert.equal(draftOnly,true);assert.equal(onSubmit,undefined);assert.deepEqual(editorial,plan.editorial);seen=true;
    await onDraftOpened('123456789');return {draftSaved:true,draftId:'123456789'};
   }});
  assert.equal(result.status,'draft-ready');assert.equal(seen,true);
  assert.ok(!actions.some(a=>/confirm|queued|publish/.test(a)));
 }
});
test('missing, changed or incompatible presentation never opens the creator or claims an edition',async()=>{
 for(const [kind,article,tick,prefix] of fixtures){
  const original=makePrepared(kind,article);
  for(const presentation of [undefined,{...original.presentation,version:9},{...original.presentation,revision:'b'.repeat(40)}]){
   const calls=[];
   const result=await tick({draftOnly:true,remotePresentation:true,preflight:async()=>true,call:async action=>{
    calls.push(action);
    if(action.endsWith('-status'))return {status:'available',transport:'native',pending:[]};
    if(action.endsWith('-prepare'))return {...original,presentation};
    assert.fail(action);
   },openEditor:async()=>assert.fail('no creator'),remoteCapture:async()=>assert.fail('no rendering')});
   assert.equal(result.status,'presentation-unavailable');
   assert.deepEqual(calls,['draft-write-'+prefix+'status','draft-write-'+prefix+'prepare']);
  }
 }
});
test('authenticated prepare binds the exact server layout to its claim; missing, altered and old-client attempts are refused before reservation',async()=>{
 const token='p1w_'+'a'.repeat(43),tokenHash=createHash('sha256').update(token).digest('hex'),now=new Date('2026-12-14T18:05:00Z');
 const env={PACKONE_WEEKLY_PATREON_READ_TOKEN:'fixture-read-only-provider-token',PACK1_RATE_LIMIT_SECRET:'fixture-very-long-secret-for-tests-000',PACK1_RELEASE_COMMIT:revision};
 let claims=0;
 const query=async(sql,args=[])=>{
  let rows;
  if(sql.startsWith('SELECT 1 FROM patreon_weekly_publisher_pairing'))rows=args[0]===tokenHash?[{one:1}]:[];
  else if(sql.includes("to_regclass('public.patreon_editorial_review_config')"))rows=[{ready:true}];
  else if(sql.includes("AS operations_ready"))rows=[{operations_ready:false}];
  else if(sql.startsWith('SELECT enabled_from::text'))rows=[{enabled_from:'2026-12-11',active:true}];
  else if(sql.includes("to_regclass('patreon_weekly_native_config')"))rows=[{ok:true}];
  else if(sql.startsWith('SELECT enabled FROM patreon_weekly_native_config'))rows=[{enabled:true}];
  else if(sql.startsWith('SELECT pack1_patreon_weekly_native_due'))rows=[{ok:true}];
  else if(sql.includes('FROM results_launch'))rows=[{active:true,launch_at:'2026-11-16T15:33:12Z',first_publication_at:'2026-11-30T15:33:12Z'}];
  else if(sql.includes('FROM patreon_weekly_native_runs WHERE week_end=')||sql.includes('FROM patreon_weekly_native_replacements WHERE week_end='))rows=[];
  else if(sql.startsWith('INSERT INTO patreon_weekly_native_runs')){claims++;rows=[{week_end:weekly.end}];}
  else assert.fail('unexpected fixture query: '+sql);
  return {rows};
 };
 const call=async(action,params={},auth=token)=>{
  const request=new Request('https://api.packone.pro/v1/weekly-publisher',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+auth},body:JSON.stringify({action,...params})});
  const res=await weeklyPublisherRoute(request,{query,readJson,json:(value,status=200)=>Response.json(value,{status}),env,clock:()=>now,collect:async()=>({article:weekly,placements:[]}),find:async()=>null});
  return {status:res.status,data:await res.json()};
 };
 const denied=await call('draft-write-native-prepare',{presentation_version:1},'p1w_'+'b'.repeat(43));assert.equal(denied.status,401);
 assert.equal((await call('draft-policy')).data.presentation_version,1);
 assert.equal((await call('draft-write-native-prepare')).data.error,'presentation-update-required');
 const prepared=(await call('draft-write-native-prepare',{presentation_version:1})).data;
 assert.equal(prepared.status,'prepared');validate(prepared,'weekly');
 const opened=openSnapshot(prepared.ticket,env,{tokenHash,now,expectedVersion:4});
 assert.equal(opened.presentation_sha256,prepared.presentation.sha256);
 assert.equal(opened.body_sha256,prepared.body_sha256);
 const media_manifest=prepared.presentation.editorial.media.map(({id})=>({id,width:960,height:480,bytes:1000,sha256:'a'.repeat(64)}));
 const params={ticket:prepared.ticket,body_sha256:prepared.body_sha256,media_manifest,manifest_sha256:nativeHash(media_manifest)};
 for(const wrong of [{}, {presentation_sha256:'b'.repeat(64)}])assert.equal((await call('draft-write-native-claim',{...params,...wrong})).data.error,'presentation-claim-mismatch');
 assert.equal(claims,0);
 const valid=await call('draft-write-native-claim',{...params,presentation_sha256:prepared.presentation.sha256});
 assert.equal(valid.data.status,'claimed');assert.equal(claims,1);
 assert.equal((await call('native-prepare')).status,409);
 for(const [kind,, ,prefix] of fixtures){assert.equal(presentationKind(prefix+'prepare'),kind);assert.equal(presentationKind(prefix+'claim'),kind);assert.ok([4,5,6,7].includes(presentationTicketVersion(kind)));}
});
