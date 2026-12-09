// Fixed production gateway control. This file cannot accept a hostname, Worker
// name, branch, function slug or arbitrary command from the release request.
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {readSponsorshipRelease} from './sponsorship-release-control.mjs';
import {PLAYER_DAILY_RELEASE_MODES,readPlayerDailyRelease,reviewedPlayerDailyRequest,readPlayerDailyContentRelease,reviewedPlayerDailyContentRequest} from './player-daily-release-control.mjs';
import {PLAYER_PRACTICE_RELEASE_MODES,readPlayerPracticeRelease,reviewedPlayerPracticeRequest} from './player-practice-release-control.mjs';

const HOST='api.packone.pro';
const WORKER='pack1-gateway';
const BRANCH='br-orange-feather-ayps8kep';

export const GOOGLE_PLAY_RELEASE_MODES=Object.freeze(['off','verify','checkout']);
export function parseProductionRequest(value) {
  if(!value||Array.isArray(value)||Object.keys(value).some(k=>!['operation','reason','google_play','player_daily_selection','player_daily_content','player_practice_difficulty'].includes(k))||
    value.operation!=='deploy-secure-auth'||typeof value.reason!=='string'||!value.reason.trim()||
    (Object.hasOwn(value,'google_play')&&!GOOGLE_PLAY_RELEASE_MODES.includes(value.google_play))||
    (Object.hasOwn(value,'player_daily_selection')&&!PLAYER_DAILY_RELEASE_MODES.includes(value.player_daily_selection))||
    (Object.hasOwn(value,'player_daily_content')&&!PLAYER_DAILY_RELEASE_MODES.includes(value.player_daily_content))||
    (Object.hasOwn(value,'player_practice_difficulty')&&!PLAYER_PRACTICE_RELEASE_MODES.includes(value.player_practice_difficulty)))
    throw Error('Invalid secure-auth production request.');
  return value.operation;
}
// Absent means off: Google Play runtime configuration is never inferred.
// verify enables server verification, RTDN and maintenance with checkout off;
// checkout additionally opens new purchases. Production only.
export function googlePlayReleaseMode(value) {
  parseProductionRequest(value);
  return value.google_play||'off';
}

function variable(name,value){fs.appendFileSync(process.env.GITHUB_ENV,name+'='+value+'\n');}
export function quotaSecretUpdate(settings,generate=()=>randomBytes(32).toString('hex')) {
  const bindings=settings?.result?.bindings||[];
  const binding=bindings.find(row=>row.name==='QUOTA_KEY');
  if(binding&&binding.type!=='secret_text')throw Error('Existing production quota key is not a secret.');
  // Wrangler preserves existing secrets. Never retrieve or rotate one as part
  // of an ordinary upload; that would reset persisted network identities.
  return binding?{}:{QUOTA_KEY:generate()};
}

