// Pure campaign policy. No database, network, cookies, or live delivery.
export const FORMATS=Object.freeze(['mixed','powered-cube','latest']);
export const FORMAT_NAMES=Object.freeze({mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'});
export const INVENTORY=Object.freeze(['home_banner',...FORMATS.flatMap(f=>['format_home:'+f,'daily_result:'+f])]);
export const CAMPAIGN_STATES=Object.freeze(['draft','scheduled','paused','archived']);
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const KEYS=new Set(['id','sponsor','message','cta','destination','logo_path','starts_at','ends_at','inventory','state','price_cents']);
const fail=(message,status=400,code='invalid_campaign')=>{throw Object.assign(new Error(message),{status,code});};
function boundedText(value,label,max,{optional=false}={}){
  if(typeof value!=='string')fail(label+' must be text.');
  const s=value.trim();
  if((!optional&&!s)||s.length>max||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s))fail('Invalid '+label+'.');
  return s;
}
function instant(value){
  // Require explicit offset. Reject JS Date's silent normalization of invalid
  // calendar dates; accept only seconds and at most three fractional digits.
  if(typeof value!=='string')fail('Choose a date and time with an explicit time zone.');
  const m=/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!m||+m[2]>23||+m[3]>59||+m[4]>59||!Number.isFinite(Date.parse(value)))fail('Invalid campaign date/time.');
  const day=new Date(m[1]+'T00:00:00Z');
  if(!Number.isFinite(day.valueOf())||day.toISOString().slice(0,10)!==m[1])fail('Invalid campaign calendar date.');
  return new Date(value).toISOString();
}
function destination(value){
  const s=boundedText(value,'destination',2048);
  if(!/^https:\/\//i.test(s)||/\s|\\/.test(s))fail('Use an absolute HTTPS sponsor link.');
  let url;try{url=new URL(s);}catch{fail('Invalid sponsor link.');}
  if(url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname.includes('.')||
     url.hostname.endsWith('.')||url.hostname.endsWith('.localhost')||url.hostname.endsWith('.local')||
     /^\d+(?:\.\d+){3}$/.test(url.hostname)||url.hostname.includes(':'))fail('Use a public HTTPS sponsor link.');
  return url.href;
}
export function normalizeCampaign(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!KEYS.has(k)))fail('Invalid campaign fields.');
  if(typeof input.id!=='string'||!ID.test(input.id))fail('Invalid campaign ID.');
  if(!CAMPAIGN_STATES.includes(input.state))fail('Invalid campaign state.');
  if(!Array.isArray(input.inventory)||!input.inventory.length||
    input.inventory.length>INVENTORY.length||new Set(input.inventory).size!==input.inventory.length||
    input.inventory.some(slot=>!INVENTORY.includes(slot)))fail('Select valid, distinct sponsorship placements.');
  const starts_at=instant(input.starts_at),ends_at=instant(input.ends_at);
  if(Date.parse(ends_at)<=Date.parse(starts_at))fail('Campaign end must follow its start.');
  if(!Number.isSafeInteger(input.price_cents)||input.price_cents<0||input.price_cents>100000000)fail('Enter a valid USD price in cents.');
  const logo_path=boundedText(input.logo_path,'logo path',160);
  // Only immutable approved same-site raster artwork; never arbitrary HTML,
  // SVG, remote images, paths with queries, redirects, or traversal.
  if(!/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(?:png|webp|jpg|jpeg)$/.test(logo_path))fail('Choose an approved local sponsor logo.');
  return Object.freeze({
    id:input.id,state:input.state,
    sponsor:boundedText(input.sponsor,'sponsor name',80),
    message:boundedText(input.message,'message',140,{optional:true}),
    cta:boundedText(input.cta,'link label',40),
    destination:destination(input.destination),logo_path,starts_at,ends_at,
    inventory:Object.freeze(INVENTORY.filter(slot=>input.inventory.includes(slot))),
    price_cents:input.price_cents,
  });
}
function epoch(now){
  const ms=now instanceof Date?now.valueOf():typeof now==='number'?now:NaN;
  if(!Number.isFinite(ms))fail('Invalid clock.',500,'invalid_clock');
  return ms;
}
export function campaignStatus(campaign,now=Date.now()){
  const t=epoch(now);
  if(campaign.state!=='scheduled')return campaign.state;
  if(t>=Date.parse(campaign.ends_at))return 'expired';
  return t<Date.parse(campaign.starts_at)?'upcoming':'active';
}
// Half-open interval: adjoining bookings are legal; overlapping exclusive
// placements are not. Drafts and paused/archived campaigns reserve nothing.
export function bookingConflicts(candidate,existing){
  const c=normalizeCampaign(candidate);
  if(c.state!=='scheduled')return [];
  return existing.flatMap(raw=>{
    const other=normalizeCampaign(raw);
    if(other.id===c.id||other.state!=='scheduled'||Date.parse(other.starts_at)>=Date.parse(c.ends_at)||
       Date.parse(c.starts_at)>=Date.parse(other.ends_at))return [];
    const slots=c.inventory.filter(slot=>other.inventory.includes(slot));
    return slots.length?[{campaign_id:other.id,inventory:slots}]:[];
  });
}
export function assertBookable(candidate,existing){
  if(bookingConflicts(candidate,existing).length)fail('A selected placement is already booked for part of this period.',409,'sponsorship_overlap');
  return normalizeCampaign(candidate);
}
export function sponsorDisclosure(slot,sponsor){
  if(!INVENTORY.includes(slot))fail('Invalid sponsorship placement.');
  const format=slot.split(':')[1];
  return format?FORMAT_NAMES[format]+' sponsored by '+sponsor:'Paid sponsorship by '+sponsor;
}
export function previewCreative(campaign,slot){
  const c=normalizeCampaign(campaign);
  if(!c.inventory.includes(slot))fail('This placement is not included in the campaign.');
  // No price, private notes, contact details, or membership fields leave
  // the campaign-management boundary.
  return Object.freeze({campaign_id:c.id,placement:slot,sponsor:c.sponsor,
    disclosure:sponsorDisclosure(slot,c.sponsor),message:c.message,
    cta:c.cta,destination:c.destination,logo_path:c.logo_path});
}
// A future delivery adapter must obtain adsAllowed from authoritative current
// eligibility, never from the player request. Unverified flags fail closed.
export function selectSponsorCreatives(campaigns,{enabled=false,adsAllowed=false,now=Date.now()}={}){
  if(enabled!==true||adsAllowed!==true)return {};
  let active;
  try{const t=epoch(now);active=campaigns.map(normalizeCampaign).filter(c=>campaignStatus(c,t)==='active');}
  catch{return {};}
  if(new Set(active.map(c=>c.id)).size!==active.length)return {};
  const result={};
  for(const slot of INVENTORY){
    const matches=active.filter(c=>c.inventory.includes(slot));
    // Never pick an arbitrary winner for corrupt/overlapping inventory.
    if(matches.length===1)result[slot]=previewCreative(matches[0],slot);
  }
  return result;
}
