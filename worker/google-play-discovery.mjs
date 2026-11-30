import {createHash,randomUUID} from 'node:crypto';
import {googlePlayTokenFingerprint} from './google-play-subscriptions.mjs';
const DAY=86400000,HOUR=3600000,HEX=/^[a-f0-9]{64}$/;
const RESULTS=new Set(['queued','duplicate','ignored']);
const bool=value=>value===true||value==='t';
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function fail(code){return Object.assign(Error('Google Play subscription discovery failed.'),{code});}
function orderFingerprint(id){
  if(typeof id!=='string'||!id.length||id.length>256||/[\s\x00-\x1f\x7f]/u.test(id))throw fail('PLAY_VOIDED_RESPONSE');
  return createHash('sha256').update('packone:google-play:voided-order:v1:'+id).digest('hex');
}

// Periodic refresh is a safety net for lost notifications and renewals. Queue
// before the paid period expires; refresh other recoverable states hourly.
// Skip already queued tokens; the durable worker owns retry/backoff.
export async function queueDueGooglePlaySubscriptions({query,limit=100}={}){
  if(typeof query!=='function'||!Number.isInteger(limit)||limit<1||limit>500)throw fail('PLAY_REFRESH_CONFIG');
  const result=await query(`SELECT e.token_fingerprint FROM google_play_subscription_entitlements e
    WHERE e.environment='Production' AND e.terminal_at IS NULL AND e.superseded_by IS NULL
      AND e.status<>'pending_canceled'
      AND NOT EXISTS(SELECT 1 FROM google_play_reconcile_queue q WHERE q.token_fingerprint=e.token_fingerprint
        AND (q.dead_lettered_at IS NULL OR q.dead_lettered_at>now()-interval '6 hours'))
      AND (e.updated_at<=now()-interval '6 hours'
        OR (e.status NOT IN ('active','grace_period','canceled') AND e.updated_at<=now()-interval '1 hour')
        OR (e.expires_at<=now()+interval '1 hour' AND e.updated_at<=now()-interval '10 minutes'))
    ORDER BY e.expires_at NULLS LAST,e.updated_at,e.token_fingerprint LIMIT $1::int`,[limit]);
  if(!Array.isArray(result.rows)||result.rows.length>limit)throw fail('PLAY_REFRESH_DB');
  let queued=0;
  for(const row of result.rows){
    if(typeof row.token_fingerprint!=='string'||!HEX.test(row.token_fingerprint))throw fail('PLAY_REFRESH_DB');
    const r=(await query('SELECT pack1_queue_known_google_play_refresh($1) AS queued',[row.token_fingerprint])).rows[0]?.queued;
    if(![true,false,'t','f'].includes(r))throw fail('PLAY_REFRESH_DB');
    if(bool(r))queued++;
  }
  return {selected:result.rows.length,queued};
}

// Scan at most one new day per invocation, with an hour overlap and a one-day
// lookback safety margin. Advance only after the final page has durably
// queued every known order. API ordering is not assumed. A gap is surfaced
// if an outage exceeded our recoverable window; the due-refresh backstop
// still runs. No cursor tokens, raw order IDs, or purchase tokens are logged.
export async function discoverGooglePlayVoidedPurchases({query,client,now=Date.now,maxPages=10}={}){
  if(typeof query!=='function'||typeof client?.listVoidedPurchases!=='function'
    ||typeof now!=='function'||!Number.isInteger(maxPages)||maxPages<1||maxPages>20)throw fail('PLAY_VOIDED_CONFIG');
  const lease=randomUUID();
  const claims=(await query('SELECT * FROM pack1_claim_google_play_voided_scan($1::uuid)',[lease])).rows;
  if(!Array.isArray(claims)||claims.length>1)throw fail('PLAY_VOIDED_CLAIM');
  const totals={claimed:claims.length===1,pages:0,queued:0,duplicate:0,ignored:0,malformed:0,gap:false,advanced:false};
  if(!totals.claimed)return totals;
  let endTimeMs=null;
  try{
    const raw=claims[0].last_complete_ms;
    if(raw!==null&&(typeof raw!=='string'||!/^[0-9]{1,16}$/.test(raw)))throw fail('PLAY_VOIDED_CURSOR');
    const current=now(),floor=current-29*DAY,previous=raw===null?floor:Number(raw);
    if(!Number.isSafeInteger(current)||!Number.isSafeInteger(previous)||previous>current||floor<0)throw fail('PLAY_VOIDED_CURSOR');
    totals.gap=raw!==null&&previous<floor;
    const base=Math.max(floor,previous),startTimeMs=Math.max(floor,base-HOUR);
    const end=Math.min(current,base+DAY);
    let pageToken=null;
    const seenPages=new Set();
    for(let i=0;i<maxPages;i++){
      const page=await client.listVoidedPurchases({startTimeMs,endTimeMs:end,pageToken,pageSize:200});
      if(!record(page)|| (page.voidedPurchases!==undefined&&!Array.isArray(page.voidedPurchases))
        ||(page.voidedPurchases?.length??0)>200)throw fail('PLAY_VOIDED_RESPONSE');
      totals.pages++;
      for(const row of page.voidedPurchases??[]){
        // Invalid individual provider records (including a missing order ID
        // for a promo redemption) must not block valid later records or the
        // watermark. Count them, never log the raw record. Infrastructure
        // failures below still fail the scan, so no valid write is lost.
        let order,token;
        try{
          if(!record(row)||row.kind!=='androidpublisher#voidedPurchase')throw fail('PLAY_VOIDED_RESPONSE');
          order=orderFingerprint(row.orderId);token=googlePlayTokenFingerprint(row.purchaseToken);
        }catch{totals.malformed++;continue;}
        const outcome=(await query('SELECT pack1_record_google_play_voided_order($1,$2) AS outcome',[order,token])).rows[0]?.outcome;
        if(!RESULTS.has(outcome))throw fail('PLAY_VOIDED_RECORD');
        totals[outcome]++;
      }
      const next=page.tokenPagination?.nextPageToken;
      if(next===null||next===undefined||next===''){endTimeMs=end;break;}
      if(typeof next!=='string'||next.length>8192||seenPages.has(next))throw fail('PLAY_VOIDED_RESPONSE');
      seenPages.add(next);pageToken=next;
    }
    if(endTimeMs===null)throw fail('PLAY_VOIDED_PAGE_LIMIT');
  }catch(error){
    try{await query('SELECT pack1_finish_google_play_voided_scan($1::uuid,NULL::bigint) AS finished',[lease]);}catch{}
    // The exception is intentionally redacted, including injected client/DB errors.
    throw fail(error?.code==='PLAY_VOIDED_PAGE_LIMIT'?'PLAY_VOIDED_PAGE_LIMIT':'PLAY_VOIDED_SCAN');
  }
  const finished=(await query('SELECT pack1_finish_google_play_voided_scan($1::uuid,$2::bigint) AS finished',[lease,String(endTimeMs)])).rows[0]?.finished;
  if(!bool(finished))throw fail('PLAY_VOIDED_LEASE_LOST');
  totals.advanced=true;
  return totals;
}
