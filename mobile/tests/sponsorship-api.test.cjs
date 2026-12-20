const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const campaign_id='00000000-0000-4000-8000-000000000001',view_id='00000000-0000-4000-8000-000000000002';
const session={playerToken:'fixture-player',accountToken:'fixture-account',accountUser:{id:'fixture-owner'}};
function harness({enabled=true,platform='ios',current=session}={}){
  const file=path.resolve('src/api/sponsorships.ts'),mod=new Module(file,module);
  mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));
  const state={current,calls:[],result:{enabled:true,creatives:{}}};
  const prior=Module._load;
  Module._load=function(name,parent,main){
    if(name==='react-native')return {Platform:{OS:platform}};
    if(name==='@/src/config')return {config:{sponsorshipsEnabled:enabled,screenshots:{fixtures:false}}};
    if(name==='@/src/storage/session')return {readSession:async()=>state.current};
    if(name==='@/src/api/client')return {requestJson:async(path,opts)=>{state.calls.push({path,opts});return state.result;}};
    return prior.call(this,name,parent,main);
  };
  try{
    mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,file);
  }finally{Module._load=prior;}
  return {...mod.exports,state};
}
const fixture=()=>({campaign_id,view_id,placement:'home_banner',expires_at:new Date(Date.now()+120000).toISOString(),sponsor:'Fixture Cards',disclosure:'Paid sponsorship by Fixture Cards',message:'',cta:'Visit sponsor',destination:'https://example.com/',logo_path:'/assets/sponsors/fixture.webp'});
test('native sponsor API defaults off and fails closed on account or platform mismatch',async()=>{
 for(const options of [{enabled:false},{platform:'web'},{current:{...session,accountToken:'changed'}},{current:null}]){
  const h=harness(options);assert.deepEqual(await h.loadSponsors(session,'home'),{});await h.recordSponsor(session,fixture(),'rendered');assert.deepEqual(h.state.calls,[]);
 }
});
test('native sponsor API validates creatives and uses existing authenticated transport',async()=>{
 const h=harness({platform:'android'}),creative=fixture();
 h.state.result={enabled:true,creatives:{home_banner:creative,'format_home:mixed':{...creative,placement:'format_home:mixed',destination:'javascript:alert(1)'}}};
 assert.deepEqual(await h.loadSponsors(session,'home'),{home_banner:creative});
 assert.equal(h.state.calls[0].opts.sponsorPlatform,'android');
 assert.equal(h.state.calls[0].opts.mobileSessionToken,session.playerToken);
 assert.equal(h.state.calls[0].opts.credentials,'omit');
 await h.recordSponsor(session,creative,'rendered');
 assert.deepEqual(h.state.calls[1].opts.body,{view_id,kind:'rendered'});
 h.state.current={...session,accountToken:'changed'};
 await h.recordSponsor(session,creative,'click');assert.equal(h.state.calls.length,2);
});
test('native report action prepares public campaign reference only',()=>{
 const h=harness(),creative=fixture(),url=decodeURIComponent(h.sponsorReportUrl({...creative,playerToken:session.playerToken}));
 assert.match(url,/^mailto:admin@packone\.pro\?/);assert.ok(url.includes(campaign_id));assert.ok(!url.includes(view_id)&&!url.includes(session.playerToken));
 assert.match(h.sponsorExplanation('daily_result:powered-cube'),/Powered Cube/);
 assert.equal(h.sponsorReportUrl({...creative,placement:'invalid'}),null);
});

