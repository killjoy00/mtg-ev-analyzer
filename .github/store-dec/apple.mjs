import {groups,hash} from './check.mjs';
import {createAscTokenProvider,waitForAsset} from '../scripts/app-store-asset-upload-helpers.mjs';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
const request={appId:'6814318676',bundleId:'pro.packone.app'};
const definitions=[
  {type:'PRODUCT_PAGE_HEADER_ASSET',...groups['Apple-header.png'][0]},
  {type:'APP_STORE_SEARCH_RESULTS_ASSET',...groups['Apple-search.png'][0]}
];
for(const x of definitions)x.name='pack_one_'+x.sha.slice(0,24)+'.png';
const getToken = createAscTokenProvider({
  issuerId: process.env.ASC_ISSUER_ID,
  keyId: process.env.ASC_KEY_ID,
  privateKeyText: process.env.ASC_PRIVATE_KEY,
});
const base = 'https://api.appstoreconnect.apple.com';
async function raw(path, method='GET', body) {
  if (!path.startsWith('/v1/')) throw Error('Unexpected Apple API path');
  const resp = await fetch(base+path, { method, headers: {
    Authorization: 'Bearer '+getToken(), Accept:'application/json',
    ...(body ? { 'Content-Type':'application/json' } : {})
  }, body:body?JSON.stringify(body):undefined, signal:AbortSignal.timeout(45000) });
  const text=await resp.text();
  let payload;try{payload=text?JSON.parse(text):null;}catch{payload=text;}
  return {ok:resp.ok,status:resp.status,payload,text};
}
async function api(path, method='GET', body) {
  const r=await raw(path,method,body);
  if(!r.ok)throw Error(method+' Apple HTTP '+r.status+' '+(r.payload?.errors?.[0]?.code||''));
  return r.payload;
}
async function publish(){
const app=await api('/v1/apps/'+request.appId+'?fields%5Bapps%5D=bundleId');
if(app.data?.attributes?.bundleId!==request.bundleId)throw Error('Bundle does not match Pack One');
const versions=await api('/v1/apps/'+request.appId+'/appStoreVersions?filter%5Bplatform%5D=IOS&limit=200');
async function loc(versionString){
  const v=(versions.data||[]).filter(x=>x.attributes?.platform==='IOS'&&x.attributes?.versionString===versionString);
  if(v.length!==1)throw Error('Ambiguous iOS App Store version '+versionString);
  const state=v[0].attributes?.appVersionState||v[0].attributes?.appStoreState;
  const l=await api('/v1/appStoreVersions/'+v[0].id+'/appStoreVersionLocalizations?limit=200');
  const en=(l.data||[]).filter(x=>x.attributes?.locale==='en-US');
  if(en.length!==1)throw Error('Ambiguous localization for '+versionString);
  return {id:en[0].id,state};
}
const target=await loc('1.8'),live=await loc('1.7');
if(target.state!=='PREPARE_FOR_SUBMISSION')throw Error('1.8 is not in Prepare for Submission: '+target.state);
const library=await api('/v1/apps/'+request.appId+'/assetLibrary');
const libId=library.data?.id;if(!libId)throw Error('App Asset Library is missing');
async function placementList(id) {
  const r=await api('/v1/appStoreVersionLocalizations/'+id+'/placements?limit=200&include=image');
  return (r.data||[]).filter(p=>definitions.some(d=>d.type===p.attributes?.placementType));
}
const liveBefore=await placementList(live.id);
const liveFingerprint=JSON.stringify(liveBefore.map(p=>[p.id,p.attributes?.placementType,p.attributes?.placementGroup]).sort());
function locate(list,type) {
  const matched=list.filter(p=>p.attributes?.placementType===type);
  if(matched.length>1)throw Error('Multiple existing '+type+' placements');
  if(matched.length&&matched[0].attributes?.placementGroup!=='DEFAULT_PROFILE')throw Error('Unexpected placement group for '+type);
  return matched[0]||null;
}
async function placementAssetId(p) {
  if(!p)return null;
  if(p.relationships?.image?.data?.id)return p.relationships.image.data.id;
  const detail=await api('/v1/appAssetLibraryPlacements/'+p.id+'?include=image');
  if(detail.data?.relationships?.image?.data?.id)return detail.data.relationships.image.data.id;
  const rel=await api('/v1/appAssetLibraryPlacements/'+p.id+'/relationships/image');
  if(!rel.data?.id)throw Error('Cannot resolve existing creative placement asset '+p.id);
  return rel.data.id;
}
const existing=await placementList(target.id);
const oldPlacements=new Map();
for(const x of definitions) {
 const p=locate(existing,x.type),imageId=await placementAssetId(p);
 oldPlacements.set(x.type,{p,imageId});
}
async function libraryImages() {
  const a=await api('/v1/appAssetLibraries/'+libId+'/images?limit=200');
  return a.data||[];
}
async function upload(x) {
  const prior=(await libraryImages()).filter(i=>i.attributes?.referenceName===x.name);
  if(prior.length>1)throw Error('Duplicate creative assets '+x.name);
  if(prior.length===1) {
    if(!['PREPARE_FOR_SUBMISSION','APPROVED'].includes(prior[0].attributes?.state))
      throw Error('Previously incomplete image '+x.name+': '+prior[0].attributes?.state);
    return prior[0].id;
  }
  const reserve=await api('/v1/appAssetLibraryImages','POST',{data:{
    type:'appAssetLibraryImages',attributes:{
      fileName:x.name,fileSize:x.buffer.length,category:'CREATIVE_ASSETS',referenceName:x.name
    },relationships:{assetLibrary:{data:{type:'appAssetLibraries',id:libId}}}
  }});
  const asset=reserve.data;
  if(!asset?.id||!Array.isArray(asset.attributes?.uploadOperations))throw Error('Apple failed to reserve '+x.name);
  for(const op of asset.attributes.uploadOperations) {
    const offset=Number(op.offset),length=Number(op.length);
    if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<=0||
       offset+length>x.buffer.length)throw Error('Invalid upload range '+x.name);
    const hdr=Object.fromEntries((op.requestHeaders||[]).map(y=>[y.name,y.value]));
    const part=await fetch(op.url,{method:op.method,headers:hdr,body:x.buffer.subarray(offset,offset+length),
      signal:AbortSignal.timeout(60000)});
    if(!part.ok)throw Error('Apple blob upload '+x.name+' HTTP '+part.status+' '+'upload failed');
  }
  await api('/v1/appAssetLibraryImages/'+asset.id,'PATCH',{data:{
    type:'appAssetLibraryImages',id:asset.id,attributes:{uploaded:true}
  }});
  for(let attempt=0;attempt<90;attempt++) {
    const result=await api('/v1/appAssetLibraryImages/'+asset.id);
    const state=result.data?.attributes?.state;
    if(['PREPARE_FOR_SUBMISSION','APPROVED'].includes(state))return asset.id;
    if(state==='FAILED')throw Error('Image processing '+x.name+' FAILED: '+
      JSON.stringify(result.data?.attributes?.stateDetails));
    await new Promise(resolve=>setTimeout(resolve,2500));
  }
  throw Error('Timed out processing '+x.name);
}
async function createPlacement(type,imageId){
  const r=await api('/v1/appAssetLibraryPlacements','POST',{data:{
    type:'appAssetLibraryPlacements',
    attributes:{placementType:type,placementGroup:'DEFAULT_PROFILE'},
    relationships:{
      image:{data:{type:'appAssetLibraryImages',id:imageId}},
      appStoreVersionLocalization:{data:{type:'appStoreVersionLocalizations',id:target.id}}
    }
  }});
  if(!r.data?.id)throw Error('Apple returned no placement ID '+type);
  return r.data.id;
}

