// Owner-approved copy-only metadata request. Never create versions, attach builds, submit Apple review, or touch artwork/tracks.
import {createPrivateKey,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
export const copy=JSON.parse(readFileSync(new URL('../pack-one-store-copy-en-US.json',import.meta.url),'utf8'));
export const requestSpec=JSON.parse(readFileSync(new URL('../store-listing-copy-request.json',import.meta.url),'utf8'));
const appId='6814318676',bundleId='pro.packone.app';
export function validate(spec=requestSpec,c=copy){
  const {apple,googlePlay,locale}=c;
  const keys=['appleVersion','locale','operation','platform','reason',...(spec.platform==='google-play'?['playProductionVersionCode']:[])].sort();
  if(JSON.stringify(Object.keys(spec).sort())!==JSON.stringify(keys))throw Error('Unexpected request keys');
  if(spec.operation!=='update-en-us-store-listing-copy'||spec.locale!=='en-US'||locale!==spec.locale||!['apple','google-play'].includes(spec.platform)||typeof spec.reason!=='string'||!spec.reason.trim())throw Error('Invalid request');
  if(spec.platform==='apple'&&(!/^\d+\.\d+$/.test(spec.appleVersion)||spec.appleVersion!==apple.version))throw Error('Unpinned Apple version');
  if(spec.platform==='google-play'&&(spec.appleVersion!==null||typeof spec.playProductionVersionCode!=='string'||!/^\d{1,10}$/.test(spec.playProductionVersionCode)))throw Error('Google request must pin its published production code and not target Apple');
  if(apple.name!=='Pack One'||apple.subtitle!=='Daily Limited Draft Challenge'||googlePlay.title!=='Pack One: Draft Challenge')throw Error('Unexpected title/subtitle');
  for(const [v,max] of [[apple.name,30],[apple.subtitle,30],[apple.promotionalText,170],[apple.keywords,100],[apple.description,4000],[googlePlay.title,30],[googlePlay.shortDescription,80],[googlePlay.fullDescription,4000]])if(typeof v!=='string'||!v.trim()||Buffer.byteLength(v,'utf8')>max)throw Error('Invalid copy length');
  for(const k of ['pack1','pack 1','p1p1'])if(!apple.keywords.split(',').includes(k))throw Error('Missing search alias');
  if(/\b(model|models)\b/i.test(apple.description+' '+googlePlay.fullDescription+' '+apple.promotionalText))throw Error('Owner excluded model wording');
  if(/\b(decklist|rarity|sets|magic|mtg|wizards)\b/i.test(apple.keywords))throw Error('Unapproved keyword');
  for(const d of [apple.description,googlePlay.fullDescription])for(const phrase of ['Eight picks. What would you take?','Three free Dailies every day','No account needed to play.','100 points','up to 95 points',"Scores aren't win rates",'Unlimited regular Draft Run practice','Unlimited Powered Cube practice','Custom Practice','Pack One is unofficial and is not endorsed by Wizards of the Coast.','https://packone.pro/terms/'])if(!d.includes(phrase))throw Error('Missing approved copy element');
  if(!apple.description.includes('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/'))throw Error('Apple EULA missing');
  if(/\bAndroid\b|Google Play/.test(apple.description))throw Error('Cross-store wording');
}
async function http(url,token,{method='GET',body}={}){
  const r=await fetch(url,{method,headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});
  const raw=await r.text();
  // Provider error bodies can contain private information. Do not emit them.
  if(!r.ok)throw Error(method+' provider request failed: HTTP '+r.status);
  return raw?JSON.parse(raw):null;
}
export async function applyApple(asc,version,apple=copy.apple){
  const app=await asc('/v1/apps/'+appId+'?fields%5Bapps%5D=bundleId');
  if(app.data?.attributes?.bundleId!==bundleId)throw Error('Wrong Apple bundle');
  const versions=await asc('/v1/apps/'+appId+'/appStoreVersions?filter%5Bplatform%5D=IOS&limit=200');
  const matches=(versions.data||[]).filter(x=>x.attributes?.versionString===version&&x.attributes?.platform==='IOS');
  if(matches.length!==1)throw Error('Pinned Apple version missing or ambiguous');
  const v=matches[0],state=v.attributes?.appVersionState||v.attributes?.appStoreState;
  if(state!=='PREPARE_FOR_SUBMISSION')throw Error('Pinned Apple version no longer in prepare-for-submission');
  // Verify the dedicated privacy URL before removing its duplicate description line.
  const infos=await asc('/v1/apps/'+appId+'/appInfos?limit=200');
  const infoCandidates=(infos.data||[]).filter(x=>(x.attributes?.appStoreState||x.attributes?.appInfoState)==='PREPARE_FOR_SUBMISSION');
  const candidates=infoCandidates.length?infoCandidates:(infos.data||[]);
  let privacyVerified=false;
  for(const info of candidates){
    const ls=await asc('/v1/appInfos/'+encodeURIComponent(info.id)+'/appInfoLocalizations?limit=200');
    if((ls.data||[]).some(l=>l.attributes?.locale==='en-US'&&l.attributes?.privacyPolicyUrl==='https://packone.pro/privacy/'&&l.attributes?.name===apple.name&&l.attributes?.subtitle===apple.subtitle))privacyVerified=true;
  }
  if(!privacyVerified)throw Error('Dedicated privacy URL/name/subtitle not verified');
  const ls=await asc('/v1/appStoreVersions/'+encodeURIComponent(v.id)+'/appStoreVersionLocalizations?limit=200');
  const locs=(ls.data||[]).filter(x=>x.attributes?.locale==='en-US');
  if(locs.length!==1)throw Error('Apple localization missing or ambiguous');
  const loc=locs[0],path='/v1/appStoreVersionLocalizations/'+encodeURIComponent(loc.id);
  const attrs={description:apple.description,keywords:apple.keywords,promotionalText:apple.promotionalText};
  const prior=(await asc(path)).data?.attributes;
  if(!prior)throw Error('Apple prior localization missing');
  const change=Object.entries(attrs).some(([k,val])=>prior[k]!==val);
  // Re-read the version immediately before any write; never patch an in-review version.
  const fresh=(await asc('/v1/appStoreVersions/'+encodeURIComponent(v.id))).data?.attributes;
  if((fresh?.appVersionState||fresh?.appStoreState)!=='PREPARE_FOR_SUBMISSION'||fresh.versionString!==version)throw Error('Apple state changed during preflight');
  if(change)await asc(path,{method:'PATCH',body:{data:{type:'appStoreVersionLocalizations',id:loc.id,attributes:attrs}}});
  const after=(await asc(path)).data?.attributes;
  for(const [k,val] of Object.entries(attrs))if(after?.[k]!==val)throw Error('Apple metadata read-back mismatch: '+k);
  for(const k of ['whatsNew','marketingUrl','supportUrl'])if(after?.[k]!==prior[k])throw Error('Unrelated Apple field changed: '+k);
  return {platform:'apple',version,state,fields:Object.keys(attrs),changed:change,privacyVerified,verified:true,submitted:false,released:false};
}
export async function applyPlay(play,expectedCode,googlePlay=copy.googlePlay){
  // Verify the exact published production version without creating an edit.
  // An unknown state or an in-review/rejected/unpublished release blocks writes.
  const lifecycle=await play('/tracks/production/releases');
  if(!Array.isArray(lifecycle?.releases)||!lifecycle.releases.length)throw Error('Play production lifecycle unavailable');
  if(lifecycle.releases.some(r=>r.track!=='production'||r.releaseLifecycleState!=='RELEASE_LIFECYCLE_STATE_PUBLISHED'))throw Error('Play production lane is not fully published');
  if(!lifecycle.releases.some(r=>Array.isArray(r.activeArtifacts)&&r.activeArtifacts.some(a=>String(a.versionCode)===expectedCode)))throw Error('Expected production version is not published');
  // Only the approved listing is modified. Commit must fail rather than cancel a review.
  let edit='';
  try{
    edit=(await play('/edits',{method:'POST',body:{}})).id;
    if(!edit)throw Error('Missing Play edit');
    const path='/edits/'+encodeURIComponent(edit)+'/listings/en-US';
    const prior=await play(path);
    if(prior.language!=='en-US'||prior.title!==googlePlay.title)throw Error('Play listing baseline changed');
    const attrs={language:'en-US',...googlePlay,...(typeof prior.video==='string'?{video:prior.video}:{})};
    const changed=Object.entries(attrs).some(([k,val])=>prior[k]!==val);
    if(changed){
      await play(path,{method:'PUT',body:attrs});
      const pending=await play(path);
      for(const [k,val] of Object.entries(attrs))if(pending[k]!==val)throw Error('Pending Play read-back mismatch: '+k);
      // Normal review of the approved text only, if required by Play. Never cancel an existing review or retry using default commit behavior.
      await play('/edits/'+encodeURIComponent(edit)+':commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW',{method:'POST'});
      edit='';
    }
    if(edit){await play('/edits/'+encodeURIComponent(edit),{method:'DELETE'});edit='';}
    edit=(await play('/edits',{method:'POST',body:{}})).id;
    if(!edit)throw Error('Missing Play verification edit');
    const after=await play('/edits/'+encodeURIComponent(edit)+'/listings/en-US');
    for(const [k,val] of Object.entries(attrs))if(after[k]!==val)throw Error('Committed Play read-back mismatch: '+k);
    return {platform:'google-play',productionVersionCode:expectedCode,fields:['title','shortDescription','fullDescription'],changed,verified:true,trackChanges:false,publication:'not established by metadata read-back'};
  }finally{if(edit)await play('/edits/'+encodeURIComponent(edit),{method:'DELETE'});}
}
async function main(){
  validate();
  if(requestSpec.platform==='apple'){
    const {ASC_KEY_ID:kid,ASC_ISSUER_ID:iss,ASC_PRIVATE_KEY:key}=process.env;
    if(!kid||!iss||!key)throw Error('Protected Apple credentials required');
    const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url'),now=Math.floor(Date.now()/1000);
    const unsigned=b64({alg:'ES256',kid,typ:'JWT'})+'.'+b64({iss,aud:'appstoreconnect-v1',iat:now,exp:now+900});
    const token=unsigned+'.'+sign('sha256',Buffer.from(unsigned),{key:createPrivateKey(key),dsaEncoding:'ieee-p1363'}).toString('base64url');
    console.log(JSON.stringify(await applyApple((path,options)=>http('https://api.appstoreconnect.apple.com'+path,token,options),requestSpec.appleVersion)));
  }else{
    const token=process.env.PLAY_ACCESS_TOKEN;
    if(!token)throw Error('Protected Play credentials required');
    console.log(JSON.stringify(await applyPlay((path,options)=>http('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+bundleId+path,token,options),requestSpec.playProductionVersionCode)));
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url))await main();
