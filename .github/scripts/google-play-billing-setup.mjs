// Guarded Google Play billing setup for Pack One. Runs only from the protected
// google-play-billing-setup workflow with short-lived Workload Identity tokens.
// Output is sanitized: booleans, states, public prices and resource names only.
// Never print a key, token, secret payload or provider response body.
import fs from 'node:fs';
import {randomBytes} from 'node:crypto';

const PROJECT='pack-one';
// Matches the reviewed Workload Identity provider (projects/77537515004/...).
const PROJECT_NUMBER='77537515004';
const PACKAGE='pro.packone.app';
const PRODUCT='pro.packone.app.elite.monthly';
const BASE_PLAN='monthly';
const RUNTIME_SA_ID='packone-play-billing';
const PUSH_SA_ID='packone-play-rtdn-push';
const RUNTIME_SA=`${RUNTIME_SA_ID}@${PROJECT}.iam.gserviceaccount.com`;
const PUSH_SA=`${PUSH_SA_ID}@${PROJECT}.iam.gserviceaccount.com`;
const TOPIC='play-billing-rtdn';
const SUBSCRIPTION='play-billing-rtdn-push';
const ENDPOINT='https://api.packone.pro/growth/v1/google-play-subscriptions/notifications';
const PLAY_PUBLISHER='serviceAccount:google-play-developer-notifications@system.gserviceaccount.com';
export const SECRETS=Object.freeze({serviceAccount:'packone-play-billing-sa-json',tokenKeys:'packone-play-billing-token-keys'});
export const OPERATIONS=Object.freeze(['inspect','provision-runtime','configure-catalog']);
const US_PRICE=Object.freeze({currencyCode:'USD',units:'7',nanos:0});
const LISTING=Object.freeze({languageCode:'en-US',title:'Pack One Elite',
  benefits:['Choose any sets for unlimited practice','Unlimited Powered Cube','No display ads'],
  description:'Choose one set or combine several for unlimited practice, play unlimited Powered Cube, and browse without display ads.'});

export function parseSetupRequest(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['operation','reason'].includes(k))
    ||!OPERATIONS.includes(value.operation)||typeof value.reason!=='string'||!value.reason.trim())
    throw Error('Invalid Google Play billing setup request.');
  return value.operation;
}

