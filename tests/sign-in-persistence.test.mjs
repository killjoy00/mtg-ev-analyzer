// Web sign-in persistence: a 403 is not a sign-out, a signed-out browser says so
// on the Daily, and Sign in returns to the page it was opened from.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

function browser() {
  const values=new Map();
  globalThis.localStorage={getItem:key=>values.has(key)?values.get(key):null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};
  globalThis.document={cookie:''};
  globalThis.window={PACK1_API:{firstParty:true,growthUrl:'https://fixture.invalid/growth',draftRunUrl:'https://fixture.invalid/draft'}};
  return values;
}
function routes(sessionStatus) {
  return async(url)=>{
    const path=new URL(url).pathname;
    if(path==='/growth/v1/player/session')return Response.json({ok:true,playerId:'fixture'});
    if(path==='/growth/v1/account/session')return sessionStatus===200
      ? Response.json({user:{id:'u',email:'qa@example.invalid',name:'QA'},session:{expiresAt:'2099-01-01T00:00:00Z'}})
      : Response.json({error:'Synthetic'},{status:sessionStatus});
    if(path==='/growth/v1/account/signout')return Response.json({ok:true});
    return Response.json({ok:true});
  };
}

test('only a 401 reads as signed out; a 403 keeps the sign-in and reads as unavailable',async()=>{
  const original=globalThis.fetch;
  try {
    for(const [status,expected] of [[200,'user'],[401,'null'],[403,'reject'],[503,'reject']]) {
      browser();globalThis.fetch=routes(status);
      const api=await import(`../growth-api.mjs?persistence-${status}`);
      if(expected==='reject')await assert.rejects(api.getAuthSession(),error=>error.status===status);
      else if(expected==='null')assert.equal(await api.getAuthSession(),null);
      else assert.equal((await api.getAuthSession()).user.id,'u');
    }
  } finally {globalThis.fetch=original;}
});

test('the signed-in-before flag is a plain boolean, cleared by sign-out',async()=>{
  const original=globalThis.fetch;
  try {
    const values=browser();globalThis.fetch=routes(200);
    const api=await import('../growth-api.mjs?persistence-flag');
    assert.equal(api.wasSignedIn(),false);
    api.rememberSignedIn();
    assert.equal(api.wasSignedIn(),true);
    assert.equal(values.get('pack1-signed-in-before-v1'),'1','no identity is stored');
    await api.signOutAccount();
    assert.equal(api.wasSignedIn(),false);
    api.rememberSignedIn();api.forgetSignedIn();
    assert.equal(api.wasSignedIn(),false);
  } finally {globalThis.fetch=original;}
});

// Pure helpers live in browser modules with DOM imports, so evaluate their
// exact source rather than a copy.
function extract(file,name) {
  const source=readFileSync(new URL('../'+file,import.meta.url),'utf8');
  const start=source.indexOf(`export function ${name}(`);
  assert.ok(start>=0,`${name} exists in ${file}`);
  const end=source.indexOf('\n}\n',start);
  return new Function(`${source.slice(start+'export '.length,end+2)}; return ${name};`)();
}

test('sign-in return accepts only same-origin player pages',()=>{
  const safeReturnPath=extract('growth.mjs','safeReturnPath');
  const origin='https://packone.pro';
  for(const ok of ['/practice/','/?game=draft-run&board=daily','/elite/?from=nav','/how-it-works/#scoring'])
    assert.equal(safeReturnPath(ok,origin),ok);
  for(const bad of [null,'','practice/','//evil.example/','/\\evil.example','https://evil.example/','javascript:alert(1)',
    '/?account=1','/?auth=google','/?return=/practice/','/admin/','/admin/?tab=players'])
    assert.equal(safeReturnPath(bad,origin),null,String(bad));
});

test('Sign in carries the current page, except from home and Account',()=>{
  const signInHref=extract('site-nav.mjs','signInHref');
  assert.equal(signInHref({pathname:'/',search:''}),'/?account=1');
  assert.equal(signInHref({pathname:'/',search:'?account=1'}),'/?account=1');
  assert.equal(signInHref({pathname:'/practice/',search:''}),'/?account=1&return=%2Fpractice%2F');
  assert.equal(signInHref({pathname:'/',search:'?game=draft-run&board=daily'}),'/?account=1&return=%2F%3Fgame%3Ddraft-run%26board%3Ddaily');
});

test('sign-in return is stored only while signed out and used only after sign-in',()=>{
  const source=readFileSync(new URL('../growth.mjs',import.meta.url),'utf8');
  assert.match(source,/if\(currentAccount\?\.user\)accountApi\.rememberSignedIn\?\.\(\);\s*else rememberPlayerReturn\(\);/);
  const home=source.slice(source.indexOf('async function renderSignedInHome('),source.indexOf("const profiles=await import('./profile-product.mjs?v=36');",source.indexOf('async function renderSignedInHome(')));
  assert.match(home,/pendingSharedRunId[\s\S]*const back=takePlayerReturn\(\);\s*if\(back\)\{location\.assign\(back\);return;\}/,
    'invitations keep priority; otherwise sign-in returns to the original page');
  assert.match(source,/PLAYER_RETURN_TTL_MS=15\*60\*1000/);
  assert.match(source,/renderDeletionState\(deletionState\) \{[\s\S]{0,160}accountApi\.forgetSignedIn\?\.\(\);/);
});

test('a browser that was signed in says so on today’s Daily',()=>{
  const source=readFileSync(new URL('../draft-run-product.mjs',import.meta.url),'utf8');
  const start=source.indexOf('function rankingStateMarkup(');
  const body=source.slice(start,source.indexOf('\n}\n',start));
  const signedIn=body.indexOf('if(hasAccountSession())'),signedOut=body.indexOf('if(accountApi.wasSignedIn?.())');
  assert.ok(signedIn>0&&signedOut>signedIn,'a live sign-in always wins over the signed-out notice');
  assert.match(body,/<strong>You’re signed out\.<\/strong> Sign in to add this score to the leaderboard\./);
  assert.match(body,/<strong>You’re signed out\.<\/strong> Sign in when you finish to add this score to the leaderboard\./);
  assert.match(body,/Playing as guest\. Sign in to add this score to the leaderboard\./,'never-signed-in guests keep the existing copy');
});
