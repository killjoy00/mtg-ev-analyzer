import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPlatformTransport} from '../edge/platform-attribution.mjs';
import {requestAttribution,storedAttribution} from '../worker/platform-attribution.mjs';

test('transport follows actual browser credential, not client assertion',()=>{
  assert.equal(classifyPlatformTransport({playerToken:'cookie',mobileSession:'token',declaredPlatform:'ios'}),'web');
  assert.equal(classifyPlatformTransport({playerToken:'cookie'}),'web');
  assert.equal(classifyPlatformTransport({origin:'https://packone.pro',mobileSession:'token',declaredPlatform:'android'}),'unknown');
  assert.equal(classifyPlatformTransport({declaredPlatform:'ios'}),'unknown');
});
test('native transport separates known OS from older and invalid metadata',()=>{
  for(const os of ['ios','android'])assert.equal(classifyPlatformTransport({mobileSession:'token',declaredPlatform:os}),os);
  for(const os of [null,'web','IOS','desktop','other'])assert.equal(classifyPlatformTransport({mobileSession:'token',declaredPlatform:os}),'native_unknown');
  assert.equal(classifyPlatformTransport({}),'unknown');
});
test('internal attribution requires authenticated ingress and a bounded value',()=>{
  const secret='a'.repeat(64),env={PACK1_REQUIRE_INGRESS:'1',PACK1_INGRESS_SECRET:secret};
  const req=(value,proof=secret)=>new Request('https://example.test/v1/runs',{headers:{'x-pack1-attribution-platform':value,'x-pack1-ingress-secret':proof}});
  for(const os of ['ios','android'])assert.deepEqual(requestAttribution(req(os),env),{platform:os,nativeTransport:true});
  assert.deepEqual(requestAttribution(req('native_unknown'),env),{platform:'unknown',nativeTransport:true});
  assert.deepEqual(requestAttribution(req('web'),env),{platform:'web',nativeTransport:false});
  for(const input of ['bad','desktop','IOS'])assert.deepEqual(requestAttribution(req(input),env),{platform:'unknown',nativeTransport:false});
  assert.deepEqual(requestAttribution(req('ios','b'.repeat(64)),env),{platform:'unknown',nativeTransport:false});
  assert.deepEqual(requestAttribution(req('ios'),{}),{platform:'unknown',nativeTransport:false});
  assert.deepEqual(storedAttribution('ios',false),{platform:'unknown',nativeTransport:false});
});

test('platform lifecycle has no membership or placement work in the request path',()=>{
 const worker=fs.readFileSync(new URL('../worker/draft-run-function.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(worker,/pack1_sponsor_membership_state|start_sponsor_eligibility|completion_sponsor_eligibility|sponsor_placement_checked/);
 const migration=fs.readFileSync(new URL('../migrations/0087_platform_attribution.sql',import.meta.url),'utf8');
 assert.doesNotMatch(migration,/CREATE OR REPLACE FUNCTION pack1_sponsor_membership_state|ADD COLUMN IF NOT EXISTS (?:start|completion)_sponsor_eligibility/);
});

test('direct callers cannot self-attribute with absent, malformed or incorrect production proof',()=>{
  const proof='a'.repeat(64),env={PACK1_ATTRIBUTION_SECRET:proof};
  const request=(value,authorization)=>new Request('https://origin.example.test/v1/runs',{headers:{
    'x-pack1-attribution-platform':value,
    ...(authorization===undefined?{}:{'x-pack1-attribution-proof':authorization}),
  }});
  for(const wrong of [undefined,'not-hex','b'.repeat(64)]){
    assert.deepEqual(requestAttribution(request('ios',wrong),env),{platform:'unknown',nativeTransport:false});
  }
  assert.deepEqual(requestAttribution(request('web',proof),env),{platform:'web',nativeTransport:false});
  assert.deepEqual(requestAttribution(request('desktop',proof),env),{platform:'unknown',nativeTransport:false});
  assert.deepEqual(requestAttribution(request('web',proof),{...env,PACK1_REQUIRE_INGRESS:'1',PACK1_INGRESS_SECRET:'c'.repeat(64)}),
    {platform:'unknown',nativeTransport:false},'production proof cannot replace required private ingress');
});

test('protected production release binds the same attribution proof without enabling full ingress',()=>{
  const release=fs.readFileSync(new URL('../.github/workflows/secure-auth-release.yml',import.meta.url),'utf8');
  const control=fs.readFileSync(new URL('../scripts/edge-production-control.mjs',import.meta.url),'utf8');
  assert.match(release,/createHmac\('sha256',root\)\.update\('pack-one:platform-attribution:v1'\)/);
  assert.equal(release.split('PACK1_ATTRIBUTION_SECRET=$PACK1_ATTRIBUTION_SECRET').length-1,2);
  assert.doesNotMatch(release,/PACK1_REQUIRE_INGRESS/);
  assert.match(control,/PACK1_ATTRIBUTION_SECRET:attributionProof/);
});
