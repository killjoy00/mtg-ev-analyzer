// Guarded Google Play billing setup for Pack One. Runs only from the protected
// google-play-billing-setup workflow with short-lived Workload Identity tokens.
// Output is sanitized: booleans, states, public prices and resource names only.
// Never print a key, token, secret payload or provider response body.
import fs from 'node:fs';
import {randomBytes,createPrivateKey,sign} from 'node:crypto';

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
export const OPERATIONS=Object.freeze(['inspect','provision-runtime','configure-catalog','provision-and-configure-catalog','verify-runtime-access']);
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
// IAM and Pub/Sub are eventually consistent: a resource created moments ago
// can still read as 404. Retry only NOT_FOUND, briefly, then fail closed.
async function settle(fn,attempts=8){
  for(let i=0;;i++){
    try{return await fn();}
    catch(error){if(error.status!==404||i>=attempts-1)throw error;await new Promise(r=>setTimeout(r,3000*(i+1)));}
  }
}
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
  return (await settle(()=>call('service account read',cloud,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${email}`))).body;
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
// Pub/Sub reads IAM policy with GET; IAM service accounts use POST.
async function addBinding(step,cloud,resource,role,member,{readMethod='POST'}={}) {
  const policy=(await settle(()=>call(step+' read',cloud,resource+':getIamPolicy',
    readMethod==='GET'?{}:{method:'POST',body:{}}))).body;
  const bindings=policy.bindings||[];
  let binding=bindings.find(b=>b.role===role&&!b.condition);
  if(binding?.members?.includes(member))return 'existing';
  if(binding)binding.members.push(member);else bindings.push({role,members:[member]});
  await call(step+' write',cloud,resource+':setIamPolicy',{method:'POST',body:{policy:{...policy,bindings}}});
  return 'added';
}

// Enable a required Google API through Service Usage and wait for the
// long-running operation. Idempotent: an enabled service returns done.
async function enableService(cloud,service) {
  const op=(await call('enable '+service,cloud,`https://serviceusage.googleapis.com/v1/projects/${PROJECT}/services/${service}:enable`,
    {method:'POST',body:{}})).body;
  for(let i=0;i<30&&op.name&&!op.done;i++){
    await new Promise(r=>setTimeout(r,4000));
    Object.assign(op,(await call('enable wait',cloud,`https://serviceusage.googleapis.com/v1/${op.name}`)).body);
  }
  if(op.error||(op.name&&!op.done))throw failure('enable '+service);
  return 'enabled';
}

