import {PATREON_POLICY} from './patreon-policy.mjs';
const POST_API='https://www.patreon.com/api/oauth2/v2/';

export function safePostUrl(input,expectedId) {
 try {
  if(typeof input!=='string')return null;
  const url=new URL(input,'https://www.patreon.com');
  if(url.protocol!=='https:'||url.port||url.username||url.password||
     !['patreon.com','www.patreon.com'].includes(url.hostname))return null;
  // Patreon also returns creator-prefixed and legacy creation permalinks.
  // Bind every accepted shape to the API resource ID, then use the canonical
  // public post URL rather than exposing tracking parameters or redirects.
  const match=url.pathname.match(/^\/(?:[^/]+\/)?posts\/(?:[^/]+-)?([0-9]+)\/?$/);
  const id=match?.[1]||(url.pathname==='/creation'?url.searchParams.get('hid'):null);
  if(!/^\d+$/.test(id||'')||(expectedId!==undefined&&String(expectedId)!==id))return null;
  return 'https://www.patreon.com/posts/'+id;
 } catch {return null;}
}

// The supported Post v2 content attribute is HTML or plain text. Match
// the complete visible caption, not an arbitrary date or title substring.
// Unknown/missing content on a possibly current edition fails closed.
export function normalizeEditionText(value){
 if(typeof value!=='string'||value.length>100000)return null;
 const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',rsquo:'’',lsquo:'‘',rdquo:'”',ldquo:'“',ndash:'–',mdash:'—',middot:'·'};
 return value.replace(/<!--[\s\S]*?-->/g,'').replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,'')
  .replace(/<\/?(?:p|div|br|li|ul|ol|h[1-6]|blockquote)\b[^>]*>/gi,' ')
  .replace(/<\/?[a-z][^>]*>/gi,'').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,key)=>{
   if(key[0]!=='#')return named[key.toLowerCase()]??all;
   const code=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10);
   return Number.isInteger(code)&&code>0&&code<=0x10ffff&&!(code>=0xd800&&code<=0xdfff)?String.fromCodePoint(code):all;
  }).replace(/\s+/gu,' ').trim();
}
const chicagoDate=value=>{
 const d=new Date(value);
 if(!Number.isFinite(d.getTime()))return null;
 const p=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d).map(x=>[x.type,x.value]));
 return p.year+'-'+p.month+'-'+p.day;
};
const datePattern=/^20\d\d-\d\d-\d\d$/;
function editionCriteria(edition){
 const {body,featureDay,weekStart,weekEnd,publicationDay,now,expectedId=null}=edition;
 if(![featureDay,weekStart,weekEnd,publicationDay].every(x=>typeof x==='string'&&datePattern.test(x))||
    !(weekStart<=featureDay&&featureDay<=weekEnd&&weekEnd<publicationDay)||!Number.isFinite(new Date(now).getTime())||
    (expectedId!==null&&!/^\d+$/.test(String(expectedId)))||typeof body!=='string'||!body.includes(featureDay))throw Error('patreon-edition-invalid');
 const expected=normalizeEditionText(body);
 if(!expected)throw Error('patreon-edition-invalid');
 return {expected,featureDay,weekStart,weekEnd,publicationDay,now:new Date(now).getTime(),expectedId};
}
function editionCandidate(item,title,edition){
 const a=item?.attributes||{},sameTitle=a.title===title,knownId=edition.expectedId!==null&&String(item?.id)===String(edition.expectedId);
 const content=normalizeEditionText(a.content),sameBody=content!==null&&content===edition.expected;
 const date=a.published_at?chicagoDate(a.published_at):null;
 const dateEvidence=content?.match(/^[\s\S]{1,180} · P1P\d+ · (20\d\d-\d\d-\d\d)(?:\s|$)/)?.[1]||null;
 // A renamed exact edition or an ID with changed evidence is not
 // permission to create a new post. Stop for manual reconciliation.
 if(knownId||sameBody){
  if(!sameTitle||!sameBody||!date||date<edition.publicationDay||
     Date.parse(a.published_at)>edition.now||
     (edition.expectedId!==null&&!knownId))throw Error('patreon-edition-ambiguous');
  return true;
 }
 if(!sameTitle)return false;
 // A clearly distinct older edition can have the same headline.
 // A same-title draft, missing content near this week, or current
 // publication with different content is deliberately ambiguous.
 if(date&&date<edition.publicationDay&&(
    date<edition.weekStart||dateEvidence&&dateEvidence<edition.weekStart))return false;
 throw Error('patreon-edition-ambiguous');
}

