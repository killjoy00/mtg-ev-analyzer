import {inflateSync} from 'node:zlib';
// Pure campaign policy. No database, network, cookies, or live delivery.
export const FORMATS=Object.freeze(['mixed','powered-cube','latest']);
export const FORMAT_NAMES=Object.freeze({mixed:'Draft Run','powered-cube':'Powered Cube',latest:'Latest Set'});
export const INVENTORY=Object.freeze(['home_banner',...FORMATS.flatMap(f=>['format_home:'+f,'daily_result:'+f])]);
// Explicit reservations for the opt-in presenting layout. Preserve the
// original seven-slot package and legacy clients.
export const PRESENTING_LAYOUT='presenting-v1';
export const PRESENTING_HOME='presenting_home';
export const LEADERBOARD='leaderboard';
export const ALL_INVENTORY=Object.freeze([...INVENTORY,PRESENTING_HOME,LEADERBOARD]);
export const SOCIAL_CHANNELS=Object.freeze(['bluesky','youtube']);
export const CAMPAIGN_STATES=Object.freeze(['draft','scheduled','paused','archived']);
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const KEYS=new Set(['id','sponsor','message','cta','destination','logo_path','starts_at','ends_at','inventory','state','price_cents','presentation']);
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
// Artwork is owner-approved; store bounded, canonical raster bytes inline.
// Only PNG with bounded decoded dimensions; never store external tracking
// URLs, arbitrary SVG, or metadata from the uploaded image.
const PNG_PREFIX='data:image/png;base64,';
const PNG_MAGIC=Buffer.from('89504e470d0a1a0a','hex');
function crc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes){
    crc^=byte;
    for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}
export function approvedLogo(value){
  if(typeof value!=='string')fail('Choose an approved logo.');
  if(/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(?:png|webp|jpg|jpeg)$/.test(value))return value;
  if(!value.startsWith(PNG_PREFIX)||value.length>65536)fail('Choose a PNG logo of at most 48 KB.');
  const encoded=value.slice(PNG_PREFIX.length);
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))fail('Invalid logo encoding.');
  const bytes=Buffer.from(encoded,'base64');
  if(bytes.toString('base64')!==encoded||!bytes.subarray(0,8).equals(PNG_MAGIC))fail('Invalid PNG logo.');
  const chunks=[],compressed=[];let header=null,ended=false,seenData=false,offset=8;
  while(offset+12<=bytes.length){
    const start=offset,n=bytes.readUInt32BE(offset),type=bytes.toString('ascii',offset+4,offset+8);
    if(n>bytes.length-offset-12||!/^[A-Za-z]{4}$/.test(type))fail('Invalid PNG chunk.');
    const data=bytes.subarray(offset+8,offset+8+n);
    if(crc32(bytes.subarray(offset+4,offset+8+n))!==bytes.readUInt32BE(offset+8+n))fail('Invalid PNG checksum.');
    offset+=12+n;
    if(!header&&type!=='IHDR')fail('Invalid PNG header.');
    if(type==='IHDR'){
      if(header||n!==13)fail('Invalid PNG header.');
      const width=data.readUInt32BE(0),height=data.readUInt32BE(4),channels=data[9]===6?4:data[9]===2?3:0;
      if(!width||width>512||!height||height>256||data[8]!==8||!channels||data[10]||data[11]||data[12])fail('Use a non-interlaced RGB or RGBA PNG up to 512 × 256.');
      header={width,height,channels};chunks.push(bytes.subarray(start,offset));
    }else if(type==='IDAT'){
      if(ended||!n)fail('Invalid PNG data.');
      seenData=true;compressed.push(data);chunks.push(bytes.subarray(start,offset));
    }else if(type==='IEND'){
      if(!seenData||n||offset!==bytes.length)fail('Invalid PNG ending.');
      chunks.push(bytes.subarray(start,offset));ended=true;break;
    }else if(type[0]===type[0].toUpperCase())fail('Unsupported critical PNG chunk.');
    // Ancillary chunks (including metadata, color profiles and animation)
    // are intentionally not copied into the canonical stored artwork.
  }
  if(!header||!ended)fail('Incomplete PNG logo.');
  const stride=1+header.width*header.channels,expected=stride*header.height;
  let pixels;try{pixels=inflateSync(Buffer.concat(compressed),{maxOutputLength:expected});}catch{fail('Invalid PNG pixel data.');}
  if(pixels.length!==expected)fail('Invalid PNG pixel data.');
  for(let i=0;i<expected;i+=stride)if(pixels[i]>4)fail('Invalid PNG row filter.');
  return PNG_PREFIX+Buffer.concat([PNG_MAGIC,...chunks]).toString('base64');
}