test('presenting home requires matching verified header and banner; leaderboard stays in its own scope',async()=>{
 const h=harness(),banner={...fixture(),presentation:{variant:'presenting-v1',desktop_banner_path:'/assets/sponsors/fixture-desktop.png',mobile_banner_path:'/assets/sponsors/fixture-mobile.png'}};
 const header={...banner,placement:'presenting_home',view_id:'00000000-0000-4000-8000-000000000003'};
 const leaderboard={...banner,placement:'leaderboard',view_id:'00000000-0000-4000-8000-000000000004'};
 h.state.result={enabled:true,creatives:{home_banner:banner,presenting_home:header,leaderboard}};
 assert.deepEqual(await h.loadSponsors(session,'home'),{home_banner:banner,presenting_home:header});
 assert.match(h.state.calls[0].path,/layout=presenting-v1/);
 assert.deepEqual(await h.loadSponsors(session,'leaderboard'),{leaderboard});
 h.state.result={enabled:true,creatives:{home_banner:{...banner},presenting_home:{...header,campaign_id:'00000000-0000-4000-8000-000000000005'}}};
 const partial=await h.loadSponsors(session,'home');
 assert.equal(partial.presenting_home,undefined);
 assert.equal(partial.home_banner.presentation,undefined);
 assert.equal(h.validSponsor({...leaderboard,presentation:{...banner.presentation,mobile_banner_path:'https://tracking.invalid/x.png'}},'leaderboard'),false);
 assert.match(h.sponsorExplanation('leaderboard'),/leaderboard/);
});
test('native passive visit and visibility use one visit even when paid delivery is disabled',async()=>{
 const h=harness({enabled:false});
 await h.observeInventory(session,'home',view_id,[]);
 await h.observeInventory(session,'home',view_id,['home_banner']);
 assert.equal(h.state.calls.length,2);
 const params=h.state.calls.map(c=>new URL(c.path,'https://example.invalid').searchParams);
 assert.ok(params.every(p=>p.get('observe')===view_id));
 assert.equal(params[0].has('visible'),false);
 assert.equal(params[1].get('visible'),'home_banner');
 h.state.current=null;
 await h.observeInventory(session,'leaderboard',view_id,[]);
 assert.equal(h.state.calls.length,2);
});

test('native Inventory recovers from hung measureInWindow, memoizes anchors, and reuses visits across subview remounts',async()=>{
 const React=require('react');
 const renderer=require('react-test-renderer');
 const {act}=renderer;
 const file=path.resolve('src/components/Inventory.tsx'),mod=new Module(file,module);
 mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));
 const calls=[];
 const prior=Module._load;
 Module._load=function(name,parent,main){
  if(name==='react-native')return {AppState:{currentState:'active',addEventListener:()=>({remove(){}})},Dimensions:{get:()=>({width:390,height:844})},Platform:{OS:'ios'}};
  if(name==='expo-router')return {useFocusEffect:cb=>React.useEffect(cb,[cb])};
  if(name==='@/src/config')return {config:{screenshots:{fixtures:false}}};
  if(name==='@/src/storage/session')return {readSession:async()=>session,subscribeSession:()=>()=>{}};
  if(name==='@/src/api/sponsorships')return {observeInventory:async(_s,surface,visit,visible)=>{calls.push({surface,visit,visible});}};
  return prior.call(this,name,parent,main);
 };
 try{
  mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
 }finally{Module._load=prior;}
 const {Inventory,useInventoryAnchors,measureNode}=mod.exports;
 // 1. measureNode resolves null instead of hanging forever when measureInWindow drops its callback.
 // Its fallback timer is unref()'d by design; hold a referenced timer so Node
 // (22 and later) keeps the event loop alive until that timer fires.
 const keepAlive=setInterval(()=>{},1000);
 try{assert.equal(await measureNode({measureInWindow(){}},20),null);}finally{clearInterval(keepAlive);}
 assert.deepEqual(await measureNode({measureInWindow(cb){cb(0,10,100,50);}},20),{x:0,y:10,w:100,h:50});
 // 2. useInventoryAnchors returns stable ref callbacks across renders and Inventory reuses visit across remounts.
 const anchorRefs=[];
 let latest;
 function Harness({show,active=true}){
  const inv=useInventoryAnchors();
  latest=inv;
  anchorRefs.push(inv.anchor('daily_result:mixed'));
  return show?React.createElement(Inventory,{surface:'result:'+view_id,nodes:inv.nodes,visits:inv.visits,active}):null;
 }
 let root;
 await act(async()=>{root=renderer.create(React.createElement(Harness,{show:true}));});
 await act(async()=>{await new Promise(r=>setTimeout(r,420));});
 assert.equal(calls.length,1);
 const visit=calls[0].visit;
 await act(async()=>{root.update(React.createElement(Harness,{show:false}));});
 await act(async()=>{root.update(React.createElement(Harness,{show:true}));});
 await act(async()=>{await new Promise(r=>setTimeout(r,420));});
 assert.equal(calls.length,1,'remounting result Inventory with shared visits map does not emit a duplicate visit');
 assert.equal(anchorRefs[0],anchorRefs[1],'anchor callback reference stays stable across renders');
 assert.equal(latest.visits.current.get('result:'+view_id).visit,visit);
 await act(async()=>{root.unmount();});
});

