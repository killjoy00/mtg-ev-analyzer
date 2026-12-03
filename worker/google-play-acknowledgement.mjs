import {randomUUID} from 'node:crypto';
import {decryptGooglePlayToken,observeAndApplyGooglePlaySubscription} from './google-play-persistence.mjs';
import {validGooglePlayAccountRef} from './google-play-subscriptions.mjs';

const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION=/^[1-9][0-9]{0,18}$/;
const FINISH=new Set(['completed','rescheduled','lease_lost','dead_lettered']);
function failure(code){return Object.assign(Error('Google Play acknowledgement batch failed.'),{code});}

// Internal only. Call the targeted variant after durable verification, and
// run untargeted batches frequently for retries. No runtime scheduler or
// external credentials are wired by this module. The API client is injected.
// A new purchase must not be acknowledged based on a client response, a
// notification, a stale queue claim, or an uncommitted entitlement.
export async function processGooglePlayAcknowledgementBatch({
  query,client,keyForId,tokenEncryption,limit=10,tokenFingerprint=null,allowHistoricalRecovery=true,
}={}){
  if(typeof query!=='function'||typeof client?.getSubscription!=='function'
    ||typeof client?.acknowledgeSubscription!=='function'||typeof keyForId!=='function'
    ||!tokenEncryption||!Number.isInteger(limit)||limit<1||limit>25
    ||(tokenFingerprint!==null&&(typeof tokenFingerprint!=='string'||!HEX.test(tokenFingerprint))))
    throw failure('PLAY_ACK_CONFIG');
  const totals={claimed:0,completed:0,rescheduled:0,lease_lost:0,posted:0,dead_lettered:0};
  for(let i=0;i<(tokenFingerprint===null?limit:1);i++){
    const lease=randomUUID();
    let row;
    try{
      const r=await query('SELECT * FROM pack1_claim_google_play_ack($1::uuid,$2)',[lease,tokenFingerprint]);
      if(!Array.isArray(r.rows)||r.rows.length>1)throw Error();
      row=r.rows[0];
    }catch{throw failure('PLAY_ACK_CLAIM');}
    if(!row)break;
    totals.claimed++;
    if(typeof row.token_fingerprint!=='string'||!HEX.test(row.token_fingerprint)
      ||(tokenFingerprint!==null&&row.token_fingerprint!==tokenFingerprint)
      ||typeof row.auth_user_id!=='string'||!UUID.test(row.auth_user_id)
      ||!validGooglePlayAccountRef(row.account_binding))throw failure('PLAY_ACK_CLAIM');
    const identity=[row.auth_user_id,row.account_binding,row.token_fingerprint,lease];
    let result='internal_failure',token;
    try{token=decryptGooglePlayToken(row.encrypted_token,row.token_fingerprint,keyForId);}
    catch{result='decrypt_failure';}
    if(token!==undefined){
      try{
        const verified=await observeAndApplyGooglePlaySubscription({
          query,client,authUserId:row.auth_user_id,purchaseToken:token,tokenEncryption,
          queueRetries:true,includeAckEvidence:true,allowHistoricalRecovery,
        });
        if(verified.outcome==='applied'&&typeof verified.ackApplyVersion==='string'&&VERSION.test(verified.ackApplyVersion)){
          const check=(await query('SELECT pack1_check_google_play_ack($1::uuid,$2,$3,$4::uuid,$5::bigint) AS outcome',
            [...identity,verified.ackApplyVersion])).rows[0]?.outcome;
          if(check==='acknowledged')result='acknowledged';
          else if(check==='ready'||check==='ready_resubscription'){
            // A successful POST is proof of acknowledgement. If the response
            // is lost, the next attempt MUST re-read Google's current state.
            // Never blindly retry a provider mutation.
            if(check==='ready_resubscription'){
              await client.acknowledgeSubscription(token,{resubscriptionAccountBinding:row.account_binding});
              totals.posted++;
              // The historical context disappears on acknowledgement. Do not
              // mark the recovery complete until a fresh direct binding and
              // acknowledged state are independently verified and applied.
              const rebound=await observeAndApplyGooglePlaySubscription({
                query,client,authUserId:row.auth_user_id,purchaseToken:token,tokenEncryption,
                queueRetries:true,includeAckEvidence:true,allowHistoricalRecovery:false,
              });
              result=rebound.outcome==='applied'&&rebound.providerAcknowledged===true?'acknowledged':'retry_required';
            }else{
              await client.acknowledgeSubscription(token);
              totals.posted++;
              result='acknowledged';
            }
          }else if(check==='conflict'||check==='lease_lost')result='retry_required';
          else if(check==='not_eligible')result='not_eligible';
          else throw failure('PLAY_ACK_CHECK');
        }else result=verified.retryable?'retry_required':'not_eligible';
      }catch(error){
        result=error?.retryable===true||error?.code==='PLAY_HTTP'?'provider_failure':'internal_failure';
      }
    }
    let outcome;
    try{
      outcome=(await query('SELECT pack1_finish_google_play_ack($1::uuid,$2,$3,$4::uuid,$5) AS outcome',
        [...identity,result])).rows[0]?.outcome;
    }catch{throw failure('PLAY_ACK_FINISH');}
    if(!FINISH.has(outcome))throw failure('PLAY_ACK_FINISH');
    totals[outcome]++;
  }
  return totals;
}
