import test from 'node:test';
import assert from 'node:assert/strict';
import modelVersions from '../model-versions.json' with {type:'json'};
import {V7_CORPUS_VERSION} from '../draft-run.mjs';
import {probabilityMetrics,trajectoryHealth,matchesFrozenSourceAudit} from '../scripts/corpus-health-evidence.mjs';
const puzzle=(pick,prior,historical)=>({source_draft_hash:'source',source_fingerprint:'fingerprint',pick_number:pick,prior_picks:prior.map(id=>({id})),historical_pick_id:historical,candidates:[{id:'a',model_probability:.7},{id:'b',model_probability:.3}]});
test('health evaluates frozen calibrated probabilities separately from raw evidence',()=>{
 // v6 displays at 1.75; v7 (J) at 1.0, so its calibrated and raw losses agree (owner decision 2026-12-04).
 for(const [version,exponent] of [[modelVersions.v6.corpus_version,1.75],[V7_CORPUS_VERSION,1]]) {
  const metrics=probabilityMetrics(null,version);metrics.add(puzzle(1,[],'a'));
  const r=metrics.report();assert.equal(r.supportExponent,exponent);assert.equal(r.top1,1);assert.equal(r.meanRank,1);assert.equal(r.bins.reduce((n,b)=>n+b.n,0),1);
  if(exponent>1)assert.ok(r.logLoss<r.rawLogLoss);else assert.ok(Math.abs(r.logLoss-r.rawLogLoss)<1e-12);
 }
});
test('trajectory health checks ordered pool inheritance regardless of payload arrival order',()=>{
 const health=trajectoryHealth();health.add(puzzle(3,['a','b'],'c'));health.add(puzzle(1,[],'a'));health.add(puzzle(2,['a'],'b'));assert.equal(health.errors(),0);
 const broken=trajectoryHealth();broken.add(puzzle(1,[],'a'));broken.add(puzzle(2,['b'],'a'));assert.ok(broken.errors()>0);
 const inherited=trajectoryHealth();inherited.add(puzzle(2,['x'],'a'));inherited.add(puzzle(3,['x','a'],'b'));assert.equal(inherited.errors(),0);
});
test('source audit cannot certify a changed source or input signature',()=>{
 const m={input_signature:'input',source_archive:{sha256:'hash'},included_trophies:10,source_drafts:100};
 const a={production_changed:false,loss_field_available:true,input_signature:'input',source_archive:{sha256:'hash'},included_sources:10,archive_drafts:100};
 assert.ok(matchesFrozenSourceAudit(m,a));assert.ok(!matchesFrozenSourceAudit(m,{...a,input_signature:'changed'}));assert.ok(!matchesFrozenSourceAudit({...m,source_archive:{sha256:'other'}},a));
});

test('historical fingerprint recipe differences are visible separately from broken pick inheritance',()=>{
 const h=trajectoryHealth();h.add(puzzle(1,[],'a'));h.add({...puzzle(2,['a'],'b'),source_fingerprint:'legacy-recipe'});assert.equal(h.errors(),0);assert.equal(h.fingerprintVariations(),1);
});
