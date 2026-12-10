// Native weekly contract: only hashed text and media metadata are retained
// in receipts. Names and source artwork remain in the private paired runtime.
import {createHash} from 'node:crypto';
import {STORE_LINKS,WEEKLY_HASH,validWeekEnd,seasonTitle} from './weekly-patreon-contract.mjs';
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}':JSON.stringify(value);
export const nativeHash=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:canonical(value)).digest('hex');
export const normalText=s=>String(s).replace(/\s+/gu,' ').trim();
// Remote presentation slots are inert, bounded identifiers safe for CSS selectors and filenames.
// The legacy manifests retain their exact historical slot rules by default.
export const validNativePanelId=id=>typeof id==='string'&&id.length<=64&&id===id.trim()&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(id);
export const validFlexibleSlots=slots=>slots.length>=4&&slots.length<=10&&slots.at(-1)?.id==='weekly-footer'&&new Set(slots.map(s=>s.id)).size===slots.length&&slots.every(s=>validNativePanelId(s.id));
const ids=['week-mixed','week-powered-cube','week-latest','perfect-dailies','hardest-daily','easiest-pick','season-mixed','season-powered-cube','season-latest','weekly-footer'];
// Presentation-only primitives keep the paired desktop independent of the
// game/serving model and private backend query modules.
export const EDITORIAL_FORMATS=Object.freeze(['mixed','powered-cube','latest']);
export function editorialDay(day){
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day+'T12:00:00Z'))||new Date(day+'T12:00:00Z').toISOString().slice(0,10)!==day)throw Error('weekly-invalid-day');
 return day;
}
const allowedLinks=new Set(Object.values(STORE_LINKS));
// Use the same unmarked Latest Set play route as the Daily home CTA.
export const LATEST_DAILY_LINK='https://packone.pro/?game=draft-run&set=latest&daily=1';
export function nativeTitle(end){
 validWeekEnd(end);
 const e=new Date(end+'T12:00:00Z'),s=new Date(e);s.setUTCDate(s.getUTCDate()-6);
 const date=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long',day:'numeric'});
 return 'Pack One Weekly | '+date.format(s)+' – '+date.format(e)+', '+end.slice(0,4);
}
export function blockText(b){
 if(b.type==='rank')return b.rank+'. '+b.name+' — '+b.value+(b.average===undefined?'':' rating · '+b.average+' average · '+b.days+' days');
 if(['p','h2','h3','link'].includes(b.type))return b.text;
 throw Error('native-block-type');
}
function articleTextManifest(editorial,title,orderedIds,{exactSlots=false,seasonResults=false,flexibleSlots=false}={}){
 if(editorial?.title!==title||!Array.isArray(editorial.blocks)||editorial.blocks.length<10||editorial.blocks.length>4000||!Array.isArray(editorial.media))throw Error('native-editorial');
 const slots=[];
 const text=editorial.blocks.map(b=>{
  if(b.type==='image'){
   if(!(flexibleSlots?validNativePanelId(b.id):orderedIds.includes(b.id))||typeof b.alt!=='string'||!b.alt.trim()||b.alt.length>200)throw Error('native-image-slot');
   slots.push({id:b.id,alt:b.alt});
   return {type:'image',id:b.id,alt_sha256:nativeHash(normalText(b.alt))};
  }
  const line=blockText(b);
  if(typeof line!=='string'||!normalText(line)||line.length>12000)throw Error('native-text');
  if(b.type==='link'&&!allowedLinks.has(b.href)&&!(seasonResults&&b.href===LATEST_DAILY_LINK))throw Error('native-link');
  return {type:b.type==='rank'?'p':b.type==='link'?'p':b.type,sha256:nativeHash(normalText(line)),...(b.type==='link'?{href:b.href}:{}),...((b.type==='rank'&&b.rank===1)||(b.type==='p'&&b.bold===true)?{bold:true}:{})};
 });
 if(JSON.stringify(slots)!==JSON.stringify(editorial.media)||(flexibleSlots?!validFlexibleSlots(slots):slots.length<4||slots.length>10||slots.some((s,i)=>i>0&&orderedIds.indexOf(s.id)<=orderedIds.indexOf(slots[i-1].id))||slots.at(-1)?.id!=='weekly-footer'||exactSlots&&slots.length!==orderedIds.length))throw Error('native-media-order');
 if(Object.values(STORE_LINKS).some(href=>text.filter(b=>b.href===href).length!==1))throw Error('native-store-links');
 if(seasonResults&&text.filter(b=>b.href===LATEST_DAILY_LINK).length>1)throw Error('native-duplicate-daily-link');
 return text;
}
export function nativeTextManifest(editorial,end,{flexibleSlots=false}={}){return articleTextManifest(editorial,nativeTitle(end),ids,{flexibleSlots});}
const seasonIds=['season-mixed','season-powered-cube','season-latest','weekly-footer'];
export function nativeSeasonTextManifest(editorial,seasonName,{flexibleSlots=false}={}){return articleTextManifest(editorial,seasonTitle('season-results',seasonName),seasonIds,{exactSlots:true,seasonResults:true,flexibleSlots});}
export function validateNativeMedia(manifest,text){
 if(!Array.isArray(manifest)||!Array.isArray(text)||manifest.length!==text.filter(b=>b.type==='image').length||manifest.length>10)throw Error('native-media-count');
 const slots=text.filter(b=>b.type==='image');
 let total=0;
 return manifest.map((m,i)=>{
  if(Object.keys(m).sort().join(',')!=='bytes,height,id,sha256,width'||m.id!==slots[i].id||!WEEKLY_HASH.test(m.sha256||'')||
    !Number.isInteger(m.width)||m.width<100||m.width>2000||!Number.isInteger(m.height)||m.height<100||m.height>5000||
    !Number.isInteger(m.bytes)||m.bytes<100||m.bytes>12_000_000)throw Error('native-media-invalid');
  total+=m.bytes;if(total>40_000_000)throw Error('native-media-too-large');
  return {id:m.id,width:m.width,height:m.height,bytes:m.bytes,sha256:m.sha256};
 });
}
export function packageFromText(text,rendered){
 const manifest=validateNativeMedia(rendered.map(m=>({id:m.id,width:m.width,height:m.height,bytes:m.png.length,sha256:nativeHash(m.png)})),text);
 return {body_sha256:nativeHash(text),manifest_sha256:nativeHash(manifest),text_manifest:text,media_manifest:manifest};
}
export function nativePackage(editorial,rendered,end){return packageFromText(nativeTextManifest(editorial,end),rendered);}
export function nativeSeasonPackage(editorial,rendered,seasonName){return packageFromText(nativeSeasonTextManifest(editorial,seasonName),rendered);}
export function checkNativePackage(pack){
 if(!pack||!Array.isArray(pack.text_manifest)||pack.body_sha256!==nativeHash(pack.text_manifest))throw Error('native-body-mismatch');
 const media=validateNativeMedia(pack.media_manifest,pack.text_manifest);
 if(pack.manifest_sha256!==nativeHash(media))throw Error('native-manifest-mismatch');
 return true;
}

// Closed, non-personal diagnostics. Never retain raw provider errors or HTML.
export const NATIVE_REVIEW_STAGES=Object.freeze(['unknown','admission','creator','create','editor','audience','text','inline-upload','alt-text','draft-validation','confirmation','publish','receipt']);
export const nativeReviewStage=value=>NATIVE_REVIEW_STAGES.includes(value)?value:'unknown';
export function nativeReviewStatus(value){
 const m=String(value||'').match(/^review-(?:before-confirm|after-confirm)-(.+)$/);
 return m?'review-'+nativeReviewStage(m[1]):'review-required';
}
