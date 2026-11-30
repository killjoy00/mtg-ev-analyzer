import {createPublicKey,verify} from 'node:crypto';
import {readJson} from './request-json.mjs';
import {GOOGLE_PLAY_PACKAGE,validGooglePlayPurchaseToken} from './google-play-subscription-policy.mjs';

const KEYS_URL='https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS=new Set(['accounts.google.com','https://accounts.google.com']);
const failure=(code,status)=>Object.assign(Error('Google Play notification could not be accepted.'),{code,status});
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
let cache=null,pending=null;
async function googleKeys(){
  if(cache&&cache.until>Date.now())return cache.keys;
  if(pending)return pending;
  pending=(async()=>{
    try{
      const response=await fetch(KEYS_URL,{redirect:'error',signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error();
      const result=await response.json();
      if(!Array.isArray(result.keys)||result.keys.length<1||result.keys.length>30)throw Error();
      cache={keys:result.keys,until:Date.now()+300000};
      return cache.keys;
    }catch{throw failure('PLAY_RTDN_KEYS',503);}
    finally{pending=null;}
  })();
  return pending;
}
function part(value){
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]+$/.test(value))throw failure('PLAY_RTDN_AUTH',401);
  const bytes=Buffer.from(value,'base64url');
  if(bytes.toString('base64url')!==value)throw failure('PLAY_RTDN_AUTH',401);
  return bytes;
}

// Pub/Sub's signed OIDC identity is separate from mobile and browser auth.
// Never use tokeninfo with a bearer in the URL, a JWT-supplied key URL, or
// trust unsigned message fields as authority to grant/revoke access.
export async function verifyGooglePlayPushIdentity(request,identity,{getKeys=googleKeys,now=()=>Math.floor(Date.now()/1000)}={}){
  const header=request.headers.get('authorization')||'';
  if(request.headers.has('cookie')||request.headers.has('origin')||request.headers.has('x-pack1-mobile-account')
    ||header.length>16000||!/^Bearer [A-Za-z0-9_.-]+$/.test(header))throw failure('PLAY_RTDN_AUTH',401);
  const pieces=header.slice(7).split('.');
  let h,c,sig;
  try{
    if(pieces.length!==3)throw Error();
    h=JSON.parse(part(pieces[0]));c=JSON.parse(part(pieces[1]));sig=part(pieces[2]);
  }catch{throw failure('PLAY_RTDN_AUTH',401);}
  const t=now();
  if(!record(h)||!record(c)||h.alg!=='RS256'||typeof h.kid!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(h.kid)
    ||!identity||!ISSUERS.has(c.iss)||c.aud!==identity.audience||c.email!==identity.email
    ||c.email_verified!==true||c.sub!==identity.subject||!Number.isInteger(c.iat)||!Number.isInteger(c.exp)
    ||c.exp<=t||c.iat>t+30||c.exp<=c.iat||c.exp-c.iat>3660
    ||(c.nbf!==undefined&&(!Number.isInteger(c.nbf)||c.nbf>t+30)))throw failure('PLAY_RTDN_AUTH',401);
  const keys=await getKeys();
  const key=Array.isArray(keys)?keys.find(k=>k.kid===h.kid&&k.kty==='RSA'&&(!k.use||k.use==='sig')&&(!k.alg||k.alg==='RS256')):null;
  // Key rotation may briefly race the cache. Return a retryable failure
  // for unknown key IDs; never accept an unverifiable signature.
  if(!key)throw failure('PLAY_RTDN_KEYS',503);
  try{
    if(!verify('RSA-SHA256',Buffer.from(pieces.slice(0,2).join('.')),createPublicKey({key,format:'jwk'}),sig))throw Error();
  }catch{throw failure('PLAY_RTDN_AUTH',401);}
  return true;
}
export async function readGooglePlayNotification(request,identity,options={}){
  await verifyGooglePlayPushIdentity(request,identity,options);
  // Authenticate the push before treating a malformed message as permanent.
  // A wrong explicit subscription remains an identity failure. An invalid
  // envelope cannot mutate state and should not poison Pub/Sub delivery.
  const ignored=reason=>({ignored:true,reason});
  let body;
  try{body=await readJson(request,65536);}
  catch(error){if([400,413,415].includes(error?.status))return ignored('malformed_envelope');throw error;}
  if(body.subscription!==undefined&&body.subscription!==identity.subscription)throw failure('PLAY_RTDN_AUTH',401);
  const m=body.message;
  if(body.subscription!==identity.subscription||!record(m)||typeof m.messageId!=='string'||!m.messageId.length
    ||m.messageId.length>256||typeof m.data!=='string'||m.data.length>32768||!/^[A-Za-z0-9+/]+={0,2}$/.test(m.data))
    return ignored('malformed_envelope');
  let data;
  try{
    const decoded=Buffer.from(m.data,'base64');
    if(decoded.toString('base64').replace(/=+$/,'')!==m.data.replace(/=+$/,''))throw Error();
    data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decoded));
  }catch{return ignored('malformed_payload');}
  if(!record(data))return ignored('malformed_payload');
  if(data.packageName!==GOOGLE_PLAY_PACKAGE)return ignored('wrong_package');
  const kinds=['subscriptionNotification','voidedPurchaseNotification','oneTimeProductNotification','testNotification','pendingRefundReviewNotification'].filter(k=>Object.hasOwn(data,k));
  if(kinds.length!==1||!record(data[kinds[0]]))return ignored('unsupported_payload');
  const item=data[kinds[0]];
  if(kinds[0]==='testNotification'||kinds[0]==='oneTimeProductNotification'||kinds[0]==='pendingRefundReviewNotification'
    ||(kinds[0]==='voidedPurchaseNotification'&&item.productType!==1))return ignored('unsupported_kind');
  if(!validGooglePlayPurchaseToken(item.purchaseToken))return ignored('malformed_payload');
  return {ignored:false,purchaseToken:item.purchaseToken};
}
