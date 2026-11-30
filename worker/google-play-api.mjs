import {
  GOOGLE_PLAY_PACKAGE, GOOGLE_PLAY_ELITE_PRODUCT_ID, validGooglePlayPurchaseToken,
} from './google-play-subscription-policy.mjs';
import {validGooglePlayAccountRef} from './google-play-subscriptions.mjs';

const ROOT = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + GOOGLE_PLAY_PACKAGE;

function failure(code, providerStatus = null) {
  // Do not include provider response bodies, URLs, tokens or upstream exceptions.
  return Object.assign(new Error('Google Play subscription request failed.'), {
    code, providerStatus,
    retryable: providerStatus === null || providerStatus === 401 || providerStatus === 403
      || providerStatus === 408 || providerStatus === 409 || providerStatus === 429 || providerStatus >= 500,
  });
}

// Runtime credentials are injected by the caller. This module intentionally does
// not read CI credentials or create a service account key.
export function createGooglePlaySubscriptionClient({getAccessToken, fetchImpl = fetch, now = Date.now} = {}) {
  if (typeof getAccessToken !== 'function') throw failure('PLAY_AUTH_UNCONFIGURED');

  async function request(path, method, body = {}) {
    let accessToken;
    try { accessToken = await getAccessToken(); }
    catch { throw failure('PLAY_AUTH_UNAVAILABLE'); }
    if (typeof accessToken !== 'string' || !accessToken || /[\s\x00-\x1f\x7f]/u.test(accessToken)) {
      throw failure('PLAY_AUTH_UNAVAILABLE');
    }
    let response;
    try {
      response = await fetchImpl(ROOT + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: {authorization: 'Bearer ' + accessToken, accept: 'application/json',
          ...(method === 'POST' ? {'content-type': 'application/json'} : {})},
        ...(method === 'POST' ? {body: JSON.stringify(body)} : {}),
      });
    } catch { throw failure('PLAY_TRANSPORT'); }
    if (!response.ok) throw failure('PLAY_HTTP', response.status);
    if (method === 'POST') return;
    try {
      const result = await response.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error();
      return result;
    } catch { throw failure('PLAY_RESPONSE'); }
  }

  function segment(token) {
    if (!validGooglePlayPurchaseToken(token)) throw Object.assign(
      new Error('Invalid Google Play purchase token.'), {code: 'PLAY_TOKEN_INVALID', retryable: false});
    return encodeURIComponent(token);
  }

  return {
    async getSubscription(token) {
      const path = '/purchases/subscriptionsv2/tokens/' + segment(token);
      // Record observation start before the network read. The persistence layer
      // must additionally serialize overlapping reads/writes and reject stale snapshots.
      const observedAt = new Date(now()).toISOString();
      const purchase = await request(path, 'GET');
      return {purchase, observedAt};
    },
    // Type 1 includes subscriptions; renewal orders share purchase tokens.
    // The caller must deduplicate by orderId and re-read v2 before changing access.
    async listVoidedPurchases({startTimeMs,endTimeMs,pageToken=null,pageSize=200}={}) {
      const current=now(),window=30*86400000;
      if(!Number.isSafeInteger(startTimeMs)||!Number.isSafeInteger(endTimeMs)
        ||startTimeMs<current-window||startTimeMs>=endTimeMs||endTimeMs>current
        ||!Number.isInteger(pageSize)||pageSize<1||pageSize>1000
        ||(pageToken!==null&&(typeof pageToken!=='string'||!pageToken.length||pageToken.length>8192||/[\\s\\x00-\\x1f\\x7f]/u.test(pageToken))))
        throw failure('PLAY_VOIDED_WINDOW');
      const q=new URLSearchParams({type:'1',maxResults:String(pageSize),includeQuantityBasedPartialRefund:'false'});
      if(pageToken===null){q.set('startTime',String(startTimeMs));q.set('endTime',String(endTimeMs));}
      else q.set('token',pageToken);
      return request('/purchases/voidedpurchases?'+q.toString(),'GET');
    },
    // Call only AFTER a verified, eligible purchase has been durably applied.
    // Retried acknowledgement must re-read authoritative acknowledgement state.
    async acknowledgeSubscription(token, {resubscriptionAccountBinding=null}={}) {
      // Google permits externalAccountIds only for resubscriptions. Callers
      // must prove historical ownership and a durable grant before using it.
      if(resubscriptionAccountBinding!==null&&!validGooglePlayAccountRef(resubscriptionAccountBinding))
        throw failure('PLAY_ACCOUNT_MISMATCH');
      await request('/purchases/subscriptions/' + GOOGLE_PLAY_ELITE_PRODUCT_ID
        + '/tokens/' + segment(token) + ':acknowledge', 'POST',
        resubscriptionAccountBinding===null?{}:{externalAccountIds:{obfuscatedAccountId:resubscriptionAccountBinding}});
    },
  };
}
