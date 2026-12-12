// Read-only, first-party public-channel evidence. No publishing credentials,
// public GitHub receipts, or player telemetry enter these provider totals.
import {youtubePublicActivity,nonnegativeCount} from './youtube-report.mjs';
import {SOCIAL_CHANNELS} from './sponsorship-policy.mjs';
const BLUESKY='https://public.api.bsky.app/xrpc/';
const CACHE_MS=10*60*1000;
const cache=new Map();
const CHANNEL_LABELS={bluesky:'Bluesky',youtube:'YouTube'};
const FIELDS={bluesky:['likes','reposts','replies','quotes'],youtube:['views','likes','comments']};
const validInstant=value=>Number.isFinite(Date.parse(value));
export const sponsorSocialCredit=sponsor=>'Sponsored by '+sponsor;
async function publicJson(fetcher,endpoint,params) {
  const url=new URL(BLUESKY+endpoint);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
  const response=await fetcher(url.toString(),{signal:AbortSignal.timeout(12_000)});
  if(!response.ok)throw Error('Bluesky public evidence unavailable.');
  return response.json();
}
export async function blueskyPublicActivity({env=process.env,fetcher=fetch,since,until,now=new Date()}={}) {
  const handle=env.PACKONE_BLUESKY_REPORT_HANDLE;
  if(!handle)return {status:'not_configured',posts:[],complete:false};
  if(typeof handle!=='string'||!/^([A-Za-z0-9-]+\.)+[A-Za-z0-9-]+$/.test(handle)||handle.length>253)
    throw Error('Bluesky channel identity unavailable.');
  const profile=await publicJson(fetcher,'app.bsky.actor.getProfile',{actor:handle});
  if(typeof profile.did!=='string'||!/^did:(plc|web):[A-Za-z0-9._:%-]+$/.test(profile.did)||profile.handle?.toLowerCase()!==handle.toLowerCase())
    throw Error('Bluesky channel identity unavailable.');
  const posts=[],seen=new Set();let cursor=null,complete=false;
  // Cap at four pages. Reposts, replies, pinned duplicates and other authors
  // are not original publications. Never claim total coverage at the cap.
  for(let page=0;page<4;page++){
    const result=await publicJson(fetcher,'app.bsky.feed.getAuthorFeed',{actor:profile.did,filter:'posts_no_replies',limit:'100',includePins:'false',...(cursor?{cursor}:{})});
    if(!Array.isArray(result.feed))throw Error('Bluesky public feed unavailable.');
    for(const item of result.feed){
      const p=item.post,r=p?.record,at=Date.parse(r?.createdAt);
      const prefix='at://'+profile.did+'/app.bsky.feed.post/';
      if(item.reason||r?.reply||p?.author?.did!==profile.did||typeof p.uri!=='string'||!p.uri.startsWith(prefix)||
         !/^[A-Za-z0-9._~-]{1,128}$/.test(p.uri.slice(prefix.length))||seen.has(p.uri)||
         !Number.isFinite(at)||at>now.getTime()||at<Date.parse(since)||at>=Date.parse(until))continue;
      seen.add(p.uri);
      posts.push({id:p.uri,at:new Date(at).toISOString(),
        url:'https://bsky.app/profile/'+encodeURIComponent(profile.did)+'/post/'+p.uri.slice(prefix.length),
        caption:typeof r.text==='string'?r.text:'',likes:nonnegativeCount(p.likeCount),
        reposts:nonnegativeCount(p.repostCount),replies:nonnegativeCount(p.replyCount),quotes:nonnegativeCount(p.quoteCount)});
    }
    cursor=result.cursor||null;
    if(!cursor){complete=true;break;}
    // Provider cursor exhaustion, not a timestamp guess, establishes completeness.
  }
  return {status:'available',complete,posts,generated_at:now.toISOString()};
}
export function summarizeSocialSource(channel,source,{campaign=null}={}) {
  const base={channel,label:CHANNEL_LABELS[channel],status:source.status,complete:source.complete===true,
    generated_at:source.generated_at??null,publications:null,metrics:Object.fromEntries(FIELDS[channel].map(k=>[k,null]))};
  if(source.status!=='available')return {...base,observed_publications:null,posts:[]};
  // Exact caption line, actual verified public account, half-open campaign
  // period, and explicit booked social scope. No inference from dates or an
  // incidental mention of the sponsor; this proves credit, not image exposure.
  const matching=source.posts.filter(p=>!campaign||(campaign.state!=='draft'&&
    campaign.presentation?.social_channels?.includes(channel)&&Date.parse(p.at)>=Date.parse(campaign.starts_at)&&
    Date.parse(p.at)<Date.parse(campaign.ends_at)&&p.caption.split(/\r?\n/).some(line=>line.trim()===sponsorSocialCredit(campaign.sponsor))));
  const metrics=Object.fromEntries(FIELDS[channel].map(k=>[k,matching.length&&matching.every(p=>p[k]!=null)?matching.reduce((n,p)=>n+p[k],0):matching.length===0&&source.complete?0:null]));
  return {...base,observed_publications:matching.length,publications:source.complete?matching.length:null,metrics,
    posts:matching.map(p=>({at:p.at,url:p.url,...Object.fromEntries(FIELDS[channel].map(k=>[k,p[k]??null]))}))};
}
async function readSources({env=process.env,fetcher=fetch,since,until,now=new Date(),channels=SOCIAL_CHANNELS,useCache=true}={}) {
  if(!validInstant(since)||!validInstant(until)||Date.parse(since)>=Date.parse(until))throw Error('Invalid social evidence range.');
  const start=Math.max(Date.parse(since),now.getTime()-90*86400_000);
  // Never query beyond the bounded recent evidence window. Mark older
  // campaign totals incomplete, even if the providers return all pages.
  const clipped=start>Date.parse(since);
  if(start>=Date.parse(until))return Object.fromEntries(channels.map(c=>[c,{status:'outside_window',posts:[],complete:false}]));
  const boundedSince=new Date(start).toISOString(),key=since+'|'+until;
  const entries=await Promise.all(channels.map(async c=>{
    const cached=cache.get(c+key);
    if(useCache&&cached&&now.getTime()-cached.at<CACHE_MS)return [c,cached.source];
    let source;
    try {
      const deadline=AbortSignal.timeout(12_000);
      const boundedFetch=(url,init={})=>fetcher(url,{...init,signal:AbortSignal.any([deadline,...(init.signal?[init.signal]:[])])});
      source=await (c==='youtube'?youtubePublicActivity:blueskyPublicActivity)({env,fetcher:boundedFetch,since:boundedSince,until,now});
      source={...source,complete:source.complete&&!clipped};
    }catch{source={status:'unavailable',posts:[],complete:false};}
    // Keep only a small cache of recent request ranges. No provider bodies
    // or private campaign data are returned or logged.
    if(useCache){
      if(cache.size>=12)cache.delete(cache.keys().next().value);
      cache.set(c+key,{at:now.getTime(),source});
    }
    return [c,source];
  }));
  return Object.fromEntries(entries);
}
// Pacific date boundaries are evaluated without guessing daylight-saving
// offsets: resolve the actual local calendar day via Intl.
function pacificMidnight(day){
  const start=Date.parse(day+'T00:00:00Z');
  if(!Number.isFinite(start))throw Error('Invalid date.');
  const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  for(const hours of [7,8]){
    const at=start+hours*3600000,parts=Object.fromEntries(fmt.formatToParts(new Date(at)).map(p=>[p.type,p.value]));
    if(parts.year+'-'+parts.month+'-'+parts.day===day&&parts.hour==='00'&&parts.minute==='00')return new Date(at).toISOString();
  }
  throw Error('Invalid Pacific date.');
}
export async function socialInventoryReport({from,to,...options}) {
  const next=new Date(Date.parse(to+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  const sources=await readSources({...options,since:pacificMidnight(from),until:pacificMidnight(next)});
  return SOCIAL_CHANNELS.map(channel=>{
    const {posts,...summary}=summarizeSocialSource(channel,sources[channel]);
    return summary; // No captions, IDs or per-post data in channel planning.
  });
}
export async function campaignSocialReport(campaign,options={}) {
  const scope=campaign.presentation?.social_channels||[];
  if(!scope.length)return {scope:[],channels:[],shareable:[]};
  if(campaign.state==='draft')return {scope,channels:scope.map(channel=>({channel,label:CHANNEL_LABELS[channel],status:'draft',publications:null,observed_publications:null,metrics:{},posts:[]})),shareable:[]};
  const sources=await readSources({...options,channels:scope,since:campaign.starts_at,until:campaign.ends_at});
  const channels=scope.map(c=>summarizeSocialSource(c,sources[c],{campaign}));
  // Public provider aggregates only, independent of private in-app player IDs.
  // Share only complete, actual, credited public records. No hidden counters,
  // captions, campaign revision/IDs or player-level rows.
  const shareable=channels.filter(c=>c.status==='available'&&c.complete&&c.publications>0).map(({posts,...summary})=>summary);
  return {scope,channels,shareable};
}
export function clearSocialEvidenceCache(){cache.clear();}
