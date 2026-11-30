// Builds the production Google Play billing runtime environment for the
// reviewed secure-auth release. Reads only the dedicated Secret Manager entries
// and the RTDN push identity; writes a mode-0600 file and masks every secret.
// Prints nothing but the mode and sanitized readiness booleans.
import fs from 'node:fs';
import {SECRETS} from './google-play-billing-setup.mjs';

const PROJECT='pack-one';
const PUSH_SA=`packone-play-rtdn-push@${PROJECT}.iam.gserviceaccount.com`;
const ENDPOINT='https://api.packone.pro/growth/v1/google-play-subscriptions/notifications';
const SUBSCRIPTION=`projects/${PROJECT}/subscriptions/play-billing-rtdn-push`;

async function get(token,url) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+token}});
  if(!response.ok)throw Error(`Google Play runtime source unavailable (HTTP ${response.status}).`);
  return response.json();
}
// Mask whole values and every substantial line (keys, key IDs). Short
// structural lines such as braces would otherwise blank unrelated output.
const mask=value=>{const text=String(value);console.log('::add-mask::'+text.replace(/\n/g,' '));for(const line of text.split('\n'))if(line.trim().length>=24)console.log('::add-mask::'+line.trim());};

export function runtimeEnvironment(mode,{serviceAccount,tokenKeys,pushSubject}) {
  if(!['verify','checkout'].includes(mode))throw Error('Invalid Google Play runtime mode.');
  let account,keys;
  // Parser errors can quote input; never let one carry a secret into logs.
  try{account=JSON.parse(serviceAccount);keys=JSON.parse(tokenKeys);}catch{throw Error('Google Play runtime secrets are malformed.');}
  if(!/^[^@\s]+@pack-one\.iam\.gserviceaccount\.com$/.test(account.client_email||'')||account.client_email.startsWith('packone-play-ci@'))
    throw Error('Google Play runtime must use its dedicated service account.');
  if(!keys||typeof keys!=='object'||!Object.hasOwn(keys,'k1'))throw Error('Google Play token keyring is incomplete.');
  const active=Object.keys(keys).sort().at(-1);
  if(!/^[0-9]{10,40}$/.test(pushSubject||''))throw Error('RTDN push identity is unavailable.');
  return {
    PACK1_GOOGLE_PLAY_VERIFY_ACTIVE:'1',
    PACK1_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON:JSON.stringify(account),
    PACK1_GOOGLE_PLAY_TOKEN_KEYS:JSON.stringify(keys),
    PACK1_GOOGLE_PLAY_TOKEN_ACTIVE_KEY:active,
    PACK1_GOOGLE_PLAY_RTDN_ACTIVE:'1',
    PACK1_GOOGLE_PLAY_RTDN_AUDIENCE:ENDPOINT,
    PACK1_GOOGLE_PLAY_RTDN_EMAIL:PUSH_SA,
    PACK1_GOOGLE_PLAY_RTDN_SUBJECT:pushSubject,
    PACK1_GOOGLE_PLAY_RTDN_SUBSCRIPTION:SUBSCRIPTION,
    PACK1_GOOGLE_PLAY_MAINTENANCE_ACTIVE:'1',
    PACK1_GOOGLE_PLAY_CHECKOUT_ACTIVE:mode==='checkout'?'1':'0',
    PACK1_GOOGLE_PLAY_HISTORICAL_RECOVERY_ACTIVE:'0',
  };
}

if(import.meta.url===`file://${process.argv[1]}`) {
  const token=process.env.CLOUD_ACCESS_TOKEN,mode=process.env.PLAY_MODE,out=process.argv[2];
  if(!token||!out)throw Error('Google Play runtime loader is not configured.');
  const secret=async name=>{
    const body=await get(token,`https://secretmanager.googleapis.com/v1/projects/${PROJECT}/secrets/${name}/versions/latest:access`);
    const value=Buffer.from(body.payload.data,'base64').toString('utf8');
    mask(value);return value;
  };
  const serviceAccount=await secret(SECRETS.serviceAccount);
  const tokenKeys=await secret(SECRETS.tokenKeys);
  const pushSubject=(await get(token,`https://iam.googleapis.com/v1/projects/${PROJECT}/serviceAccounts/${PUSH_SA}`)).uniqueId;
  const env=runtimeEnvironment(mode,{serviceAccount,tokenKeys,pushSubject});
  mask(env.PACK1_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON);mask(env.PACK1_GOOGLE_PLAY_TOKEN_KEYS);
  fs.writeFileSync(out,JSON.stringify(env),{mode:0o600});
  console.log(JSON.stringify({google_play:mode,checkout:env.PACK1_GOOGLE_PLAY_CHECKOUT_ACTIVE==='1',rtdn:true,maintenance:true}));
}
