import {createHmac,timingSafeEqual} from 'node:crypto';

const PURPOSES=new Set([
  'current_password',
  'password_change_network',
  'account_delete_verify',
  'account_delete_network',
  'account_delete_init',
]);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST=/^[a-f0-9]{64}$/;

function identity(authUserId,purpose,networkHash='') {
  const id=String(authUserId||'');
  const kind=String(purpose||'');
  const network=String(networkHash||'');
  if(!UUID.test(id))throw Object.assign(Error('Unambiguous Auth user identity required.'),{status:500});
  if(!PURPOSES.has(kind))throw Object.assign(Error('Credential limiter purpose is invalid.'),{status:500});
  if(network!==''&&!DIGEST.test(network))throw Object.assign(Error('Credential network identity is invalid.'),{status:503,code:'RATE_LIMIT_CONFIG'});
  return {id,kind,network};
}

function proofFor(network,secret) {
  return createHmac('sha256',secret).update('pack1-credential-network:'+network).digest('hex');
}

export function trustedCredentialNetwork(request,env=process.env) {
  // The edge gateway derives network from Cloudflare's CF-Connecting-IP, HMACs
  // that network before forwarding it, then authenticates the digest again
  // with the server-only rate-limit secret. Direct-origin callers can invent
  // headers, but cannot produce the matching proof.
  const secret=String(env.PACK1_RATE_LIMIT_SECRET||'');
  if(secret.length<32)
    throw Object.assign(Error('Credential management is temporarily unavailable.'),{status:503,code:'RATE_LIMIT_CONFIG'});
  const network=String(request.headers.get('x-pack1-network-id')||'');
  const supplied=String(request.headers.get('x-pack1-network-proof')||'');
  if(!DIGEST.test(network)||!DIGEST.test(supplied))
    throw Object.assign(Error('Credential management is temporarily unavailable.'),{status:503,code:'RATE_LIMIT_CONFIG'});
  const expected=proofFor(network,secret);
  if(!timingSafeEqual(Buffer.from(expected),Buffer.from(supplied)))
    throw Object.assign(Error('Credential management is temporarily unavailable.'),{status:503,code:'RATE_LIMIT_CONFIG'});
  return network;
}

// Password sign-in happens before an account is known. Key its budget on a
// keyed digest of the submitted email, whether or not that account exists, so
// the limit reveals nothing about which emails are registered. Including the
// network means one person's guesses can't lock the owner out elsewhere.
export function signinLimitIdentity(request,email,env=process.env) {
  const secret=String(env.PACK1_RATE_LIMIT_SECRET||'');
  const normalized=String(email||'').trim().toLowerCase();
  if(secret.length<32||!normalized)return null;
  const hex=createHmac('sha256',secret).update('pack1-signin-email:'+normalized).digest('hex');
  const authUserId=`${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
  let networkHash='';
  try{networkHash=trustedCredentialNetwork(request,env);}
  catch{/* Without a verified network the email alone still bounds guessing. */}
  return {authUserId,purpose:'current_password',networkHash};
}

export async function consumeCredentialLimit(query,{
  authUserId,purpose,networkHash='',limit,seconds,
}={}) {
  const {id,kind,network}=identity(authUserId,purpose,networkHash);
  const max=Number(limit),windowSeconds=Number(seconds);
  if(!Number.isInteger(max)||max<1||!Number.isInteger(windowSeconds)||windowSeconds<1)
    throw Object.assign(Error('Credential limiter policy is invalid.'),{status:500});
  await query('DELETE FROM account_credential_rate_limits WHERE expires_at<=now()');
  const result=await query(`WITH identity_allowed AS MATERIALIZED (
      SELECT 1 WHERE pack1_identity_attachment_allowed($1::uuid)
    ), limited AS (
      INSERT INTO account_credential_rate_limits(auth_user_id,purpose,network_hash,attempts,expires_at)
      SELECT $1::uuid,$2,$3,1,now()+($4::int*interval '1 second') FROM identity_allowed
      ON CONFLICT(auth_user_id,purpose,network_hash) DO UPDATE SET
        attempts=CASE WHEN account_credential_rate_limits.expires_at<=now() THEN 1 ELSE account_credential_rate_limits.attempts+1 END,
        expires_at=CASE WHEN account_credential_rate_limits.expires_at<=now()
          THEN now()+($4::int*interval '1 second') ELSE account_credential_rate_limits.expires_at END
      RETURNING attempts,expires_at,
        GREATEST(1,ceil(extract(epoch from (expires_at-now()))))::int retry_after
    ) SELECT * FROM limited`,[
    id,kind,network,windowSeconds,
  ]);
  if(!result.rows[0])
    throw Object.assign(Error('This account is being deleted.'),{status:409,code:'ACCOUNT_DELETING'});
  const row=result.rows[0];
  return {
    attempts:Number(row.attempts||0),
    limited:Number(row.attempts||0)>max,
    expiresAt:row.expires_at||null,
    retryAfter:Math.max(1,Number(row.retry_after||1)),
  };
}

export async function clearCredentialLimit(query,{authUserId,purpose,networkHash=''}={}) {
  const {id,kind,network}=identity(authUserId,purpose,networkHash);
  await query(
    'DELETE FROM account_credential_rate_limits WHERE auth_user_id=$1::uuid AND purpose=$2 AND network_hash=$3',
    [id,kind,network],
  );
}

// Gives back one attempt that turned out not to be a wrong password.
export async function refundCredentialLimit(query,{authUserId,purpose,networkHash=''}={}) {
  const {id,kind,network}=identity(authUserId,purpose,networkHash);
  await query(
    `WITH spent AS (
       DELETE FROM account_credential_rate_limits
       WHERE auth_user_id=$1::uuid AND purpose=$2 AND network_hash=$3 AND attempts<=1
     )
     UPDATE account_credential_rate_limits SET attempts=attempts-1
     WHERE auth_user_id=$1::uuid AND purpose=$2 AND network_hash=$3 AND attempts>1`,
    [id,kind,network],
  );
}

// Clears one identity's budget on every network.
export async function clearCredentialLimitEverywhere(query,{authUserId,purpose}={}) {
  const {id,kind}=identity(authUserId,purpose);
  await query('DELETE FROM account_credential_rate_limits WHERE auth_user_id=$1::uuid AND purpose=$2',[id,kind]);
}

export const CREDENTIAL_LIMIT_PURPOSES=Object.freeze([...PURPOSES]);
export const credentialNetworkProof=proofFor;