async function cf(route,{method='GET',body,allow404=false}={}) {
  let response;
  try {
    response=await fetch('https://api.cloudflare.com/client/v4'+route,{
      method,redirect:'error',
      headers:{authorization:'Bearer '+process.env.CLOUDFLARE_EDGE_TOKEN,'content-type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body),
      signal:AbortSignal.timeout(30000),
    });
  } catch {throw Error('Cloudflare production control request failed.');}
  if(allow404&&response.status===404)return null;
  if(!response.ok)throw Error('Cloudflare production control HTTP '+response.status+'.');
  const data=await response.json();
  if(data.success!==true)throw Error('Cloudflare rejected the production control request.');
  return data;
}

async function context() {
  const zones=(await cf('/zones?name=packone.pro&per_page=50')).result;
  if(zones.length!==1||zones[0].name!=='packone.pro'||zones[0].status!=='active')
    throw Error('Expected the active packone.pro zone.');
  const zone=zones[0];
  if(!/^[a-f0-9]{32}$/.test(zone.id)||!/^[a-f0-9]{32}$/.test(zone.account?.id))
    throw Error('Invalid Cloudflare production identifiers.');
  const domains=await cf('/accounts/'+zone.account.id+'/workers/domains');
  if(!Array.isArray(domains.result)||(domains.result_info?.total_pages||1)>1)
    throw Error('Cannot verify the full production custom-domain inventory.');
  const matches=domains.result.filter(row=>row.hostname===HOST);
  if(matches.length>1||matches.some(row=>row.service!==WORKER||row.zone_id!==zone.id))
    throw Error('Production API hostname belongs to another service.');
  const dns=await cf('/zones/'+zone.id+'/dns_records?name='+encodeURIComponent(HOST)+'&per_page=100');
  if((dns.result_info?.total_pages||1)>1)throw Error('Cannot verify the full production API DNS inventory.');
  return {zone,domain:matches[0]||null,dns:dns.result};
}

function commandFailure(name,args,error) {
  const output=String(error.stderr||'')+'\n'+String(error.stdout||'');
  const status=output.match(/(?:status code|HTTP)\s+(\d{3})\b/i)?.[1];
  const category=/unknown arguments?/i.test(output)?'unsupported argument':/unauthorized|authentication|api.key/i.test(output)?'authentication':/permission|forbidden/i.test(output)?'permission':/not found/i.test(output)?'not found':'unclassified';
  const stage=args[0]==='secret'?'secret installation':'Worker upload';
  return name+' failed during '+stage+'; exit '+(Number.isInteger(error.status)?error.status:'unknown')+'; category '+category+(status?'; HTTP '+status:'')+'.';
}

async function main(action) {
  if(action==='request') {
    const request=JSON.parse(fs.readFileSync('.github/secure-auth-release-request.json','utf8'));
    const operation=parseProductionRequest(request);
    const sponsorship=readSponsorshipRelease();
    const playerDaily=readPlayerDailyRelease();
    reviewedPlayerDailyRequest(request,playerDaily);
    const dailyContent=readPlayerDailyContentRelease();
    reviewedPlayerDailyContentRequest(request,dailyContent,playerDaily);
    const practice=readPlayerPracticeRelease();
    const practiceRequest=reviewedPlayerPracticeRequest(request,practice);
    fs.appendFileSync(process.env.GITHUB_OUTPUT,'operation='+operation+'\n'+'google_play='+googlePlayReleaseMode(request)+'\n'+'player_daily_selection='+playerDaily+'\n'+'player_daily_content='+dailyContent+'\n'+'player_practice_difficulty='+practice+'\n'+'player_practice_prepare='+(practiceRequest==='on')+'\n'+'sponsorship_delivery='+sponsorship.delivery+'\n'+'sponsorship_web_ready='+sponsorship.webReady+'\n');
    return;
  }
  if(!process.env.CLOUDFLARE_EDGE_TOKEN)throw Error('CLOUDFLARE_EDGE_TOKEN is required.');
  const {zone,domain,dns}=await context();
  if(action==='preflight') {
    if(!domain&&dns.length)throw Error('Production API DNS exists without the reviewed Worker domain.');
    const settings=await cf('/accounts/'+zone.account.id+'/workers/scripts/'+WORKER+'/settings',{allow404:true});
    if(settings&&!settings.result.bindings?.some(binding=>binding.name==='MODE'&&binding.type==='plain_text'&&binding.text==='production'))
      throw Error('Existing production Worker is not the reviewed gateway.');
    variable('CLOUDFLARE_ACCOUNT_ID',zone.account.id);
    console.log('Production API hostname is clear for the reviewed gateway.');
    return;
  }
  if(action!=='deploy')throw Error('Unknown production gateway operation.');
  const commit=process.env.GITHUB_SHA;
  if(!/^[a-f0-9]{40}$/.test(commit||''))throw Error('Require an exact production release revision.');
  const settings=await cf('/accounts/'+zone.account.id+'/workers/scripts/'+WORKER+'/settings',{allow404:true});
  const quotaUpdate=quotaSecretUpdate(settings);
  if(quotaUpdate.QUOTA_KEY)console.log('::add-mask::'+quotaUpdate.QUOTA_KEY);
  const bin=name=>path.join(process.env.EDGE_TOOLS_DIR,'node_modules/.bin',name);
  const run=(name,args,input)=>{
    try{return execFileSync(bin(name),args,{input,encoding:'utf8',stdio:['pipe','pipe','pipe'],env:{...process.env,CLOUDFLARE_API_TOKEN:process.env.CLOUDFLARE_EDGE_TOKEN}});}
    catch(error){throw Error(commandFailure(name,args,error));}
  };
  const config=JSON.parse(fs.readFileSync('edge/wrangler.json','utf8'));
  config.name=WORKER;
  config.main=path.resolve('edge/gateway.mjs');
  config.account_id=zone.account.id;
  config.vars={MODE:'production',NEON_BRANCH_ID:BRANCH,RELEASE_COMMIT:commit};
  const configPath=path.join(process.env.RUNNER_TEMP,'edge-production-wrangler.json');
  fs.writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
  run('wrangler',['deploy','--config',configPath]);
  const credentialProof=String(process.env.PACK1_RATE_LIMIT_SECRET||'');
  if(credentialProof.length<32)throw Error('Require the credential rate-limit secret for the production gateway.');
  const attributionProof=process.env.PACK1_ATTRIBUTION_SECRET;
  if(!/^[a-f0-9]{64}$/.test(attributionProof||''))throw Error('Require the attribution secret for the production gateway.');
  run('wrangler',['secret','bulk','--config',configPath],JSON.stringify({
    ...quotaUpdate,
    CREDENTIAL_PROOF_KEY:credentialProof,
    PACK1_ATTRIBUTION_SECRET:attributionProof,
  }));
  await cf('/accounts/'+zone.account.id+'/workers/domains',{method:'PUT',body:{hostname:HOST,service:WORKER,zone_id:zone.id}});
  const verifiedSettings=await cf('/accounts/'+zone.account.id+'/workers/scripts/'+WORKER+'/settings');
  for(const name of ['QUOTA_KEY','PACK1_ATTRIBUTION_SECRET']){
    if(!verifiedSettings.result.bindings?.some(b=>b.name===name&&b.type==='secret_text'))throw Error('Production gateway secret was not retained: '+name);
  }
  const after=await context();
  if(!after.domain||after.domain.service!==WORKER)throw Error('Production gateway domain verification failed.');
  console.log('Production gateway attached to api.packone.pro.');
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)main(process.argv[2]).catch(error=>{
  const message=String(error.message||'');
  console.error(/^(CLOUDFLARE|Cloudflare production|Cloudflare rejected|Invalid secure-auth|Expected the|Invalid Cloudflare|Cannot verify|Production API|Existing production|Unknown production|Require an exact|Require the attribution|wrangler failed|Production gateway)/.test(message)?message:'Production gateway operation failed.');
  process.exitCode=1;
});
