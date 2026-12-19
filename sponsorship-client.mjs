import {accountCsrfToken,ensurePackSession,firstPartyAuthEnabled,storedAccountToken,ACCOUNT_SIGNAL_KEY} from './growth-api.mjs';
import {onAppRender} from './render-lifecycle.mjs';
export const directSponsorsEnabled=()=>globalThis.PACKONE_SPONSORSHIPS?.enabled===true;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const slotPattern=/^(home_banner|presenting_home|leaderboard|(format_home|daily_result):(mixed|powered-cube|latest))$/;
const artwork=/^\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)$/;
function validPresentation(p){
  return p?.variant==='presenting-v1'&&typeof p.desktop_banner_path==='string'&&artwork.test(p.desktop_banner_path)
    &&typeof p.mobile_banner_path==='string'&&artwork.test(p.mobile_banner_path)
    &&['dark_logo_path','leaderboard_logo_path','leaderboard_dark_logo_path'].every(k=>p[k]===undefined||(typeof p[k]==='string'&&artwork.test(p[k])));
}
export function validatedCreative(value,slot,now=Date.now()){
  if(!value||!slotPattern.test(slot)||value.placement!==slot||!uuid.test(value.view_id||'')||!uuid.test(value.campaign_id||''))return null;
  const expires=Date.parse(value.expires_at);
  if(!Number.isFinite(expires)||expires<=now||expires>now+310000)return null;
  for(const [key,max] of [['sponsor',100],['message',220],['cta',48],['disclosure',180]])if(typeof value[key]!=='string'||(key!=='message'&&!value[key].trim())||value[key].length>max)return null;
  let url;try{url=new URL(value.destination);}catch{return null;}
  if(url.protocol!=='https:'||url.username||url.password||url.port)return null;
  if(typeof value.logo_path!=='string'||value.logo_path.length>65536||!(/^(\/assets\/sponsors\/[a-z0-9][a-z0-9_-]{0,110}\.(png|webp|jpg|jpeg)|data:image\/png;base64,[A-Za-z0-9+/]+={0,2})$/.test(value.logo_path)))return null;
  if((value.presentation!==undefined&&!validPresentation(value.presentation))||(['presenting_home','leaderboard'].includes(slot)&&!value.presentation))return null;
  return value;
}
// Only the public campaign reference and placement are included in a
// player-initiated support email. Never include the view/player/session ID.
export function sponsorReportUrl(creative){
  if(!uuid.test(creative?.campaign_id||'')||!slotPattern.test(creative?.placement||''))return null;
  return 'mailto:admin@packone.pro?subject='+encodeURIComponent('Report a Pack One sponsorship')+'&body='+encodeURIComponent('Campaign: '+creative.campaign_id+'\nPlacement: '+creative.placement+'\n\nWhat is inappropriate or concerning?\n');
}
export function sponsorExplanation(slot){
  const format=({'mixed':'Draft Run','powered-cube':'Powered Cube','latest':'Latest Set'})[slot?.split(':')[1]];
  return (slot==='leaderboard'?'This sponsor booked leaderboard attribution.':slot==='presenting_home'?'This sponsor booked all three Dailies.':format?'This sponsor booked the '+format+' Daily placement.':'This sponsor booked the Daily home placement.')+' Pack One selects direct sponsorships by placement, campaign dates and ad-free membership eligibility, not your picks or activity on other companies’ sites.';
}

