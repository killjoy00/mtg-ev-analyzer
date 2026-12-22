import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createPrivateKey,sign} from 'node:crypto';
import {readTestFlightDistribution} from './testflight-distribution.mjs';
import {readSponsorshipRelease} from '../../scripts/sponsorship-release-control.mjs';

const app='6814318676';
const version='1.9.2';
const disclosure='Pack One supports contextual sponsorships on the Daily home screen, results and leaderboards. No direct sponsor campaign is active in this submission. When booked, the Daily header identifies the sponsor. The information button on the banner and result card explains selection and provides an email reporting option. Paid ad-free members do not see these placements. Sponsors have no role in card choices or scoring. There is no new advertising SDK.';
const whatsNew='Each Flashback Draft has its own leaderboard. Your best three Daily scores count for the whole event. When it ends, you can find your final rank under Past rankings in My Pack One.';
function check(condition,reason){if(!condition)throw Error(reason);}
function id(row){
  check(typeof row?.id==='string'&&/^[a-zA-Z0-9-]+$/.test(row.id),'Missing provider reference.');
  return row.id;
}
function rows(page){
  check(Array.isArray(page?.data)&&!page.links?.next,'Unexpected provider page.');
  return page.data;
}
function only(list){check(list.length===1,'Expected exactly one match.');return list[0];}
const rel=(type,value)=>({data:{type,id:value}});
export function validateRequest(r){
  const pinned=r?.operation==='release'||(r&&Object.hasOwn(r,'territory_digest'));
  const keys=pinned?'build,operation,reason,territory_digest,version':'build,operation,reason,version';
  check(r&&Object.keys(r).sort().join(',')===keys&&
    (!pinned||typeof r.territory_digest==='string'&&/^[a-f0-9]{64}$/.test(r.territory_digest))&&
    ['submit','release','status'].includes(r.operation)&&r.version===version&&
    typeof r.build==='string'&&/^\d{6,9}$/.test(r.build)&&Number(r.build)>101557&&
    typeof r.reason==='string'&&r.reason.trim().length>=30,'Invalid exact-build request.');
}
export async function run(r,api){
  validateRequest(r);
  const root='/v1/apps/'+app;
  check((await api(root)).data?.attributes?.bundleId==='pro.packone.app','Unexpected application.');
  const versions=rows(await api(root+'/appStoreVersions?filter[platform]=IOS&limit=200'));
  const v=only(versions.filter(x=>x.attributes.platform==='IOS'&&x.attributes.versionString===version));
  const path='/v1/appStoreVersions/'+id(v);
  const state=x=>x.attributes.appVersionState??x.attributes.appStoreState;
  async function verifySelected(){
    const build=(await api(path+'/build')).data;
    check(build?.attributes?.version===r.build&&build.attributes.processingState==='VALID'&&
      build.attributes.buildAudienceType==='APP_STORE_ELIGIBLE','Expected signed eligible build is not attached.');
    return id(build);
  }
  const buildId=await verifySelected();
  if(r.operation==='status')return {state:state(v),build:r.build};
  async function verifyVersion(states){
    const x=(await api(path)).data;
    check(id(x)===v.id&&x.attributes.versionString===version&&x.attributes.platform==='IOS'&&
      states.includes(state(x))&&x.attributes.releaseType==='MANUAL','Unexpected version, release mode or review state.');
    check(await verifySelected()===buildId,'Build selection changed.');
  }
  if(r.operation==='release'){
    await verifyVersion(['PENDING_DEVELOPER_RELEASE']);
    await api('/v1/appStoreVersionReleaseRequests','POST',{data:{type:'appStoreVersionReleaseRequests',relationships:{appStoreVersion:rel('appStoreVersions',v.id)}}});
    return {releaseRequested:true,build:r.build,state:state((await api(path)).data)};
  }
  const editable=['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW'];
  check(editable.includes(state(v)),'Version is not editable.');
  const beta=await readTestFlightDistribution(api,buildId);
  check(beta.verified&&beta.groupListComplete&&beta.internalBuildState==='IN_BETA_TESTING'&&
    beta.groups.some(g=>g.isInternalGroup===true),'Missing internal TestFlight verification.');
  const open=rows(await api(root+'/reviewSubmissions?filter[platform]=IOS&limit=200')).filter(s=>s.attributes.state!=='COMPLETE');
  const items=async sid=>rows(await api('/v1/reviewSubmissions/'+sid+'/items?include=appStoreVersion&limit=50'));
  function exactItem(list){
    const item=only(list);
    check(item.attributes.state==='READY_FOR_REVIEW'&&item.relationships?.appStoreVersion?.data?.id===v.id,
      'Submission does not contain only the reviewed version.');
  }
  let sid;
  if(open.length){
    const draft=only(open);
    check(draft.attributes.state==='READY_FOR_REVIEW'&&draft.attributes.platform==='IOS','Another submission is in progress.');
    sid=id(draft);
    exactItem(await items(sid));
  }
  const detail=async()=>(await api(path+'/appStoreReviewDetail')).data;
  const d=await detail();
  const loc=async()=>only(rows(await api(path+'/appStoreVersionLocalizations?limit=200')).filter(l=>l.attributes.locale==='en-US'));
  const l=await loc();
  check(id(l)&&id(d)&&d.attributes.contactEmail&&d.attributes.contactPhone&&
    (!d.attributes.demoAccountRequired||(d.attributes.demoAccountName&&d.attributes.demoAccountPassword)),
    'Review contact or required review access is incomplete.');
  const notes=d.attributes.notes||'';
  const updated=notes.includes(disclosure)?notes:[notes,disclosure].filter(Boolean).join('\n\n');
  check(updated.length<=4000,'Review notes require editing.');
  if(v.attributes.releaseType!=='MANUAL')await api(path,'PATCH',{data:{type:'appStoreVersions',id:v.id,attributes:{releaseType:'MANUAL'}}});
  await verifyVersion(editable);
  if(!l.attributes.whatsNew?.trim())await api('/v1/appStoreVersionLocalizations/'+l.id,'PATCH',
    {data:{type:'appStoreVersionLocalizations',id:l.id,attributes:{whatsNew}}});
  if(notes!==updated)await api('/v1/appStoreReviewDetails/'+d.id,'PATCH',
    {data:{type:'appStoreReviewDetails',id:d.id,attributes:{notes:updated}}});
  check((await detail()).attributes.notes===updated&&(await loc()).attributes.whatsNew?.trim(),'Release metadata did not persist.');
  if(!sid){
    const sub=(await api('/v1/reviewSubmissions','POST',{data:{type:'reviewSubmissions',attributes:{platform:'IOS'},relationships:{app:rel('apps',app)}}})).data;
    sid=id(sub);
    check(sub.attributes.state==='READY_FOR_REVIEW','Unexpected new draft state.');
    await api('/v1/reviewSubmissionItems','POST',{data:{type:'reviewSubmissionItems',relationships:{
      reviewSubmission:rel('reviewSubmissions',sid),appStoreVersion:rel('appStoreVersions',v.id)}}});
  }
  await verifyVersion(editable);
  exactItem(await items(sid));
  const submission='/v1/reviewSubmissions/'+sid;
  await api(submission,'PATCH',{data:{type:'reviewSubmissions',id:sid,attributes:{submitted:true}}});
  const result=(await api(submission)).data;
  check(['WAITING_FOR_REVIEW','IN_REVIEW','COMPLETING','COMPLETE'].includes(result.attributes.state),'Review state needs readback. Do not submit again.');
  return {build:r.build,state:result.attributes.state,releaseMode:'MANUAL'};
}

