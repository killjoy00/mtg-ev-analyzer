import {randomUUID} from 'node:crypto';
import {decryptGooglePlayToken,observeAndApplyGooglePlaySubscription} from './google-play-persistence.mjs';
import {validGooglePlayAccountRef} from './google-play-subscriptions.mjs';

const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION=/^[1-9][0-9]{0,18}$/;
const FINISHED=new Set(['applied','terminal','superseded']);
const OUTCOMES=new Set(['completed','rescheduled','newer_request','lease_lost','dead_lettered']);
function failure(code){
  return Object.assign(Error('Google Play reconciliation batch failed.'),{code});
}

// Internal-only, injected credentials and query. No scheduler, ingress, or
// provider acknowledgement is enabled by this module. Each claim performs a
// fresh verification through the same account, ownership and CAS checks as
// mobile verification. Only a confirmed terminal or successful apply completes
// work. All other outcomes stay durable. The return value contains counts only.
export async function processGooglePlayReconcileBatch({
  query,client,keyForId,tokenEncryption,limit=10,allowHistoricalRecovery=true,
}={}){
  if(typeof query!=='function'||typeof client?.getSubscription!=='function'
    ||typeof keyForId!=='function'||!tokenEncryption
    ||!Number.isInteger(limit)||limit<1||limit>25)throw failure('PLAY_RECONCILE_CONFIG');
  const totals={claimed:0,completed:0,rescheduled:0,newer_request:0,lease_lost:0,dead_lettered:0};
  for(let i=0;i<limit;i++){
    const lease=randomUUID();
    let row;
    try{
      const result=await query('SELECT * FROM pack1_claim_google_play_reconciliation($1::uuid)',[lease]);
      if(!Array.isArray(result.rows)||result.rows.length>1)throw Error();
      row=result.rows[0];
    }catch{throw failure('PLAY_RECONCILE_CLAIM');}
    if(!row)break;
    totals.claimed++;
    if(typeof row.token_fingerprint!=='string'||!HEX.test(row.token_fingerprint)
      ||typeof row.auth_user_id!=='string'||!UUID.test(row.auth_user_id)
      ||!validGooglePlayAccountRef(row.account_binding)
      ||typeof row.enqueue_version!=='string'||!VERSION.test(row.enqueue_version)){
      // A malformed claim cannot be safely fenced. It will recover by lease
      // expiry; fail visibly without logging any row contents.
      throw failure('PLAY_RECONCILE_CLAIM');
    }
    let result='internal_failure';
    let token;
    try{token=decryptGooglePlayToken(row.encrypted_token,row.token_fingerprint,keyForId);}
    catch{result='decrypt_failure';}
    if(token!==undefined){
      try{
        const observed=await observeAndApplyGooglePlaySubscription({
          query,client,authUserId:row.auth_user_id,purchaseToken:token,tokenEncryption,
          // Already durable: do not enqueue our own retry and invalidate our
          // lease version. Only an independent enqueue creates a newer version.
          queueRetries:false,allowHistoricalRecovery,
        });
        result=FINISHED.has(observed.outcome)?'complete'
          :observed.retryable?'retry_required':'apply_refused';
      }catch(error){
        result=error?.retryable===true?'provider_failure':'internal_failure';
      }
    }
    let outcome;
    try{
      outcome=(await query('SELECT pack1_finish_google_play_reconciliation($1,$2::uuid,$3::bigint,$4) AS outcome',
        [row.token_fingerprint,lease,row.enqueue_version,result])).rows[0]?.outcome;
    }catch{throw failure('PLAY_RECONCILE_FINISH');}
    if(!OUTCOMES.has(outcome))throw failure('PLAY_RECONCILE_FINISH');
    totals[outcome]++;
  }
  return totals;
}