let stopped=false,installed=false;
const mounted=new Map(),cache=new Map(),sent=new Map(),cleanups=new Set(),deliveryVisits=new Map();
async function request(path,body,passive=false){
  if(stopped||(!passive&&!directSponsorsEnabled()))return null;
  const token=await ensurePackSession();
  if(stopped)return null;
  const first=firstPartyAuthEnabled(),headers={};
  if(first){if(body){const csrf=accountCsrfToken();if(csrf)headers['x-pack1-csrf']=csrf;}}
  else {if(token)headers.authorization='Bearer '+token;const account=storedAccountToken();if(account)headers['x-pack1-auth-session']=account;}
  if(body)headers['content-type']='application/json';
  const base=globalThis.PACK1_API?.draftRunUrl;
  if(!base)return null;
  const r=await fetch(base.replace(/\/$/,'')+path,{method:body?'POST':'GET',headers,credentials:first?'include':'omit',cache:'no-store',body:body?JSON.stringify(body):undefined,keepalive:!!body,signal:AbortSignal.timeout(8000)});
  return r.ok?await r.json():null;
}
function load(key,query){
  if(stopped||!directSponsorsEnabled())return Promise.resolve({});
  const old=cache.get(key);if(old&&old.until>Date.now())return old.promise;
  const visit=globalThis.crypto?.randomUUID?.()||null;
  const fullQuery=visit?query+'&visit='+encodeURIComponent(visit):query;
  const raw=request('/v1/sponsorships?'+fullQuery).catch(()=>null);
  if(visit)deliveryVisits.set(key,{visit,at:Date.now(),ok:raw.then(r=>r?.enabled===true).catch(()=>false)});
  const promise=raw.then(r=>r?.creatives||{});
  cache.set(key,{until:Date.now()+240000,promise});if(cache.size>24)cache.delete(cache.keys().next().value);
  return promise;
}
export function loadHomeSponsorship(doc=document){
  if(!doc.querySelector('[data-daily-home]'))return Promise.resolve({});
  return load('home','surface=home&layout=presenting-v1').then(data=>{
    const creatives={...data};
    const header=validatedCreative(creatives.presenting_home,'presenting_home'),banner=validatedCreative(creatives.home_banner,'home_banner');
    if(!header||!banner?.presentation||header.campaign_id!==banner.campaign_id||header.sponsor!==banner.sponsor||header.expires_at!==banner.expires_at||header.presentation.desktop_banner_path!==banner.presentation.desktop_banner_path||header.presentation.mobile_banner_path!==banner.presentation.mobile_banner_path){
      delete creatives.presenting_home;
      if(banner?.presentation){const {presentation,...standard}=banner;creatives.home_banner=standard;}
    }
    return creatives;
  });
}
function clear(node){
  const m=mounted.get(node);if(m){m.dispose();mounted.delete(node);}
  if(node.dataset.directSponsor){node.replaceChildren();node.hidden=true;delete node.dataset.directSponsor;delete node.dataset.slotContent;}
}
function stop(){stopped=true;cache.clear();deliveryVisits.clear();for(const node of mounted.keys())clear(node);for(const fn of [...cleanups])fn();cleanups.clear();}
function emit(c,kind){
  const key=c.view_id+':'+kind;if(stopped||sent.has(key)||Date.now()>=Date.parse(c.expires_at))return;
  const prior=kind==='rendered'?Promise.resolve():sent.get(c.view_id+':rendered');
  if(!prior)return;
  const job=prior.then(()=>request('/v1/sponsorships/event',{view_id:c.view_id,kind})).catch(()=>null);sent.set(key,job);
  if(sent.size>240)sent.delete(sent.keys().next().value);
}
export function mountSponsor(node,creative,slot){
  const c=validatedCreative(creative,slot);
  if(stopped||!node?.isConnected||!c)return false;
  if(mounted.get(node)?.id===c.view_id&&node.firstChild)return true;
  clear(node);
  const doc=node.ownerDocument,wrap=doc.createElement('div');wrap.className='direct-sponsor';
  const label=doc.createElement('span');label.className='direct-sponsor-disclosure';label.textContent=c.disclosure;
  const image=doc.createElement('img');image.src=c.logo_path;image.alt=c.sponsor;image.decoding='async';image.referrerPolicy='no-referrer';
  const copy=doc.createElement('span');copy.className='direct-sponsor-message';copy.textContent=c.message;
  const link=doc.createElement('a');link.href=c.destination;link.target='_blank';link.rel='sponsored noopener noreferrer';link.referrerPolicy='no-referrer';link.className='direct-sponsor-cta';link.textContent=c.cta+' →';link.addEventListener('click',()=>emit(c,'click'));
  const details=doc.createElement('details');details.className='direct-sponsor-about';
  const summary=doc.createElement('summary');summary.textContent='About / report';summary.setAttribute('aria-label','About or report this sponsorship');
  const explanation=doc.createElement('p');explanation.textContent=sponsorExplanation(slot);
  const report=doc.createElement('a');report.textContent='Report inappropriate ad';report.href=sponsorReportUrl(c);
  const contact=doc.createElement('small');contact.textContent='Email admin@packone.pro if your mail app does not open.';
  details.append(summary,explanation,report,contact);
  const presentation=c.presentation;
  if(presentation){
    const mark=(light,dark)=>{
      const box=doc.createElement('span');box.className='direct-sponsor-mark';
      if(light){const img=image.cloneNode();img.src=light;box.append(img);}
      if(dark){const img=image.cloneNode();img.src=dark;img.className='direct-sponsor-dark-mark';box.classList.add('has-dark-mark');box.append(img);}
      return box;
    };
    summary.textContent='i';summary.className='direct-sponsor-info';
    if(slot==='presenting_home'){
      wrap.classList.add('direct-sponsor-presenting');
      label.textContent='Presented by';wrap.setAttribute('aria-label','Presented by '+c.sponsor);
      wrap.append(label,mark(c.logo_path,presentation.dark_logo_path));
    }else if(slot==='home_banner'){
      wrap.classList.add('direct-sponsor-graphic');
      const picture=doc.createElement('picture'),source=doc.createElement('source'),banner=doc.createElement('img');
      source.media='(max-width: 600px)';source.srcset=presentation.mobile_banner_path;
      banner.src=presentation.desktop_banner_path;banner.alt=c.sponsor;banner.referrerPolicy='no-referrer';
      picture.append(source,banner);link.replaceChildren(picture);link.setAttribute('aria-label','Visit '+c.sponsor+' (sponsored)');
      banner.addEventListener('error',()=>{wrap.classList.remove('direct-sponsor-graphic');link.textContent=c.cta+' →';wrap.replaceChildren(label,image,copy,link,details);},{once:true});
      wrap.append(link,details);
    }else if(slot==='leaderboard'){
      wrap.classList.add('direct-sponsor-leaderboard');label.textContent='Presented by';
      link.textContent=c.sponsor;link.setAttribute('aria-label','Presented by '+c.sponsor+' (sponsored)');
      wrap.append(mark(presentation.leaderboard_logo_path,presentation.leaderboard_dark_logo_path),label,link,details);
    }else{
      wrap.classList.add('direct-sponsor-compact-result');link.textContent='Visit '+c.sponsor+' →';
      wrap.append(mark(c.logo_path,presentation.dark_logo_path),label,link,details);
    }
  }else wrap.append(label,image,copy,link,details);
  node.replaceChildren(wrap);node.dataset.directSponsor='1';node.dataset.slotContent='sponsor';node.hidden=false;
  let timer=null,ratio=0,observer=null;
  const reset=()=>{if(timer!==null)clearTimeout(timer);timer=null;};
  const check=()=>{reset();if(ratio>=.5&&!doc.hidden&&node.isConnected&&!node.hidden)timer=setTimeout(()=>{if(ratio>=.5&&!doc.hidden&&node.isConnected&&!node.hidden)emit(c,'viewable');},1000);};
  if(typeof IntersectionObserver==='function'){observer=new IntersectionObserver(entries=>{ratio=entries.at(-1)?.intersectionRatio||0;check();},{threshold:[0,.5,1]});observer.observe(wrap);doc.addEventListener('visibilitychange',check);}
  const expiry=setTimeout(()=>clear(node),Math.max(0,Date.parse(c.expires_at)-Date.now()));
  mounted.set(node,{id:c.view_id,dispose(){reset();clearTimeout(expiry);observer?.disconnect();doc.removeEventListener('visibilitychange',check);}});
  emit(c,'rendered');return true;
}
export function installDirectSponsors(doc=document){
  if(installed)return;installed=true;
  globalThis.addEventListener?.('packone-account-changed',stop,{once:true});
  globalThis.addEventListener?.('storage',e=>{if(e.key===ACCOUNT_SIGNAL_KEY||e.key==='pack1-auth-session-v1'||e.key===null)stop();});
  if(directSponsorsEnabled()){
    let home=null,result=null,board=null;
    onAppRender(async()=>{
      for(const [node,m] of mounted)if(!node.isConnected||!node.firstChild){m.dispose();mounted.delete(node);}
      if(stopped)return;
      const h=doc.querySelector('[data-daily-home]'),r=doc.querySelector('[data-sponsor-run]'),b=doc.querySelector('[data-sponsor-slot="leaderboard"]');
      if(h&&h!==home){home=h;const data=await loadHomeSponsorship(doc);if(!stopped&&h.isConnected&&doc.querySelector('[data-daily-home]')===h)for(const node of h.querySelectorAll('[data-sponsor-slot]'))mountSponsor(node,data[node.dataset.sponsorSlot],node.dataset.sponsorSlot);}
      else if(!h)home=null;
      if(r&&r!==result){result=r;const id=r.dataset.sponsorRun,slot=r.dataset.sponsorSlot;if(!uuid.test(id))return;const data=await load('result:'+id,'surface=result&layout=presenting-v1&run_id='+encodeURIComponent(id));if(!stopped&&r.isConnected&&doc.querySelector('[data-sponsor-run]')===r)mountSponsor(r,data[slot],slot);}
      else if(!r)result=null;
      if(b&&b!==board){board=b;const data=await load('leaderboard','surface=leaderboard&layout=presenting-v1');if(!stopped&&b.isConnected&&doc.querySelector('[data-sponsor-slot="leaderboard"]')===b)mountSponsor(b,data.leaderboard,'leaderboard');}
      else if(!b)board=null;
    });
  }
  if(doc.defaultView?.crypto?.randomUUID)installInventory(doc);
}

