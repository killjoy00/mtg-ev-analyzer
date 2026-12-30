// Google Ads measurement for visitors who arrived from a Google ad. bootstrap
// imports this only for them, so other visitors never load the Google tag.
export const GOOGLE_TAG_ID='AW-18520723542';
export const FIRST_DAILY_SEND_TO='AW-18520723542/ByZ6CP_N99cdENagr_9E';
export const ARRIVAL_KEY='pack1-ad-arrival-v1';
const REPORTED_KEY='pack1-ad-conversion-v1';
export const ARRIVAL_TTL_MS=7*24*60*60*1000;
const CLICK_PARAMS=['gclid','gbraid','wbraid'];
const CLICK_ID=/^[A-Za-z0-9_-]{10,512}$/;
// Google's EU user consent policy covers the EEA, the UK and Switzerland. The
// website has no consent prompt, so advertising storage stays denied there.
export const CONSENT_REGIONS=Object.freeze(['AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE','IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE','IS','LI','NO','GB','CH']);
const reported=new Set();
let loaded=false;

export function clickParams(search) {
  const params=new URLSearchParams(search);
  return CLICK_PARAMS.filter(key=>CLICK_ID.test(params.get(key)||'')).map(key=>[key,params.get(key)]);
}
// Account, sign-in, membership and profile addresses can carry one-time codes
// or identify a player. Only the Daily home and game pages are measured.
export function measurablePage(location) {
  const params=new URLSearchParams(location.search);
  // Only the live site: previews, tests and local copies never contact Google.
  return location.hostname==='packone.pro'&&location.pathname==='/'&&!location.hash&&
    [...params.keys()].every(key=>['game','daily','set','board','run','gad_source','gad_campaignid','utm_source','utm_medium','utm_campaign','utm_term','utm_content','utm_id',...CLICK_PARAMS].includes(key));
}
// The click is kept for a week because a visitor can open the Daily before
// Google's tag has loaded on the page they landed on.
export function recentArrival(storage=globalThis.localStorage,now=Date.now()) {
  try {
    const saved=JSON.parse(storage.getItem(ARRIVAL_KEY)||'null');
    if(!saved)return null;
    const click=clickParams(new URLSearchParams(saved.click).toString());
    if(click.length&&now>=saved.at&&now-saved.at<ARRIVAL_TTL_MS)return click;
    storage.removeItem(ARRIVAL_KEY);
  } catch { /* Storage is optional. */ }
  return null;
}
export const reportedPageUrl=click=>'https://packone.pro/?'+new URLSearchParams(click);
const optedOut=()=>globalThis.navigator?.globalPrivacyControl===true;

export function installArrivalMeasurement({location=globalThis.location,doc=document,win=window,storage=globalThis.localStorage,now=Date.now()}={}) {
  if(optedOut()||!measurablePage(location))return false;
  const landed=clickParams(location.search);
  if(landed.length)try{storage.setItem(ARRIVAL_KEY,JSON.stringify({at:now,click:landed}));}catch{ /* This page can still measure its own click. */ }
  const click=landed.length?landed:recentArrival(storage,now);
  if(!click)return false;
  if(loaded)return true;
  loaded=true;
  win.dataLayer=win.dataLayer||[];
  win.gtag=win.gtag||function gtag(){win.dataLayer.push(arguments);};
  win.gtag('consent','default',{ad_storage:'granted',ad_user_data:'granted',ad_personalization:'denied',analytics_storage:'denied'});
  win.gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',region:[...CONSENT_REGIONS]});
  win.gtag('set','ads_data_redaction',true);
  win.gtag('set',{page_location:reportedPageUrl(click),page_referrer:'',page_title:'Pack One',allow_ad_personalization_signals:false});
  win.gtag('js',new Date(now));
  win.gtag('config',GOOGLE_TAG_ID,{allow_enhanced_conversions:false,send_page_view:false});
  const script=doc.createElement('script');
  script.async=true;script.src='https://www.googletagmanager.com/gtag/js?id='+GOOGLE_TAG_ID;
  doc.head.append(script);
  return true;
}

// The reference comes from the backend and only for a confirmed first Daily.
export function reportFirstDaily(reference,{win=window,storage=globalThis.localStorage}={}) {
  if(!/^[a-f0-9]{32}$/.test(reference||'')||reported.has(reference))return false;
  if(!installArrivalMeasurement({win,storage}))return false;
  try{if(storage.getItem(REPORTED_KEY)===reference)return false;}catch{ /* transaction_id still prevents a second count. */ }
  reported.add(reference);
  win.gtag('event','conversion',{send_to:FIRST_DAILY_SEND_TO,transaction_id:reference,
    event_callback:()=>{try{storage.setItem(REPORTED_KEY,reference);}catch{ /* Storage is optional. */ }}});
  return true;
}
