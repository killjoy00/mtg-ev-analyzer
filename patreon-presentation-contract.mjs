// V1 carries inert, authenticated presentation data, never executable updates.
// Stable text/link/media receipt constraints are still independently validated.
import {nativeHash,nativeTextManifest,nativeSeasonTextManifest} from './weekly-native-contract.mjs';
import {additionalNativeTextManifest} from './patreon-native-additional-contract.mjs';
export const PRESENTATION_VERSION=1;
export const PRESENTATION_PANEL_IDS=Object.freeze([
 'week-mixed','week-powered-cube','week-latest','perfect-dailies','hardest-daily','easiest-pick',
 'season-mixed','season-powered-cube','season-latest','weekly-footer','guide-chart','guide-table-1','guide-example-1','guide-example-2'
]);
export const BRAND_MARKERS=Object.freeze({css:'/* packone-local-brand-v1 */',logo:'packone-brand-logo-v1',ios:'packone-brand-ios-v1',android:'packone-brand-android-v1'});
const KINDS=['weekly','season-results','midseason-guide','pick-of-week'];
const sha=/^[a-f0-9]{64}$/;
const keys=(value,expected)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===expected;
export function presentationKind(action){
 return ({'native-prepare':'weekly','native-claim':'weekly','season-native-prepare':'season-results','season-native-claim':'season-results','season-guide-native-prepare':'midseason-guide','season-guide-native-claim':'midseason-guide','pick-native-prepare':'pick-of-week','pick-native-claim':'pick-of-week'})[action]||null;
}
export const presentationTicketVersion=kind=>({'weekly':4,'season-results':5,'midseason-guide':6,'pick-of-week':7})[kind];
export function presentationTextManifest(kind,editorial,article){
 if(kind==='weekly')return nativeTextManifest(editorial,article.end);
 if(kind==='season-results')return nativeSeasonTextManifest(editorial,article.seasonName);
 if(['midseason-guide','pick-of-week'].includes(kind))return additionalNativeTextManifest(editorial,{kind,seasonName:article.seasonName});
 throw Error('presentation-kind');
}
const documentPrefix='<!doctype html><html lang="en"><head>';
function validateStaticHtml(html){
 if(typeof html!=='string'||html.length>650000||!html.startsWith(documentPrefix)||!html.endsWith('</body></html>')||
    html.split(BRAND_MARKERS.css).length!==2||!html.includes('<style>'+BRAND_MARKERS.css)||
    /<\s*(?:script|iframe|frame|object|embed|link|form|input|textarea|select|base|video|audio|portal|template)\b/i.test(html)||
    /<\s*meta\b[^>]*\bhttp-equiv\s*=/i.test(html)||/<[^>]+\s+on[a-z]+\s*=/i.test(html))throw Error('presentation-static-document');
}
export function validatePresentation(plan,{kind,article,title,bodySha}){
 if(!keys(plan,'document,editorial,kind,revision,sha256,version')||plan.version!==PRESENTATION_VERSION||
    !KINDS.includes(kind)||plan.kind!==kind||!(/^[a-f0-9]{40}$/.test(plan.revision)||plan.revision==='unbundled')||!sha.test(plan.sha256||''))throw Error('presentation-version');
 const {sha256,...payload}=plan;
 if(nativeHash(payload)!==sha256)throw Error('presentation-digest');
 if(!keys(plan.editorial,'blocks,media,title')||plan.editorial.title!==title||!Array.isArray(plan.editorial.blocks)||!Array.isArray(plan.editorial.media))throw Error('presentation-editorial');
 // Only the existing closed block protocol is accepted. No raw HTML in
 // the native editor, and no new links outside its independent allowlist.
 for(const b of plan.editorial.blocks){
  if(!b||typeof b!=='object'||Array.isArray(b))throw Error('presentation-block');
  if(b.type==='image'){if(!keys(b,'alt,id,type'))throw Error('presentation-block');}
  else if(b.type==='rank'){
   if(!(keys(b,'name,rank,type,value')||keys(b,'average,days,name,rank,type,value'))||
      !Number.isSafeInteger(b.rank)||b.rank<1||b.rank>5||typeof b.name!=='string'||typeof b.value!=='string'||
      ('average' in b&&(typeof b.average!=='string'||typeof b.days!=='string')))throw Error('presentation-rank');
  }else if(b.type==='link'){if(!keys(b,'href,text,type'))throw Error('presentation-block');}
  else if(['p','h2','h3'].includes(b.type)){
   if(!(keys(b,'text,type')||b.type==='p'&&keys(b,'bold,text,type')&&b.bold===true))throw Error('presentation-block');
  }else throw Error('presentation-block');
 }
 if(nativeHash(presentationTextManifest(kind,plan.editorial,article))!==bodySha)throw Error('presentation-body-mismatch');
 if(kind==='pick-of-week'){
  if(plan.document!==null)throw Error('presentation-pick-document');
 }else{
  if(plan.editorial.media.some(m=>!PRESENTATION_PANEL_IDS.includes(m.id)))throw Error('presentation-panel');
  validateStaticHtml(plan.document);
 }
 if(Buffer.byteLength(JSON.stringify(plan),'utf8')>850000)throw Error('presentation-size');
 return plan;
}
export function staticPresentationDocument(html,brand){
 validateStaticHtml(html);
 if(!brand||typeof brand.css!=='string'||!['logo','ios','android'].every(k=>typeof brand[k]==='string'&&/^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/=]+$/.test(brand[k])))throw Error('presentation-brand');
 // Insert the trusted bundled CSS in the dedicated style slot only.
 let document=html.replace('<style>'+BRAND_MARKERS.css,()=>'<style>'+brand.css);
 for(const k of ['logo','ios','android'])document=document.replaceAll('src="'+BRAND_MARKERS[k]+'"',()=> 'src="'+brand[k]+'"');
 if(/src="packone-brand-/.test(document))throw Error('presentation-brand');
 const csp="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data: https://cards.scryfall.io; font-src data:; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
 return document.replace(documentPrefix,()=>documentPrefix+'<meta http-equiv="Content-Security-Policy" content="'+csp+'">');
}