const ART_PATH=/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(?:png|webp|jpg|jpeg)$/;
function presentationOf(value,inventory){
  const reserved=inventory.includes(PRESENTING_HOME)||inventory.includes(LEADERBOARD);
  if(value==null){
    if(reserved)fail('Choose the presenting-partner layout for these placements.');
    return null;
  }
  const keys=['variant','desktop_banner_path','mobile_banner_path','dark_logo_path','leaderboard_logo_path','leaderboard_dark_logo_path','social_channels'];
  if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!keys.includes(k))||
     value.variant!==PRESENTING_LAYOUT||!inventory.includes(PRESENTING_HOME)||!INVENTORY.every(s=>inventory.includes(s)))
    fail('The presenting partner must reserve the home banner, all three Daily home and result placements, and the presenting credit.');
  const result={variant:PRESENTING_LAYOUT};
  for(const key of keys.slice(1).filter(key=>key!=='social_channels')){
    const path=value[key];
    if(path==null||path===''){
      if(key==='desktop_banner_path'||key==='mobile_banner_path')fail('Choose both approved banner images.');
      continue;
    }
    if(typeof path!=='string'||!ART_PATH.test(path))fail('Use an approved Pack One artwork path.');
    if(key.startsWith('leaderboard_')&&!inventory.includes(LEADERBOARD))fail('Reserve leaderboard attribution before adding its artwork.');
    result[key]=path;
  }
  if(result.leaderboard_dark_logo_path&&!result.leaderboard_logo_path)fail('Choose a leaderboard logo before its dark-theme version.');
  if(value.social_channels!==undefined){
    const channels=value.social_channels;
    if(!Array.isArray(channels)||channels.length>SOCIAL_CHANNELS.length||new Set(channels).size!==channels.length||
      channels.some(c=>!SOCIAL_CHANNELS.includes(c)))fail('Select valid, distinct featured social channels.');
    if(channels.length)result.social_channels=Object.freeze(SOCIAL_CHANNELS.filter(c=>channels.includes(c)));
  }
  return Object.freeze(result);
}
export function normalizeCampaign(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!KEYS.has(k)))fail('Invalid campaign fields.');
  if(typeof input.id!=='string'||!ID.test(input.id))fail('Invalid campaign ID.');
  if(!CAMPAIGN_STATES.includes(input.state))fail('Invalid campaign state.');
  if(!Array.isArray(input.inventory)||!input.inventory.length||
    input.inventory.length>ALL_INVENTORY.length||new Set(input.inventory).size!==input.inventory.length||
    input.inventory.some(slot=>!ALL_INVENTORY.includes(slot)))fail('Select valid, distinct sponsorship placements.');
  const starts_at=instant(input.starts_at),ends_at=instant(input.ends_at);
  if(Date.parse(ends_at)<=Date.parse(starts_at))fail('Campaign end must follow its start.');
  if(!Number.isSafeInteger(input.price_cents)||input.price_cents<0||input.price_cents>100000000)fail('Enter a valid USD price in cents.');
  const logo_path=approvedLogo(input.logo_path),presentation=presentationOf(input.presentation,input.inventory);
  return Object.freeze({
    id:input.id,state:input.state,
    sponsor:boundedText(input.sponsor,'sponsor name',80),
    message:boundedText(input.message,'message',140,{optional:true}),
    cta:boundedText(input.cta,'link label',40),
    destination:destination(input.destination),logo_path,starts_at,ends_at,
    inventory:Object.freeze(ALL_INVENTORY.filter(slot=>input.inventory.includes(slot))),
    price_cents:input.price_cents,...(presentation?{presentation}:{}),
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
  if(!ALL_INVENTORY.includes(slot))fail('Invalid sponsorship placement.');
  if(slot===PRESENTING_HOME||slot===LEADERBOARD)return 'All three Dailies presented by '+sponsor;
  const format=slot.split(':')[1];
  return format?FORMAT_NAMES[format]+' sponsored by '+sponsor:'Paid sponsorship by '+sponsor;
}
export function previewCreative(campaign,slot,{presenting=true}={}){
  const c=normalizeCampaign(campaign);
  if(!c.inventory.includes(slot))fail('This placement is not included in the campaign.');
  // No price, private notes, contact details, or membership fields leave
  // the campaign-management boundary.
  return Object.freeze({campaign_id:c.id,placement:slot,sponsor:c.sponsor,
    disclosure:slot==='home_banner'&&FORMATS.every(f=>c.inventory.includes('format_home:'+f)&&c.inventory.includes('daily_result:'+f))?'All three Dailies sponsored by '+c.sponsor:sponsorDisclosure(slot,c.sponsor),message:c.message,
    cta:c.cta,destination:c.destination,logo_path:c.logo_path,
    ...(presenting&&c.presentation&&!slot.startsWith('format_home:')?{presentation:Object.fromEntries(Object.entries(c.presentation).filter(([key])=>key!=='social_channels'))}:{})});
}
// A future delivery adapter must obtain adsAllowed from authoritative current
// eligibility, never from the player request. Unverified flags fail closed.
export function selectSponsorCreatives(campaigns,{enabled=false,adsAllowed=false,now=Date.now(),presenting=false}={}){
  if(enabled!==true||adsAllowed!==true)return {};
  let active;
  try{const t=epoch(now);active=campaigns.map(normalizeCampaign).filter(c=>campaignStatus(c,t)==='active');}
  catch{return {};}
  if(new Set(active.map(c=>c.id)).size!==active.length)return {};
  const winners={};
  for(const slot of ALL_INVENTORY){
    const matches=active.filter(c=>c.inventory.includes(slot));
    // Never pick an arbitrary winner for corrupt/overlapping inventory.
    if(matches.length===1)winners[slot]=matches[0];
  }
  const partner=presenting?winners[PRESENTING_HOME]:null;
  const complete=Boolean(partner?.presentation&&INVENTORY.every(s=>winners[s]?.id===partner.id));
  const result={};
  for(const slot of ALL_INVENTORY){
    const winner=winners[slot];
    if(!winner)continue;
    if(slot===PRESENTING_HOME||slot===LEADERBOARD){
      if(!complete||winner.id!==partner.id)continue;
    }
    if(complete&&slot.startsWith('format_home:'))continue;
    result[slot]=previewCreative(winner,slot,{presenting:complete&&winner.id===partner.id});
  }
  return result;
}