// Read-only, supported API for exact-title or exact-edition reconciliation.
// A failed or incomplete search must never be interpreted as "safe to post".
export async function findPublishedPatreonPost({title,token,
 campaignId=PATREON_POLICY.campaignId,fetchImpl=fetch,includePublishedAt=false,absentId=null,edition=null,registeredIds=null}) {
 if(!token||!/^\d+$/.test(String(campaignId)))throw Error('patreon-post-read-not-configured');
 if(absentId!==null&&!/^\d+$/.test(String(absentId)))throw Error('patreon-post-id-invalid');
 // Registered-ID readback is deliberately separate from creation authorization.
 const registered=registeredIds===null?null:new Set(registeredIds);
 if(registered!==null&&(!Array.isArray(registeredIds)||!registered.size||registered.size>20||registered.size!==registeredIds.length||[...registered].some(id=>typeof id!=='string'||!/^\d{1,20}$/.test(id))||title!==undefined||absentId!==null||edition!==null))throw Error('patreon-registered-id-invalid');
 const seenRegistered=new Set();
 const criteria=edition?editionCriteria(edition):null;
 const initial=new URL('campaigns/'+campaignId+'/posts',POST_API);
 initial.searchParams.set('fields[post]','title,is_public,published_at,url'+(criteria?',content':''));
 initial.searchParams.set('page[count]','100');
 let next=initial.toString(),pages=0;
 const visited=new Set(),matches=[];
 while(next) {
  const url=new URL(next,POST_API);
  if(url.origin!=='https://www.patreon.com'||
     url.pathname!==initial.pathname||visited.has(url.toString())||++pages>10)
   throw Error('patreon-post-search-incomplete');
  visited.add(url.toString());
  const response=await fetchImpl(url.toString(),{
   headers:{authorization:'Bearer '+token,accept:'application/json',
    'user-agent':'Pack One featured publisher'},
   redirect:'error',signal:AbortSignal.timeout(25000),
  });
  if(!response.ok)throw Error('patreon-post-read-failed-'+response.status);
  const page=await response.json();
  if(!Array.isArray(page?.data))throw Error('patreon-post-read-malformed');
  for(const item of page.data) {
   if(registered){
    const id=String(item?.id);
    if(!registered.has(id))continue;
    if(seenRegistered.has(id))throw Error('patreon-registered-id-ambiguous');
    seenRegistered.add(id);
    const a=item.attributes||{};
    // Missing/private/unpublished is not evidence that an edition may be recreated.
    if(!a.published_at||a.is_public!==true)continue;
    const url=safePostUrl(a.url,id);
    if(!url||!Number.isFinite(Date.parse(a.published_at)))throw Error('patreon-registered-publication-invalid');
    matches.push({id,url,publishedAt:a.published_at});
    continue;
   }
   if(absentId!==null&&String(item?.id)===String(absentId))throw Error('patreon-original-post-still-present');
   if(criteria?!editionCandidate(item,title,criteria):item?.attributes?.title!==title)continue;
   const a=item.attributes;
   if(!a.published_at||a.is_public!==true||!safePostUrl(a.url,item.id)) {
    const error=Error('patreon-existing-post-not-verified-public');
    error.verificationReason=!a.published_at?'unpublished':
     a.is_public!==true?'not-public':'url-invalid';
    throw error;
   }
   matches.push({id:item.id,url:safePostUrl(a.url,item.id),...(includePublishedAt?{publishedAt:a.published_at,title:a.title}:{})});
  }
  if(!registered&&matches.length>1)throw Error('patreon-duplicate-posts-detected');
  next=page.links?.next||null;
  const cursor=page.meta?.pagination?.cursors?.next;
  if(!next&&cursor) {
   const nextUrl=new URL(initial);
   nextUrl.searchParams.set('page[cursor]',cursor);
   next=nextUrl.toString();
  }
 }
 if(registered)return matches;
 if(criteria?.expectedId!==null&&criteria?.expectedId!==undefined&&!matches.length)throw Error('patreon-edition-receipt-missing');
 return matches[0]||null;
}

export function findRegisteredPatreonPublications({ids,token,campaignId,fetchImpl}){
 return findPublishedPatreonPost({registeredIds:ids,token,campaignId,fetchImpl});
}
