import {createPrivateKey,sign} from 'node:crypto';
import {createGooglePlaySubscriptionClient} from './google-play-api.mjs';
import {GOOGLE_PLAY_ANDROID_PUBLISHER_SCOPE} from './google-play-subscription-policy.mjs';

const TOKEN_ENDPOINT='https://oauth2.googleapis.com/token';
const KEY_ID=/^[A-Za-z0-9_-]{1,32}$/;
const EMAIL=/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.iam\.gserviceaccount\.com$/;
const encode=value=>Buffer.from(JSON.stringify(value),'utf8').toString('base64url');
const disabled=()=>({ready:false,checkout:false,rtdn:false,maintenance:false});
const failure=code=>Object.assign(Error('Google Play configuration or credentials unavailable.'),{code,retryable:true});
function object(text,max=32768){
  if(typeof text!=='string'||text.length>max)throw failure('PLAY_CONFIG');
  let value;try{value=JSON.parse(text);}catch{throw failure('PLAY_CONFIG');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw failure('PLAY_CONFIG');
  return value;
}

// Dedicated backend credentials only. Never reuse the Android release service
// account. The runtime does not create keys; a credential provisioner may inject
// a short-lived token source instead. Fixed Google endpoints, no redirects.
export function createGooglePlayAccessTokenSource({serviceAccount,fetchImpl=fetch,now=Date.now}={}){
  const email=serviceAccount?.client_email,keyId=serviceAccount?.private_key_id;
  if(!EMAIL.test(email||'')||typeof keyId!=='string'||!/^[a-f0-9]{16,128}$/i.test(keyId))throw failure('PLAY_CONFIG');
  let key;
  try{key=createPrivateKey(serviceAccount.private_key);}catch{throw failure('PLAY_CONFIG');}
  if(key.asymmetricKeyType!=='rsa'||Number(key.asymmetricKeyDetails?.modulusLength||0)<2048)throw failure('PLAY_CONFIG');
  let cached=null,pending=null;
  return async()=>{
    if(cached&&cached.until>now()+60000)return cached.token;
    if(pending)return pending;
    pending=(async()=>{
      try{
        const iat=Math.floor(now()/1000),header=encode({alg:'RS256',typ:'JWT',kid:keyId});
        const claims=encode({iss:email,scope:GOOGLE_PLAY_ANDROID_PUBLISHER_SCOPE,aud:TOKEN_ENDPOINT,iat,exp:iat+300});
        const signingInput=header+'.'+claims;
        const assertion=signingInput+'.'+sign('RSA-SHA256',Buffer.from(signingInput),key).toString('base64url');
        const response=await fetchImpl(TOKEN_ENDPOINT,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
          headers:{'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
          body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});
        if(!response.ok)throw Error();
        const result=await response.json(),token=result.access_token,seconds=Number(result.expires_in);
        if(typeof token!=='string'||token.length<8||token.length>8192||/[\s\x00-\x1f\x7f]/u.test(token)
          ||String(result.token_type).toLowerCase()!=='bearer'||!Number.isInteger(seconds)||seconds<60||seconds>3600)throw Error();
        cached={token,until:now()+seconds*1000};return token;
      }catch{throw failure('PLAY_AUTH_UNAVAILABLE');}
    })().finally(()=>{pending=null;});
    return pending;
  };
}

// No flag alone opens checkout. All required credentials, a valid active
// encryption key, the authenticated notification identity, and maintenance
// must be configured. Separate verification/checkout switches permit stopping
// new purchases without interrupting existing subscribers.
export function createGooglePlayRuntime(env=process.env,{fetchImpl=fetch,now=Date.now,getAccessToken}={}){
  if(env.PACK1_GOOGLE_PLAY_VERIFY_ACTIVE!=='1')return disabled();
  try{
    const keys=object(env.PACK1_GOOGLE_PLAY_TOKEN_KEYS,16384),active=env.PACK1_GOOGLE_PLAY_TOKEN_ACTIVE_KEY;
    if(!KEY_ID.test(active||'')||Object.keys(keys).length<1||Object.keys(keys).length>8)throw failure('PLAY_CONFIG');
    const keyring=new Map();
    for(const [id,value] of Object.entries(keys)){
      if(!KEY_ID.test(id)||typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))throw failure('PLAY_CONFIG');
      const bytes=Buffer.from(value,'base64url');
      if(bytes.length!==32||bytes.toString('base64url')!==value)throw failure('PLAY_CONFIG');
      keyring.set(id,bytes);
    }
    if(!keyring.has(active))throw failure('PLAY_CONFIG');
    const access=getAccessToken||createGooglePlayAccessTokenSource({
      serviceAccount:object(env.PACK1_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON),fetchImpl,now,
    });
    const audience=env.PACK1_GOOGLE_PLAY_RTDN_AUDIENCE;
    const email=env.PACK1_GOOGLE_PLAY_RTDN_EMAIL,subject=env.PACK1_GOOGLE_PLAY_RTDN_SUBJECT;
    const subscription=env.PACK1_GOOGLE_PLAY_RTDN_SUBSCRIPTION;
    const rtdn=env.PACK1_GOOGLE_PLAY_RTDN_ACTIVE==='1'&&typeof audience==='string'&&audience.length<=512
      &&audience.length>0&&EMAIL.test(email||'')&&/^[0-9]{10,40}$/.test(subject||'')
      &&/^projects\/[A-Za-z0-9_-]{1,100}\/subscriptions\/[A-Za-z0-9._-]{1,255}$/.test(subscription||'');
    const maintenance=env.PACK1_GOOGLE_PLAY_MAINTENANCE_ACTIVE==='1';
    return {ready:true,checkout:env.PACK1_GOOGLE_PLAY_CHECKOUT_ACTIVE==='1'&&rtdn&&maintenance,
      historicalRecovery:env.PACK1_GOOGLE_PLAY_HISTORICAL_RECOVERY_ACTIVE==='1',
      rtdn,maintenance,notificationIdentity:rtdn?{audience,email,subject,subscription}:null,
      client:createGooglePlaySubscriptionClient({getAccessToken:access,fetchImpl,now}),
      keyForId:id=>keyring.get(id)||null,tokenEncryption:{keyId:active,key:keyring.get(active)}};
  }catch{return disabled();}
}
