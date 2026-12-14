import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {buildManifest,writeManifest,normalizeManifest,responseMismatch,productionUrl,expectedContentType,MANIFEST_PATH} from '../scripts/pages-site-manifest.mjs';
import {verifyDeployment} from '../scripts/verify-pages-deployment.mjs';
import {requestAllowed,resourceProblem,primaryCategory} from '../scripts/site-browser-check.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');

async function fixtureSite(files) {
  const dir=await mkdtemp(join(tmpdir(),'pack1-site-'));
  for(const [path,body] of Object.entries(files)) {
    await mkdir(join(dir,path,'..'),{recursive:true});
    await writeFile(join(dir,path),body);
  }
  return dir;
}

const SITE={
  'index.html':'<html><title>Pack One</title></html>',
  'startup.mjs':"await import('./bootstrap.mjs');",
  'bootstrap.mjs':'export const ready=true;',
  'patreon-policy.mjs':'export const PATREON_POLICY={};',
  '.well-known/assetlinks.json':'[]',
  'practice/index.html':'<html>Practice</html>',
};

test('manifest is deterministic, sorted and excludes itself and .git/.github',async()=>{
  const dir=await fixtureSite({...SITE,'.git/HEAD':'ref','.github/x.yml':'y'});
  try {
    const first=await writeManifest(dir);
    const second=await buildManifest(dir); // site-manifest.json now exists and must be ignored
    assert.equal(first.content_sha256,second.content_sha256);
    assert.deepEqual(first.files.map(file=>file.path),[
      '.well-known/assetlinks.json','bootstrap.mjs','index.html','patreon-policy.mjs','practice/index.html','startup.mjs',
    ]);
    assert.equal(first.files.find(file=>file.path==='bootstrap.mjs').sha256,sha(SITE['bootstrap.mjs']));
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('identical content gives an identical hash; any byte, rename or deletion changes it',async()=>{
  const base=await fixtureSite(SITE),same=await fixtureSite(SITE);
  const edited=await fixtureSite({...SITE,'bootstrap.mjs':'export const ready=false;'});
  const {['startup.mjs']:startup,...withoutStartup}=SITE;
  const renamed=await fixtureSite({...withoutStartup,'startup-v2.mjs':startup});
  const deleted=await fixtureSite(withoutStartup);
  try {
    const hash=async dir=>(await buildManifest(dir)).content_sha256;
    const original=await hash(base);
    assert.equal(await hash(same),original);
    for(const dir of [edited,renamed,deleted])assert.notEqual(await hash(dir),original);
  } finally {for(const dir of [base,same,edited,renamed,deleted])await rm(dir,{recursive:true,force:true});}
});

test('a tampered or malformed manifest is rejected',async()=>{
  const dir=await fixtureSite(SITE);
  try {
    const manifest=await buildManifest(dir);
    assert.throws(()=>normalizeManifest({...manifest,files:manifest.files.map(file=>file.path==='bootstrap.mjs'?{...file,size:0}:file)}),/content hash/);
    assert.throws(()=>normalizeManifest({...manifest,files:[...manifest.files].reverse()}),/sorted|hash/);
    assert.throws(()=>normalizeManifest({...manifest,files:[{path:'../x',size:1,sha256:'0'.repeat(64)}]}),/path/);
    assert.throws(()=>normalizeManifest('not json'));
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('response comparison catches the December 13 failure modes',()=>{
  const body=Buffer.from('export const PATREON_POLICY={};');
  const file={path:'patreon-policy.mjs',size:body.length,sha256:sha(body)};
  const ok={status:200,contentType:'text/javascript; charset=utf-8',body};
  assert.equal(responseMismatch(file,ok),null);
  assert.equal(responseMismatch(file,{...ok,body:Buffer.alloc(0)}),'empty_body');
  assert.equal(responseMismatch(file,{...ok,body:body.subarray(0,10)}),'size_mismatch');
  assert.equal(responseMismatch(file,{...ok,body:Buffer.from('export const PATREON_POLICX={};')}),'content_mismatch');
  assert.equal(responseMismatch(file,{...ok,contentType:'text/html'}),'content_type_mismatch');
  assert.equal(responseMismatch(file,{...ok,status:503}),'http_503');
  assert.match(expectedContentType('a/b.mjs').source,/javascript/);
  assert.equal(expectedContentType('.well-known/apple-app-site-association'),null);
  assert.equal(productionUrl('https://packone.pro','practice/index.html','run-1'),'https://packone.pro/practice/index.html?pages-verify=run-1');
});

function fakeProduction(dir,manifest,{corrupt=new Set(),healAfterRound=Infinity}={}) {
  let round=0;
  const bodies=new Map(Object.entries(SITE).map(([path,body])=>[path,Buffer.from(body)]));
  bodies.set(MANIFEST_PATH,Buffer.from(JSON.stringify(manifest)+'\n'));
  const fetcher=async url=>{
    const parsed=new URL(url),path=parsed.pathname.slice(1),token=parsed.searchParams.get('pages-verify')||'';
    round=Number(token.split('-').pop())||round;
    const broken=corrupt.has(path)&&round<=healAfterRound;
    const body=broken?Buffer.alloc(0):bodies.get(path);
    if(!body)return new Response('Not found',{status:404,headers:{'content-type':'text/html'}});
    const type=path.endsWith('.html')?'text/html; charset=utf-8':path.endsWith('.json')?'application/json; charset=utf-8':'text/javascript; charset=utf-8';
    return new Response(body,{status:200,headers:{'content-type':type}});
  };
  return fetcher;
}

test('deployment verification passes only when production matches every file',async()=>{
  const dir=await fixtureSite(SITE);
  try {
    const manifest=await buildManifest(dir);
    let clock=0;
    const options={origin:'https://packone.pro',manifest,token:'t',deadlineMs:60000,retryMs:20000,now:()=>clock,wait:async ms=>{clock+=ms;},log:()=>{}};
    const healthy=await verifyDeployment({...options,fetcher:fakeProduction(dir,manifest)});
    assert.equal(healthy.passed,true);
    assert.equal(healthy.files,6);

    clock=0;
    const broken=await verifyDeployment({...options,fetcher:fakeProduction(dir,manifest,{corrupt:new Set(['bootstrap.mjs','patreon-policy.mjs'])})});
    assert.equal(broken.passed,false);
    assert.deepEqual(broken.failures,[{path:'bootstrap.mjs',reason:'empty_body'},{path:'patreon-policy.mjs',reason:'empty_body'}]);
    assert.ok(broken.rounds>1,'failing files are retried before giving up');

    clock=0;
    const propagated=await verifyDeployment({...options,fetcher:fakeProduction(dir,manifest,{corrupt:new Set(['bootstrap.mjs']),healAfterRound:1})});
    assert.equal(propagated.passed,true,'a file that becomes correct on retry passes');
    assert.equal(propagated.rounds,2);
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('deployment verification fails when production still serves the previous release',async()=>{
  const dir=await fixtureSite(SITE),older=await fixtureSite({...SITE,'bootstrap.mjs':'export const ready=0;'});
  try {
    const manifest=await buildManifest(dir),previous=await buildManifest(older);
    const fetcher=fakeProduction(dir,previous);
    let clock=0;
    const result=await verifyDeployment({origin:'https://packone.pro',manifest,token:'t',fetcher,deadlineMs:0,retryMs:1,now:()=>clock,wait:async()=>{},log:()=>{}});
    assert.equal(result.passed,false);
    assert.ok(result.failures.some(failure=>failure.path===MANIFEST_PATH&&failure.reason==='manifest_mismatch'));
  } finally {for(const d of [dir,older])await rm(d,{recursive:true,force:true});}
});

test('browser check only lets reads reach the site and public API',()=>{
  const sites={origin:'https://packone.pro',apiOrigin:'https://api.packone.pro'};
  assert.equal(requestAllowed({method:'GET',url:'https://packone.pro/bootstrap.mjs'},sites),true);
  assert.equal(requestAllowed({method:'GET',url:'https://api.packone.pro/draft/v1/leaderboard'},sites),true);
  // No player sessions, analytics events, picks, ads or third parties.
  assert.equal(requestAllowed({method:'POST',url:'https://api.packone.pro/growth/v1/player/session'},sites),false);
  assert.equal(requestAllowed({method:'POST',url:'https://api.packone.pro/growth/v1/events'},sites),false);
  assert.equal(requestAllowed({method:'GET',url:'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'},sites),false);
  assert.equal(requestAllowed({method:'GET',url:'https://packone.pro.evil.example/'},sites),false);
  assert.equal(requestAllowed({method:'GET',url:'https://api.packone.pro/draft/v1/leaderboard'},{origin:'http://127.0.0.1:4174',apiOrigin:null}),false);
});

test('browser check classifies empty and mistyped resources',()=>{
  assert.equal(resourceProblem({resourceType:'script',status:200,contentType:'text/javascript',bytes:0}),'empty_body');
  assert.equal(resourceProblem({resourceType:'script',status:200,contentType:'text/html',bytes:10}),'content_type_mismatch');
  assert.equal(resourceProblem({resourceType:'script',status:200,contentType:'application/json',bytes:10,path:'/results-copy.json'}),null);
  assert.equal(resourceProblem({resourceType:'stylesheet',status:404,contentType:'text/html',bytes:9}),'http_404');
  assert.equal(resourceProblem({resourceType:'image',status:200,contentType:'image/png',bytes:0}),null);
  assert.equal(resourceProblem({resourceType:'script',status:200,contentType:'text/javascript; charset=utf-8',bytes:20}),null);
  assert.equal(primaryCategory([{category:'js_init'},{category:'static_resource'}]),'static_resource');
  assert.equal(primaryCategory([]),null);
});
