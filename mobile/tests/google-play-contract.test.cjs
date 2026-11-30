const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const ts=require('typescript');
const ACCOUNT='11111111-1111-4111-8111-111111111111',PLAYER='22222222-2222-4222-8222-222222222222';
const PRODUCT='pro.packone.app.elite.monthly',BINDING='pa01'+'a'.repeat(32);
const session={accountUser:{id:ACCOUNT},playerToken:'p1_'+PLAYER+'.'+'A'.repeat(43),accountToken:'B'.repeat(43)};
const status=(extra={})=>({configured:true,checkout_allowed:true,product_id:PRODUCT,base_plan_id:'monthly',
  account_binding:BINDING,account_user_id:ACCOUNT,player_id:PLAYER,checked_at:'2026-11-30T12:00:00Z',
  account_capabilities:['account','unlimited_regular_practice'],
  subscription:{linked:false,active:false,provider:'google-play',productId:PRODUCT},...extra});
function compile(relative,mocks){
  const filename=path.join(process.cwd(),relative);
  const code=ts.transpileModule(fs.readFileSync(filename,'utf8'),{fileName:filename,
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));
  const original=Module._load;
  Module._load=function(request,parent,isMain){return Object.hasOwn(mocks,request)?mocks[request]:original.call(this,request,parent,isMain);};
  try{mod._compile(code,filename);}finally{Module._load=original;}
  return mod.exports;
}
function fixture(){
  const calls=[];
  const api=compile('src/api/google-play-subscriptions.ts',{
    '@/src/api/patreon':{membershipSessionKey:s=>s?.accountToken?s.playerToken+':'+s.accountToken:null},
    '@/src/api/client':{requestJson:async(route,options)=>{
      calls.push({route,options});return route.endsWith('/verify')?status({verified:true,processing:false}):status();
    }},
  });
  const offers=compile('src/iap/google-play-offer.ts',{'@/src/api/google-play-subscriptions':api});
  return {api,offers,calls};
}
test('native Play API sends paired identity and only opaque purchase token; wrong account/shape fails closed',async()=>{
  const {api,calls}=fixture();
  await api.loadNativeGooglePlaySubscriptionStatus(session);
  await api.verifyNativeGooglePlaySubscription(session,'opaque-token');
  assert.deepEqual(calls[1].options.body,{purchaseToken:'opaque-token'});
  assert.equal(calls[1].options.mobileSessionToken,session.playerToken);
  assert.equal(calls[1].options.mobileAccountToken,session.accountToken);
  assert.equal(calls[1].options.credentials,'omit');
  for(const bad of [{account_user_id:PLAYER},{player_id:ACCOUNT},{base_plan_id:'annual'},{account_binding:'wrong'},
    {account_capabilities:['account','unlimited_regular_practice','custom_corpus','unlimited_cube_practice']}]){
    assert.throws(()=>api.checkedGooglePlayStatus(status(bad),session));
  }
  await assert.rejects(api.verifyNativeGooglePlaySubscription(session,'a b'));
  assert.throws(()=>api.checkedGooglePlayStatus(status(),session,true));
  assert.equal(calls.length,2);
});
test('monthly offer uses native localized price and refuses promotions, trials and ambiguous metadata',()=>{
  const {offers}=fixture();
  const {monthly,product:typedProduct}=compile('tests/fixtures/google-play-offer.ts',{});
  const product=items=>[{...typedProduct,subscriptionOffers:items}];
  assert.deepEqual(offers.monthlyPlayOffer(product([monthly])),{price:'€5,99',offerToken:'offer-token'});
  assert.equal(offers.monthlyPlayOffer(product([monthly,monthly])),null);
  assert.equal(offers.monthlyPlayOffer(product([{...monthly,id:'trial'}])),null);
  assert.equal(offers.monthlyPlayOffer(product([{...monthly,id:'promo'}])),null);
  assert.equal(offers.monthlyPlayOffer(product([{...monthly,basePlanIdAndroid:'annual'}])),null);
  assert.equal(offers.monthlyPlayOffer(product([{...monthly,pricingPhasesAndroid:{pricingPhaseList:[]}}])),null);
  assert.equal(offers.monthlyPlayOffer(product([{...monthly,installmentPlanDetailsAndroid:{commitmentPaymentsCount:12}}])),null);
  assert.equal(offers.monthlyPlayOffer(product([{...monthly,pricingPhasesAndroid:{pricingPhaseList:[{...monthly.pricingPhasesAndroid.pricingPhaseList[0],recurrenceMode:2}]}}])),null);
  assert.equal(offers.monthlyPlayOffer([{id:PRODUCT,platform:'android',subscriptionOfferDetailsAndroid:[monthly]}]),null);
  assert.deepEqual(offers.monthlyPlayOffer(product([{...monthly,id:'discount'},monthly])),{price:'€5,99',offerToken:'offer-token'});
});
test('restore never submits a foreign bound purchase, and foreground sync refuses missing identity',()=>{
  const {offers}=fixture(),purchase={productId:PRODUCT,obfuscatedAccountIdAndroid:BINDING,purchaseToken:'fixture'};
  assert.equal(offers.playPurchaseCanVerify(purchase,BINDING,false),true);
  assert.equal(offers.playPurchaseCanVerify({...purchase,obfuscatedAccountIdAndroid:'pa01'+'b'.repeat(32)},BINDING,true),false);
  assert.equal(offers.playPurchaseCanVerify({...purchase,obfuscatedAccountIdAndroid:null},BINDING,false),false);
  assert.equal(offers.playPurchaseCanVerify({...purchase,obfuscatedAccountIdAndroid:null},BINDING,true),true);
  assert.equal(offers.elitePlayPurchases([purchase,{...purchase,productId:'other'}]).length,1);
  const source=fs.readFileSync('src/components/GooglePlayBilling.tsx','utf8');
  const adapter=fs.readFileSync('src/iap/google-play-store.android.ts','utf8');
  assert.match(source,/if \(purchases.length\)/);
  assert.match(source,/obfuscatedAccountId:expected.binding/);
  assert.doesNotMatch(adapter,/\bfinishTransaction\s*\(/);
});
