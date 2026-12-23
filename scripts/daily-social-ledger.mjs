// Durable receipts for Discord's non-idempotent webhook API. The issue contains
// no URLs, credentials, tokens, account handles, or channel names.
import {createHash} from 'node:crypto';

export function discordReceiptKey(webhook) {
  return 'discord-'+createHash('sha256').update(webhook).digest('hex').slice(0,24);
}

export function createGithubReceiptLedger({token,repo,issueNumber,fetchImpl=fetch}) {
  if(!token||repo!=='killjoy00/mtg-ev-analyzer'||issueNumber!==1135)
    throw Error('Protected GitHub Daily receipt ledger is not configured.');
  const root='https://api.github.com/repos/'+repo;
  async function github(path,{method='GET',body}={}) {
    const response=await fetchImpl(root+path,{
      method,
      headers:{
        authorization:'Bearer '+token,
        accept:'application/vnd.github+json',
        ...(body?{'content-type':'application/json'}:{}),
      },
      ...(body?{body:JSON.stringify(body)}:{}),
      signal:AbortSignal.timeout(15_000),
    });
    if(!response.ok)throw Error('Daily receipt ledger returned HTTP '+response.status+'.');
    return response.status===204?null:response.json();
  }
  function entryBody(day,channel,status,confirmation=null) {
    if(confirmation!==null&&!/^[a-f0-9]{64}$/.test(confirmation))throw Error('Invalid publication confirmation.');
    return 'packone-daily-receipt:'+day+':'+channel+'\nstatus: '+status+
      '\nNon-secret automated posting state; see issue description.'+
      (confirmation?'\nconfirmation: '+confirmation:'');
  }
  async function existing(day,channel) {
    const marker='packone-daily-receipt:'+day+':'+channel+'\n';
    const since=encodeURIComponent(day+'T00:00:00Z');
    // Limit the search to receipts updated during this Pacific product day.
    for(let page=1;page<=20;page++) {
      const batch=await github('/issues/'+issueNumber+'/comments?since='+since+
        '&per_page=100&page='+page);
      // The ledger issue is public: anyone can comment, so only receipts
      // written by this workflow's GITHUB_TOKEN identity are trusted.
      const found=batch.find(c=>c?.user?.login==='github-actions[bot]'&&
        typeof c.body==='string'&&c.body.startsWith(marker));
      if(found)return found;
      if(batch.length<100)return null;
    }
    throw Error('Daily receipt ledger pagination exceeded its safety limit.');
  }
  return {
    async claim(day,channel,requiredConfirmation=null,{resume=false}={}) {
      if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!/^discord-[0-9a-f]{24}$/.test(channel))
        throw Error('Invalid Daily receipt identity.');
      const found=await existing(day,channel);
      if(found) {
        if(found.body.includes('\nstatus: posted\n')){
          if(requiredConfirmation!==null&&found.body!==entryBody(day,channel,'posted',requiredConfirmation))
            throw Error('Earlier upload lacks matching verification. Reconcile without re-uploading.');
          return {alreadyPosted:true};
        }
        // Discord answered an earlier attempt with an HTTP error, so nothing
        // was delivered: reuse the receipt and try again.
        if(found.body.includes('\nstatus: failed\n')) {
          await github('/issues/comments/'+found.id,{
            method:'PATCH',body:{body:entryBody(day,channel,'claimed')},
          });
          return {id:found.id,alreadyPosted:false};
        }
        // Only a caller that can look up its own earlier delivery may resume.
        if(resume&&found.body.includes('\nstatus: claimed\n'))
          return {id:found.id,alreadyPosted:false,resumed:true};
        // A webhook may have succeeded before the final receipt was written.
        // Do not risk a second delivery; require reconciliation.
        throw Error('An earlier Discord delivery is unconfirmed; manual reconciliation required.');
      }
      const item=await github('/issues/'+issueNumber+'/comments',{
        method:'POST',body:{body:entryBody(day,channel,'claimed')},
      });
      if(!Number.isSafeInteger(item?.id))throw Error('Daily claim was not acknowledged.');
      return {id:item.id,alreadyPosted:false};
    },
    async markPosted(day,channel,claim,confirmation=null) {
      if(!Number.isSafeInteger(claim?.id)||claim.alreadyPosted)
        throw Error('Invalid Daily receipt claim.');
      await github('/issues/comments/'+claim.id,{
        method:'PATCH',body:{body:entryBody(day,channel,'posted',confirmation)},
      });
    },
    // Only for a definite HTTP error from Discord. Timeouts and network
    // failures stay claimed because the message may have been delivered.
    async markFailed(day,channel,claim) {
      if(!Number.isSafeInteger(claim?.id)||claim.alreadyPosted)
        throw Error('Invalid Daily receipt claim.');
      await github('/issues/comments/'+claim.id,{
        method:'PATCH',body:{body:entryBody(day,channel,'failed')},
      });
    },
  };
}

// Durable "replacement verified" markers in the same public ledger. When a new
// format first publishes successfully it records a marker, and the format it
// replaces stops from then on. Markers are never rewritten or removed.
export const FORMAT_MARKERS_SINCE='2026-10-28';
export const FORMAT_MARKERS=Object.freeze({
 youtubeDebate:'youtube-debate-v1',
 blueskyDebate:'bluesky-debate-v1',
});
export function createFormatMarkers({token,repo,issueNumber=1135,fetchImpl=fetch,since=FORMAT_MARKERS_SINCE}) {
 if(!token||repo!=='killjoy00/mtg-ev-analyzer'||issueNumber!==1135)
  throw Error('Protected GitHub Daily receipt ledger is not configured.');
 const root='https://api.github.com/repos/'+repo;
 const known=new Set(Object.values(FORMAT_MARKERS));
 const marker=name=>{
  if(!known.has(name))throw Error('Unknown format marker.');
  return 'packone-format-verified:'+name+'\n';
 };
 async function github(path,{method='GET',body}={}) {
  const response=await fetchImpl(root+path,{method,
   headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json',
    ...(body?{'content-type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15_000)});
  if(!response.ok)throw Error('Format marker ledger returned HTTP '+response.status+'.');
  return response.json();
 }
 async function has(name) {
  const prefix=marker(name);
  for(let page=1;page<=20;page++) {
   const batch=await github('/issues/'+issueNumber+'/comments?since='+
    encodeURIComponent(since+'T00:00:00Z')+'&per_page=100&page='+page);
   // Public issue: only this workflow's token identity can verify a format.
   if(batch.some(c=>c?.user?.login==='github-actions[bot]'&&typeof c.body==='string'&&
    c.body.startsWith(prefix)))return true;
   if(batch.length<100)return false;
  }
  throw Error('Format marker ledger pagination exceeded its safety limit.');
 }
 return {
  has,
  async record(name,day) {
   if(await has(name))return 'already-recorded';
   await github('/issues/'+issueNumber+'/comments',{method:'POST',body:{body:marker(name)+
    'first verified: '+String(day).slice(0,10)+
    '\nThe format this replaces no longer publishes. Non-secret automated state.'}});
   return 'recorded';
  },
 };
}