export function reviewedStoreRequest(env,root='.'){
  const json=file=>JSON.parse(readFileSync(join(root,file),'utf8'));
  check(env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='push'&&
    env.GITHUB_REPOSITORY==='killjoy00/mtg-ev-analyzer'&&json('mobile/store-release.json').appStoreVersion===version,
    'Expected the reviewed release on the main branch.');
  const r=json('.github/ios-reviewed-store.json');
  validateRequest(r);
  const {delivery}=readSponsorshipRelease(root);
  // A separately approved website campaign can continue through Apple review and manual release.
  // Preserve the original submission restriction and never enable native placements here.
  check(delivery==='0'||(delivery==='web-only'&&['status','release'].includes(r.operation)),
    'Store operation requires mobile delivery off and initial submission requires all app and web delivery off.');
  return r;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const r=reviewedStoreRequest(process.env);
  const now=Math.floor(Date.now()/1000);
  const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const input=enc({alg:'ES256',kid:process.env.ASC_KEY_ID.trim(),typ:'JWT'})+'.'+enc({iss:process.env.ASC_ISSUER_ID.trim(),aud:'appstoreconnect-v1',iat:now,exp:now+600});
  const token=input+'.'+sign('sha256',Buffer.from(input),{key:createPrivateKey(process.env.ASC_PRIVATE_KEY),dsaEncoding:'ieee-p1363'}).toString('base64url');
  async function api(path,method='GET',body){
    const response=await fetch('https://api.appstoreconnect.apple.com'+path,{method,redirect:'error',
      headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
    // Provider bodies can contain private review details. Print only operation and status.
    const doc=response.status===204?{}:await response.json().catch(()=>({}));
    const code=doc.errors?.[0]?.code;
    if(!response.ok)throw Error([method,path.split('/')[2],response.status,/^[A-Z0-9_.]{1,80}$/.test(code||'')?code:''].join(' '));
    return doc;
  }
  console.log(JSON.stringify(await run(r,api)));
}
