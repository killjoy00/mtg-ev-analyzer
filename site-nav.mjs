import { ACCOUNT_SIGNAL_KEY, hasAccountSession } from '/growth-api.mjs';
// Namespace access: a fresh page must still load if a cached growth-api.mjs
// predates these helpers during a deploy.
import * as accountApi from '/growth-api.mjs';

if(!globalThis.PACK1_API){
  try { await import('/leaderboard-config.js'); } catch {}
}

function link(href,label,key,current=false){
  const a=document.createElement('a');
  a.className='top-nav-button';
  a.href=href;
  a.textContent=label;
  a.dataset.nav=key;
  // The static markup ships this id; keep it so Sign in / My Pack One keeps
  // the same placement as in the app shell after hydration.
  if(key==='account')a.id='account-nav';
  if(current)a.setAttribute('aria-current','page');
  return a;
}

function currentFor(key){
  const path=location.pathname;
  if(key==='how')return path==='/how-it-works/'||path==='/how-it-works';
  if(key==='practice')return path==='/practice/'||path==='/practice';
  if(key==='elite')return path==='/elite/'||path==='/elite';
  return false;
}

// Sign in returns to the page it was opened from (see growth.mjs).
export function signInHref(loc=location){
  const here=loc.pathname+loc.search;
  const home=here==='/'||here==='/index.html'||new URLSearchParams(loc.search).has('account');
  return home?'/?account=1':'/?account=1&return='+encodeURIComponent(here);
}

export function syncSiteNavigation({doc=document}={}){
  const nav=doc.querySelector('[data-site-nav]');
  if(!nav)return;
  const signed=hasAccountSession();
  if(signed)accountApi.rememberSignedIn?.();
  nav.classList.toggle('is-signed-nav',signed);
  const items=signed
    ? [
        link('/?game=draft-run&daily=1','Daily Run','daily'),
        link('/practice/','Practice','practice',currentFor('practice')),
        link('/?game=draft-run&board=daily','Leaders','leaders'),
        link('/elite/?from=nav','Elite','elite',currentFor('elite')),
        link('/?account=1','My Pack One','account'),
      ]
    : [
        link('/?game=draft-run&daily=1','Daily Run','daily'),
        link('/practice/','Practice','practice',currentFor('practice')),
        link('/how-it-works/','How To Play','how',currentFor('how')),
        link('/elite/?from=nav','Elite','elite',currentFor('elite')),
        link(signInHref(),'Sign in','account'),
      ];
  nav.replaceChildren(...items);
}

syncSiteNavigation();
globalThis.addEventListener?.('packone-account-changed',()=>syncSiteNavigation());
globalThis.addEventListener?.('storage',event=>{
  if(event.key==='pack1-auth-session-v1'||event.key===ACCOUNT_SIGNAL_KEY||event.key===null)syncSiteNavigation();
});