// Each step reports its own sanitized outcome; dependent steps are skipped
// rather than attempted after a failed prerequisite. Exit is non-zero if any
// step failed, so a partial setup is never reported as complete.
async function provision(cloud) {
  const result={},failed=[];
  const step=async(name,fn,needs=[])=>{
    if(needs.some(n=>failed.includes(n))){result[name]='skipped';failed.push(name);return;}
    try{result[name]=await fn();}
    catch(error){result[name]=`error:${error.status||'network'}${error.reason?' '+error.reason:''}`;failed.push(name);}
  };
  let push=null;
  await step('pubsubApi',()=>enableService(cloud,'pubsub.googleapis.com'));
  await step('runtimeAccount',async()=>{await ensureServiceAccount(cloud,RUNTIME_SA_ID,'Pack One Play billing runtime');return 'ready';});
  await step('pushAccount',async()=>{push=await ensureServiceAccount(cloud,PUSH_SA_ID,'Pack One Play RTDN push identity');return 'ready';});
  await step('serviceAccountKey',()=>ensureSecret(cloud,SECRETS.serviceAccount,async()=>{
    const key=(await settle(()=>call('runtime key',cloud,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${RUNTIME_SA}/keys`,
      {method:'POST',body:{privateKeyType:'TYPE_GOOGLE_CREDENTIALS_FILE',keyAlgorithm:'KEY_ALG_RSA_2048'}}))).body;
    return Buffer.from(key.privateKeyData,'base64').toString('utf8');
  }),['runtimeAccount']);
  await step('tokenKeys',()=>ensureSecret(cloud,SECRETS.tokenKeys,async()=>JSON.stringify({k1:randomBytes(32).toString('base64url')})));
  const ps=`https://pubsub.googleapis.com/v1/projects/${PROJECT}/`;
  await step('topic',async()=>{
    if(await exists('topic',cloud,ps+'topics/'+TOPIC))return 'existing';
    await call('topic create',cloud,ps+'topics/'+TOPIC,{method:'PUT',body:{labels:{app:'pack-one'}}});return 'created';
  },['pubsubApi']);
  await step('playPublisher',()=>addBinding('topic policy',cloud,ps+'topics/'+TOPIC,'roles/pubsub.publisher',PLAY_PUBLISHER,{readMethod:'GET'}),['topic']);
  // Pub/Sub's service agent signs the push OIDC token as the push identity.
  await step('pushTokenCreator',()=>addBinding('push identity policy',cloud,
    `https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${PUSH_SA}`,'roles/iam.serviceAccountTokenCreator',
    `serviceAccount:service-${PROJECT_NUMBER}@gcp-sa-pubsub.iam.gserviceaccount.com`),['pubsubApi','pushAccount']);
  await step('subscription',async()=>{
    if(await exists('subscription',cloud,ps+'subscriptions/'+SUBSCRIPTION))return 'existing';
    await call('subscription create',cloud,ps+'subscriptions/'+SUBSCRIPTION,{method:'PUT',body:{
      topic:`projects/${PROJECT}/topics/${TOPIC}`,ackDeadlineSeconds:60,messageRetentionDuration:'604800s',
      pushConfig:{pushEndpoint:ENDPOINT,oidcToken:{serviceAccountEmail:PUSH_SA,audience:ENDPOINT}},
      retryPolicy:{minimumBackoff:'10s',maximumBackoff:'600s'},labels:{app:'pack-one'}}});
    return 'created';
  },['topic','pushTokenCreator']);
  result.rtdnTopic=`projects/${PROJECT}/topics/${TOPIC}`;
  result.pushIdentity={email:PUSH_SA,subjectPresent:/^[0-9]{10,40}$/.test(push?.uniqueId||'')};
  return {result,failed};
}

// Read-only proof that the dedicated runtime identity (not the CI identity)
// can call the Play APIs billing needs. Prints only HTTP statuses and Google
// reason enums; the key and tokens never leave this process.
async function verifyRuntimeAccess(cloud) {
  const secret=(await call('runtime secret',cloud,`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${SECRETS.serviceAccount}/versions/latest:access`)).body;
  let account;
  try{account=JSON.parse(Buffer.from(secret.payload.data,'base64').toString('utf8'));}catch{throw failure('runtime secret format');}
  if(account.client_email!==RUNTIME_SA)throw failure('runtime identity');
  const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const iat=Math.floor(Date.now()/1000);
  const unsigned=enc({alg:'RS256',typ:'JWT',kid:account.private_key_id})+'.'+enc({iss:account.client_email,
    scope:'https://www.googleapis.com/auth/androidpublisher',aud:'https://oauth2.googleapis.com/token',iat,exp:iat+300});
  const assertion=unsigned+'.'+sign('RSA-SHA256',Buffer.from(unsigned),createPrivateKey(account.private_key)).toString('base64url');
  const minted=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
    headers:{'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
  if(!minted.ok)return {tokenMint:`error:${minted.status}`};
  const token=(await minted.json()).access_token;
  const probe=async(step,url)=>{
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token}});
    if(r.ok)return `ok:${r.status}`;
    const reason=await errorReason(r);
    return `error:${r.status}${reason?' '+reason:''}`;
  };
  const root=`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
  const now=Date.now();
  return {tokenMint:'ok',
    voidedPurchases:await probe('voided',`${root}/purchases/voidedpurchases?type=1&maxResults=1&startTime=${now-86400000}&endTime=${now}`),
    // A syntactically valid but nonexistent token: 400/404 proves authorization; 401/403 does not.
    subscriptionRead:await probe('subscription',`${root}/purchases/subscriptionsv2/tokens/packone-access-probe-not-a-real-token`),
  };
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
  const output={operation},failed=[];
  if(operation==='inspect')output.result=await inspect(cloud,play);
  if(operation==='verify-runtime-access'){
    output.runtime=await verifyRuntimeAccess(cloud);
    if(!String(output.runtime.voidedPurchases||'').startsWith('ok')||!/^(ok|error:(400|404|410))/.test(output.runtime.subscriptionRead||''))failed.push('runtime-access');
  }
  if(operation==='provision-runtime'||operation==='provision-and-configure-catalog'){
    const provisioned=await provision(cloud);output.provision=provisioned.result;failed.push(...provisioned.failed);
  }
  if(operation==='configure-catalog'||operation==='provision-and-configure-catalog'){
    try{output.catalog=await configureCatalog(play);}
    catch(error){output.catalog=`error:${error.status||'network'}${error.reason?' '+error.reason:''} ${error.message}`;failed.push('catalog');}
  }
  console.log(JSON.stringify(output,null,2));
  if(failed.length){console.error('Incomplete Google Play billing setup: '+failed.join(', '));process.exitCode=1;}
}