// Upload and verify BOTH images before deleting either existing placement.
for(const x of definitions){x.newId=await upload(x);console.log('Creative ready',x.type);}
for(const x of definitions){
  const {p,imageId}=oldPlacements.get(x.type);
  if(imageId===x.newId)continue;
  if(p) await api('/v1/appAssetLibraryPlacements/'+p.id,'DELETE');
  try {
    x.placementId=await createPlacement(x.type,x.newId);
  } catch(error) {
    if(p&&imageId) {
      try {
        const restored=await createPlacement(x.type,imageId);
        console.error('Restored original '+x.type+' placement');
      } catch(rollbackError) {
        console.error('ROLLBACK FAILED for '+x.type);
      }
    }
    throw error;
  }
}
const final=await placementList(target.id);
for(const x of definitions) {
  const p=locate(final,x.type);
  if(!p||await placementAssetId(p)!==x.newId)throw Error('Version 1.8 '+x.type+' did not persist');
}
const liveAfter=await placementList(live.id);
const afterFingerprint=JSON.stringify(liveAfter.map(p=>[p.id,p.attributes?.placementType,p.attributes?.placementGroup]).sort());
if(liveFingerprint!==afterFingerprint)throw Error('DANGER: the live 1.7 placement list changed');
console.log('Verified header and search placements on 1.8');
const sets=async id=>(await api('/v1/appStoreVersionLocalizations/'+id+'/appScreenshotSets?limit=200')).data;
const list=async id=>(await api('/v1/appScreenshotSets/'+id+'/appScreenshots?limit=200')).data;
const liveSets=await sets(live.id);
for(const [display,files] of [['APP_IPHONE_67',groups.iPhone],['APP_IPAD_PRO_3GEN_129',groups.iPad]]){
  const existingSets=(await sets(target.id)).filter(s=>s.attributes.screenshotDisplayType===display);
  assert.ok(existingSets.length<=1);
  const set=existingSets[0]??(await api('/v1/appScreenshotSets','POST',{data:{
    type:'appScreenshotSets',attributes:{screenshotDisplayType:display},
    relationships:{appStoreVersionLocalization:{data:{type:'appStoreVersionLocalizations',id:target.id}}}
  }})).data;
  assert.ok(set.id&&!liveSets.some(s=>s.id===set.id));
  const old=await list(set.id);
  const matches=(item,file)=>item.attributes.assetDeliveryState?.state==='COMPLETE'&&item.attributes.sourceFileChecksum===hash(file.buffer,'md5');
  if(old.length===files.length&&old.every((x,i)=>matches(x,files[i])))continue;
  const ids=[];
  for(const file of files){
    // Keep old draft images until space is needed for the next reviewed image.
    if(old.length+ids.length>=10)await api('/v1/appScreenshots/'+old.shift().id,'DELETE');
    const asset=(await api('/v1/appScreenshots','POST',{data:{
      type:'appScreenshots',attributes:{fileSize:file.buffer.length,fileName:basename(file.path)},
      relationships:{appScreenshotSet:{data:{type:'appScreenshotSets',id:set.id}}}
    }})).data;
    const id=asset.id,url='/v1/appScreenshots/'+id;
    assert.ok(id&&asset.attributes.uploadOperations.length);
    for(const op of asset.attributes.uploadOperations){
      const headers=Object.fromEntries((op.requestHeaders||[]).map(h=>[h.name,h.value]));
      const body=file.buffer.subarray(Number(op.offset),Number(op.offset)+Number(op.length));
      assert.ok(body.length===Number(op.length)&&new URL(op.url).protocol==='https:');
      const res=await fetch(op.url,{method:op.method,headers,body,signal:AbortSignal.timeout(90000)});
      if(!res.ok)throw Error('Screenshot upload HTTP '+res.status);
    }
    await api(url,'PATCH',{data:{type:'appScreenshots',id,attributes:{uploaded:true,sourceFileChecksum:hash(file.buffer,'md5')}}});
    await waitForAsset({resourceType:'appScreenshots',id,readAsset:()=>api(url)});
    ids.push(id);
    console.log(display,ids.length,'processed');
  }
  for(const x of old)await api('/v1/appScreenshots/'+x.id,'DELETE');
  const saved=await list(set.id);
  assert.ok(saved.length===8&&saved.every((x,i)=>x.id===ids[i]&&matches(x,files[i])));
  console.log(display,'verified');
}
}
try{
  await publish();
  console.log('Verified all 18 Apple assets for iOS 1.8. No binary or submission changes.');
}catch(e){
  console.error(/^(GET |POST |DELETE |PATCH |1.8 is|Ambiguous iOS|Screenshot upload HTTP)/.test(e.message)?e.message:'Apple verification failed',e.stack?.match(/apple.mjs:\d+/)?.[0]);
  process.exitCode=1;
}