function consumeDeliveryVisit(key,now=Date.now()){
  const entry=deliveryVisits.get(key);
  if(!entry)return null;
  deliveryVisits.delete(key);
  return now-entry.at<=5000?entry:null;
}

// Keep the visit stable through progress refreshes, pick-review round-trips
// and DOM replacements. Measure adjacent content as a proxy only. Never insert
// an empty ad box.
export function installInventory(doc,{sendRequest=(path)=>request(path,null,true),subscribe=onAppRender,Observer=doc.defaultView?.IntersectionObserver??globalThis.IntersectionObserver,dwellMs=1000,batchMs=30,takeDeliveryVisit=consumeDeliveryVisit}={}){
  let current='',visit='',seen=new Set(),tracked=new Map(),batch,disposed=false;
  const pending=new Set(),resultVisits=new Map();
  function cancelTracked(){
    for(const item of tracked.values())item.cancel();
    tracked.clear();
  }
  function send(visible){
    if(stopped||disposed||!current||!visit)return;
    const params=new URLSearchParams({surface:current.split(':')[0],layout:'presenting-v1',observe:visit});
    if(current.startsWith('result:'))params.set('run_id',current.slice(7));
    if(visible)params.set('visible',visible);
    void Promise.resolve(sendRequest('/v1/sponsorships?'+params)).catch(()=>{});
  }
  function refresh(){
    if(stopped||disposed)return;
    const home=doc.querySelector('[data-daily-home]'),result=doc.querySelector('[data-sponsor-run]'),board=doc.querySelector('[data-sponsor-slot="leaderboard"]');
    const key=home?'home':result&&uuid.test(result.dataset.sponsorRun)?'result:'+result.dataset.sponsorRun:board?'leaderboard':'';
    if(key!==current){
      clearTimeout(batch);pending.clear();cancelTracked();
      if(key==='home'||key==='leaderboard')resultVisits.clear();
      current=key;
      if(key.startsWith('result:')){
        const saved=resultVisits.get(key);
        visit=saved?.visit||'';
        seen=saved?.seen||new Set();
      }else{
        visit='';
        seen=new Set();
      }
    }
    if(!key||doc.hidden){
      clearTimeout(batch);pending.clear();cancelTracked();return;
    }
    if(!visit){
      const adopted=takeDeliveryVisit(key);
      if(adopted){
        visit=adopted.visit;
        if(key.startsWith('result:'))resultVisits.set(key,{visit,seen});
        void Promise.resolve(adopted.ok).then(recorded=>{
          if(!recorded&&!stopped&&!disposed&&current===key&&visit===adopted.visit)send();
        }).catch(()=>{});
      }else{
        visit=doc.defaultView.crypto.randomUUID();
        if(key.startsWith('result:'))resultVisits.set(key,{visit,seen});
        send();
      }
    }
    if(typeof Observer!=='function')return;
    const targets=new Map();
    if(home){
      targets.set('presenting_home',home.querySelector('.daily-home-datebar'));
      const adSlot=doc.querySelector('[data-ad-slot="home"]');
      const hasHomeBannerProvider=Boolean(globalThis.PACKONE_TCGPLAYER?.homeBannerEnabled||globalThis.PACKONE_ADSENSE?.enabled||directSponsorsEnabled());
      targets.set('home_banner',adSlot&&(!adSlot.hidden||hasHomeBannerProvider)?adSlot:home.lastElementChild);
      for(const slot of home.querySelectorAll('[data-sponsor-slot^="format_home:"]'))targets.set(slot.dataset.sponsorSlot,slot.parentElement);
    }else if(result)targets.set(result.dataset.sponsorSlot,result.nextElementSibling);
    else targets.set('leaderboard',board.previousElementSibling);
    for(const [slot,item] of tracked)if(targets.get(slot)!==item.node){item.cancel();tracked.delete(slot);}
    for(const [slot,node] of targets){
      if(!node||tracked.has(slot)||seen.has(slot))continue;
      let timer,active=true;
      const observer=new Observer(entries=>{
        clearTimeout(timer);
        if(!active||entries.at(-1)?.intersectionRatio<.5)return;
        timer=setTimeout(()=>{
          if(!active||stopped||disposed||doc.hidden||!node.isConnected||!node.getClientRects().length)return;
          seen.add(slot);pending.add(slot);observer.disconnect();
          clearTimeout(batch);batch=setTimeout(()=>{const list=[...pending].join(',');pending.clear();if(list)send(list);},batchMs);
        },dwellMs);
      },{threshold:[0,.5]});
      observer.observe(node);
      tracked.set(slot,{node,cancel(){active=false;clearTimeout(timer);observer.disconnect();}});
    }
  }
  doc.addEventListener('visibilitychange',refresh);
  const unsub=subscribe(refresh);
  const dispose=()=>{
    if(disposed)return;
    disposed=true;
    clearTimeout(batch);pending.clear();resultVisits.clear();cancelTracked();
    doc.removeEventListener('visibilitychange',refresh);
    unsub?.();
    cleanups.delete(dispose);
  };
  cleanups.add(dispose);
  return dispose;
}