test('native loadSponsors sends visit UUID and Inventory adopts it without a duplicate passive visit call',async()=>{
 const h=harness({enabled:true,platform:'ios'});
 await h.loadSponsors(session,'home');
 const url=new URL(h.state.calls[0].path,'https://example.invalid');
 const deliveryVisit=url.searchParams.get('visit');
 assert.match(deliveryVisit||'',/^[a-f0-9-]{36}$/);
 const claimed=h.consumeDeliveryVisit(session,'home');
 assert.ok(claimed);
 assert.equal(claimed.visit,deliveryVisit);
 assert.equal(await claimed.ok,true);
 assert.equal(h.consumeDeliveryVisit(session,'home'),null,'delivery visit is single-use');

 const React=require('react');
 const renderer=require('react-test-renderer');
 const {act}=renderer;
 const file=path.resolve('src/components/Inventory.tsx'),mod=new Module(file,module);
 mod.filename=file;mod.paths=Module._nodeModulePaths(path.dirname(file));
 const observeCalls=[];
 let adopted={visit:deliveryVisit,ok:Promise.resolve(true)};
 const prior=Module._load;
 Module._load=function(name,parent,main){
  if(name==='react-native')return {AppState:{currentState:'active',addEventListener:()=>({remove(){}})},Dimensions:{get:()=>({width:390,height:844})},Platform:{OS:'ios'}};
  if(name==='expo-router')return {useFocusEffect:cb=>React.useEffect(cb,[cb])};
  if(name==='@/src/config')return {config:{screenshots:{fixtures:false}}};
  if(name==='@/src/storage/session')return {readSession:async()=>session,subscribeSession:()=>()=>{}};
  if(name==='@/src/api/sponsorships')return {
   consumeDeliveryVisit:()=>{const x=adopted;adopted=null;return x;},
   observeInventory:async(_s,surface,visit,visible)=>{observeCalls.push({surface,visit,visible});},
  };
  return prior.call(this,name,parent,main);
 };
 try{
  mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
 }finally{Module._load=prior;}
 const {Inventory,useInventoryAnchors}=mod.exports;
 let latest;
 function Harness(){
  const inv=useInventoryAnchors();
  latest=inv;
  return React.createElement(Inventory,{surface:'home',nodes:inv.nodes,visits:inv.visits});
 }
 let root;
 await act(async()=>{root=renderer.create(React.createElement(Harness));});
 await act(async()=>{await new Promise(r=>setTimeout(r,420));});
 assert.equal(observeCalls.length,0,'skips duplicate passive visit GET when live delivery recorded it');
 assert.equal(latest.visits.current.get('home').visit,deliveryVisit);
 await act(async()=>{root.unmount();});
});

test('shipping clients request inventory but empty server responses show no sponsorships',async()=>{
  const file=path.resolve('src/config.ts');
  const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  function configFor(env){
    const exports={};
    require('node:vm').runInNewContext(code,{exports,process:{env},require:()=>({})});
    return exports.config;
  }
  const production=configFor({EXPO_PUBLIC_PACKONE_ENV:'production'});
  assert.equal(production.sponsorshipsEnabled,true);
  assert.equal(configFor({EXPO_PUBLIC_PACKONE_ENV:'preview'}).sponsorshipsEnabled,false);
  assert.equal(configFor({EXPO_PUBLIC_PACKONE_ENV:'preview',EXPO_PUBLIC_PACKONE_SCREENSHOT_FIXTURES:'1',
    EXPO_PUBLIC_PACKONE_SPONSORSHIPS_ENABLED:'1'}).sponsorshipsEnabled,false);
  for(const platform of ['ios','android']){
    const h=harness({platform,enabled:production.sponsorshipsEnabled});
    h.state.result={enabled:false,creatives:{home_banner:fixture()}};
    assert.deepEqual(await h.loadSponsors(session,'home'),{});
    assert.equal(h.state.calls.length,1);
    assert.match(h.state.calls[0].path,/layout=presenting-v1/);
  }
});
