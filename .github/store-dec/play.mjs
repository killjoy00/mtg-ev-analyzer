import assert from 'node:assert/strict';
import {groups} from './check.mjs';
const slots={
  phoneScreenshots:groups['Android-phone'],
  sevenInchScreenshots:groups['Android-7-inch'],
  tenInchScreenshots:groups['Android-10-inch'],
  featureGraphic:groups['Google-Play-feature.png']
};
const token=process.env.PLAY_ACCESS_TOKEN,app='pro.packone.app',locale='en-US';
assert.ok(token);
const base='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+app;
const uploadBase='https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/'+app;
const api=async(p,method='GET',data)=>{
  const res=await fetch(base+p,{method,headers:{Authorization:'Bearer '+token,...(data?{'Content-Type':'application/json'}:{})},body:data,signal:AbortSignal.timeout(60000)});
  const raw=await res.text();
  if(!res.ok)throw Error(method+' Play HTTP '+res.status+' '+(raw.includes('review')?'review constraint':''));
  return raw?JSON.parse(raw):{};
};
const open=async()=>{const {id}=await api('/edits','POST','{}');assert.ok(id);return id;};
const types=['icon','featureGraphic','tvBanner','phoneScreenshots','sevenInchScreenshots','tenInchScreenshots','tvScreenshots','wearScreenshots'];
const fingerprint=list=>list.map(x=>[x.id,x.sha256]);
const capture=async(edit)=>{
  const root='/edits/'+edit;
  const listing=await api(root+'/listings/'+locale);
  assert.equal(listing.language,locale);
  assert.equal(listing.title,'Pack One: Draft Challenge');
  const images={};
  for(const type of types)images[type]=(await api(root+'/listings/'+locale+'/'+type)).images||[];
  const tracks=(await api(root+'/tracks')).tracks||[];
  tracks.sort((a,b)=>a.track.localeCompare(b.track));
  return {listing,images,tracks};
};
const matches=(s,slot)=>JSON.stringify(s.images[slot].map(x=>x.sha256))===JSON.stringify(slots[slot].map(x=>x.sha));
function verify(before,after){
  assert.deepEqual(before.listing,after.listing);
  assert.deepEqual(before.tracks,after.tracks);
  for(const type of types){
    if(slots[type])assert.ok(matches(after,type),type+' digest or order mismatch');
    else assert.deepEqual(fingerprint(before.images[type]),fingerprint(after.images[type]));
  }
}
async function publish(){
  const {releases}=await api('/tracks/production/releases');
  if(!releases?.length||releases.some(r=>r.track!=='production'||r.releaseLifecycleState!=='RELEASE_LIFECYCLE_STATE_PUBLISHED')
    ||!releases.some(r=>r.activeArtifacts?.some(a=>String(a.versionCode)==='101463')))throw Error('Production 101463 not confirmed published');
  let edit;
  try{
    edit=await open();
    const before=await capture(edit);
    if(Object.keys(slots).every(slot=>matches(before,slot)))return;
    for(const [slot,files] of Object.entries(slots)){
      if(matches(before,slot))continue;
      console.log('Preparing '+slot);
      if(before.images[slot].length)await api('/edits/'+edit+'/listings/'+locale+'/'+slot,'DELETE');
      for(const {buffer:png} of files){
        const url=uploadBase+'/edits/'+edit+'/listings/'+locale+'/'+slot+'?uploadType=resumable';
        const init=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'X-Upload-Content-Type':'image/png','X-Upload-Content-Length':String(png.length),'Content-Length':'0'},body:'',signal:AbortSignal.timeout(60000)});
        const initBody=await init.text();
        if(!init.ok)throw Error('Tablet upload init HTTP '+init.status);
        const session=init.headers.get('location');
        assert.ok(session&&new URL(session).protocol==='https:','Invalid upload session');
        const put=await fetch(session,{method:'PUT',headers:{'Content-Type':'image/png','Content-Length':String(png.length)},body:png,signal:AbortSignal.timeout(90000)});
        const raw=await put.text();
        if(!put.ok)throw Error('Tablet upload HTTP '+put.status);
        const image=JSON.parse(raw).image;
        assert.ok(image?.id,'Provider did not return image ID');
      }
    }
    verify(before,await capture(edit));
    await api('/edits/'+edit+':commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW','POST','{}');
    edit=null;
    console.log('Play edit committed');
    edit=await open();
    verify(before,await capture(edit));
  } finally{
    if(edit)await api('/edits/'+edit,'DELETE');
  }
}
try{
  await publish();
  console.log('Verified 24 screenshots and feature graphic in Play');
}catch(e){
  console.error(e.code==='ERR_ASSERTION'?'Play listing verification failed':/^(Production|POST|GET|DELETE|Tablet)/.test(e.message)?e.message:'Play operation failed');
  process.exitCode=1;
}