// Google error reasons (e.g. SERVICE_DISABLED, IAM_PERMISSION_DENIED) are
// non-secret enum values; messages and bodies are never printed.
function failure(step,status,reason){return Object.assign(Error(`Google Play billing setup failed at ${step}${status?` (HTTP ${status}${reason?' '+reason:''})`:''}.`),{status,reason});}
async function errorReason(response){
  try{const e=(await response.json()).error||{};
    const r=(e.details||[]).map(d=>d.reason).find(x=>typeof x==='string')||e.status;
    return typeof r==='string'&&/^[A-Z_]{2,64}$/.test(r)?r:null;}catch{return null;}
}
async function call(step,token,url,{method='GET',body,allow=[]}={}) {
  let response;
  try {
    response=await fetch(url,{method,redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{authorization:'Bearer '+token,accept:'application/json',...(body===undefined?{}:{'content-type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body)});
  } catch {throw failure(step);}
  if(allow.includes(response.status))return {status:response.status,body:null};
  if(!response.ok)throw failure(step,response.status,await errorReason(response));
  const text=await response.text();
  return {status:response.status,body:text?JSON.parse(text):{}};
}
const exists=async(step,token,url)=>(await call(step,token,url,{allow:[404]})).status!==404;
const b64=value=>Buffer.from(value).toString('base64');

async function inspect(cloud,play) {
  const wanted=['iam.serviceAccounts.create','iam.serviceAccounts.get','iam.serviceAccountKeys.create',
    'iam.serviceAccounts.setIamPolicy','secretmanager.secrets.create','secretmanager.versions.add',
    'secretmanager.versions.access','pubsub.topics.create','pubsub.topics.setIamPolicy','pubsub.subscriptions.create'];
  let granted=null,permissionError=null;
  try{granted=(await call('project permissions',cloud,`https://cloudresourcemanager.googleapis.com/v1/projects/${PROJECT}:testIamPermissions`,
    {method:'POST',body:{permissions:wanted}})).body.permissions||[];}
  catch(error){permissionError=`${error.status||'network'}${error.reason?' '+error.reason:''}`;}
  const sa=`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/`;
  const sm=`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/`;
  const ps=`https://pubsub.googleapis.com/v1/projects/${PROJECT}/`;
  const safe=async(fn)=>{try{return await fn();}catch(error){return `error:${error.status||'network'}${error.reason?' '+error.reason:''}`;}};
  const product=await safe(async()=>{
    const r=await call('catalog read',play,`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/subscriptions/${PRODUCT}`,{allow:[404]});
    if(r.status===404)return 'absent';
    return (r.body.basePlans||[]).map(p=>({basePlanId:p.basePlanId,state:p.state,period:p.autoRenewingBasePlanType?.billingPeriodDuration||null,
      regions:(p.regionalConfigs||[]).map(c=>`${c.regionCode}:${c.price?.currencyCode} ${c.price?.units||0}.${String(Math.round((c.price?.nanos||0)/1e7)).padStart(2,'0')}`)}));
  });
  const conversion=await safe(async()=>{
    const r=(await call('price conversion',play,`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}/pricing:convertRegionPrices`,
      {method:'POST',body:{price:US_PRICE}})).body;
    const ca=r.convertedRegionPrices?.CA?.price;
    return {regionVersion:r.regionVersion?.version||null,canada:ca?`${ca.currencyCode} ${ca.units||0}.${String(Math.round((ca.nanos||0)/1e7)).padStart(2,'0')}`:null};
  });
  return {
    cloudPermissions:granted?Object.fromEntries(wanted.map(p=>[p,granted.includes(p)])):`unavailable:${permissionError}`,
    runtimeServiceAccount:await safe(()=>exists('runtime account',cloud,sa+RUNTIME_SA)),
    pushServiceAccount:await safe(()=>exists('push account',cloud,sa+PUSH_SA)),
    secrets:Object.fromEntries(await Promise.all(Object.values(SECRETS).map(async n=>[n,await safe(()=>exists('secret',cloud,sm+n))]))),
    topic:await safe(()=>exists('topic',cloud,ps+'topics/'+TOPIC)),
    subscription:await safe(()=>exists('subscription',cloud,ps+'subscriptions/'+SUBSCRIPTION)),
    catalog:product,conversion,
  };
}

async function ensureServiceAccount(cloud,id,displayName) {
  const email=`${id}@${PROJECT}.iam.gserviceaccount.com`;
  if(!await exists('service account',cloud,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${email}`))
    await call('service account create',cloud,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts`,
      {method:'POST',body:{accountId:id,serviceAccount:{displayName}}});
  return (await call('service account read',cloud,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${email}`)).body;
}
async function ensureSecret(cloud,name,produce) {
  const url=`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${name}`;
  if(await exists('secret',cloud,url)) {
    const versions=(await call('secret versions',cloud,url+'/versions?filter=state:ENABLED&pageSize=1')).body.versions||[];
    if(versions.length)return 'existing';
  } else {
    await call('secret create',cloud,`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets?secretId=${name}`,
      {method:'POST',body:{replication:{automatic:{}},labels:{app:'pack-one',purpose:'play-billing'}}});
  }
  await call('secret version',cloud,url+':addVersion',{method:'POST',body:{payload:{data:b64(await produce())}}});
  return 'created';
}
async function addBinding(step,cloud,resource,role,member) {
  const policy=(await call(step+' read',cloud,resource+':getIamPolicy',{method:'POST',body:{}})).body;
  const bindings=policy.bindings||[];
  let binding=bindings.find(b=>b.role===role&&!b.condition);
  if(binding?.members?.includes(member))return 'existing';
  if(binding)binding.members.push(member);else bindings.push({role,members:[member]});
  await call(step+' write',cloud,resource+':setIamPolicy',{method:'POST',body:{policy:{...policy,bindings}}});
  return 'added';
}

async function provision(cloud) {
  const project={projectNumber:PROJECT_NUMBER};
  await ensureServiceAccount(cloud,RUNTIME_SA_ID,'Pack One Play billing runtime');
  const push=await ensureServiceAccount(cloud,PUSH_SA_ID,'Pack One Play RTDN push identity');
  const result={};
  result.serviceAccountKey=await ensureSecret(cloud,SECRETS.serviceAccount,async()=>{
    const key=(await call('runtime key',cloud,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${RUNTIME_SA}/keys`,
      {method:'POST',body:{privateKeyType:'TYPE_GOOGLE_CREDENTIALS_FILE',keyAlgorithm:'KEY_ALG_RSA_2048'}})).body;
    return Buffer.from(key.privateKeyData,'base64').toString('utf8');
  });
  result.tokenKeys=await ensureSecret(cloud,SECRETS.tokenKeys,async()=>JSON.stringify({k1:randomBytes(32).toString('base64url')}));
  const ps=`https://pubsub.googleapis.com/v1/projects/${PROJECT}/`;
  if(!await exists('topic',cloud,ps+'topics/'+TOPIC))await call('topic create',cloud,ps+'topics/'+TOPIC,{method:'PUT',body:{labels:{app:'pack-one'}}});
  result.playPublisher=await addBinding('topic policy',cloud,ps+'topics/'+TOPIC,'roles/pubsub.publisher',PLAY_PUBLISHER);
  // Pub/Sub's service agent signs the push OIDC token as the push identity.
  result.pushTokenCreator=await addBinding('push identity policy',cloud,
    `https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${PUSH_SA}`,'roles/iam.serviceAccountTokenCreator',
    `serviceAccount:service-${project.projectNumber}@gcp-sa-pubsub.iam.gserviceaccount.com`);
  if(!await exists('subscription',cloud,ps+'subscriptions/'+SUBSCRIPTION)) {
    await call('subscription create',cloud,ps+'subscriptions/'+SUBSCRIPTION,{method:'PUT',body:{
      topic:`projects/${PROJECT}/topics/${TOPIC}`,ackDeadlineSeconds:60,messageRetentionDuration:'604800s',
      pushConfig:{pushEndpoint:ENDPOINT,oidcToken:{serviceAccountEmail:PUSH_SA,audience:ENDPOINT}},
      retryPolicy:{minimumBackoff:'10s',maximumBackoff:'600s'},labels:{app:'pack-one'}}});
    result.subscription='created';
  } else result.subscription='existing';
  result.rtdnTopic=`projects/${PROJECT}/topics/${TOPIC}`;
  result.pushIdentity={email:PUSH_SA,subjectPresent:/^[0-9]{10,40}$/.test(push.uniqueId||'')};
  return result;
}

const sameMoney=(a,b)=>a&&b&&a.currencyCode===b.currencyCode&&String(a.units||'0')===String(b.units||'0')&&Number(a.nanos||0)===Number(b.nanos||0);
async function configureCatalog(play) {
  const root=`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
  const conversion=(await call('price conversion',play,root+'/pricing:convertRegionPrices',{method:'POST',body:{price:US_PRICE}})).body;
  const version=conversion.regionVersion?.version;
  const canada=conversion.convertedRegionPrices?.CA?.price;
  if(!version||!canada||canada.currencyCode!=='CAD')throw failure('price conversion result');
  let current=(await call('catalog read',play,`${root}/subscriptions/${PRODUCT}`,{allow:[404]}));
  let created=false;
  if(current.status===404) {
    const body={packageName:PACKAGE,productId:PRODUCT,listings:[LISTING],basePlans:[{basePlanId:BASE_PLAN,
      autoRenewingBasePlanType:{billingPeriodDuration:'P1M'},
      regionalConfigs:[{regionCode:'US',newSubscriberAvailability:true,price:US_PRICE},
        {regionCode:'CA',newSubscriberAvailability:true,price:canada}]}]};
    await call('catalog create',play,`${root}/subscriptions?productId=${encodeURIComponent(PRODUCT)}&regionsVersion.version=${encodeURIComponent(version)}`,
      {method:'POST',body});
    created=true;
    current=await call('catalog read',play,`${root}/subscriptions/${PRODUCT}`);
  }
  const plans=current.body.basePlans||[];
  const plan=plans.find(p=>p.basePlanId===BASE_PLAN);
  // Never silently reprice or restructure an existing live catalog entry.
  if(plans.length!==1||!plan||plan.autoRenewingBasePlanType?.billingPeriodDuration!=='P1M'||plan.prepaidBasePlanType||plan.installmentsBasePlanType)
    throw failure('existing catalog shape');
  const us=(plan.regionalConfigs||[]).find(c=>c.regionCode==='US');
  if(!sameMoney(us?.price,US_PRICE))throw failure('existing US price');
  const offers=(await call('offers',play,`${root}/subscriptions/${PRODUCT}/basePlans/${BASE_PLAN}/offers`)).body.subscriptionOffers||[];
  if(offers.length)throw failure('unexpected offers');
  let activated=false;
  if(plan.state==='DRAFT') {
    await call('activate',play,`${root}/subscriptions/${PRODUCT}/basePlans/${BASE_PLAN}:activate`,
      {method:'POST',body:{packageName:PACKAGE,productId:PRODUCT,basePlanId:BASE_PLAN}});
    activated=true;
  } else if(plan.state!=='ACTIVE')throw failure('base plan state');
  return {created,activated,regionsVersion:version,regions:(plan.regionalConfigs||[]).map(c=>c.regionCode).sort(),offers:0};
}

if(import.meta.url===`file://${process.argv[1]}`) {
  const operation=parseSetupRequest(JSON.parse(fs.readFileSync('.github/google-play-billing-setup-request.json','utf8')));
  const cloud=process.env.CLOUD_ACCESS_TOKEN,play=process.env.PLAY_ACCESS_TOKEN;
  if(!cloud||!play)throw Error('Short-lived Google access tokens are required.');
  const result=operation==='inspect'?await inspect(cloud,play):operation==='provision-runtime'?await provision(cloud):await configureCatalog(play);
  console.log(JSON.stringify({operation,result},null,2));
}
