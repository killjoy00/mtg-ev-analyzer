import test from 'node:test';
import assert from 'node:assert/strict';
import {packageDefaults,campaignFields} from '../admin/sponsorships.mjs';
import {adminArea,overviewMarkup} from '../admin/overview.mjs';
import {adminPath} from '../edge/gateway.mjs';
test('package defaults preserve approved scope and pricing',()=>{
  assert.deepEqual(packageDefaults('powered-cube'),{inventory:['format_home:powered-cube','daily_result:powered-cube'],price_cents:4900});
  assert.equal(packageDefaults('all').inventory.length,7);
  assert.equal(packageDefaults('all').price_cents,9900);
  assert.equal(packageDefaults('launch').price_cents,9900);
  assert.throws(()=>packageDefaults('unknown'));
  assert.equal(campaignFields({id:'private',sponsor:'Fixture'}).id,undefined);
});
test('management is owner-only and off by default in navigation',()=>{
  assert.equal(adminArea('?area=sponsorships'),'sponsorships');
  assert.doesNotMatch(overviewMarkup({role:'admin',sponsorships:true}),/area=sponsorships/);
  assert.doesNotMatch(overviewMarkup({role:'owner'}),/area=sponsorships/);
  assert.match(overviewMarkup({role:'owner',sponsorships:true}),/area=sponsorships/);
});
test('gateway allows only explicit management methods and paths',()=>{
  const base='/v1/admin/sponsorships',id='00000000-0000-4000-8000-000000000001';
  for(const p of [base,base+'/'+id])for(const m of ['GET','POST'])assert.equal(adminPath(p,m),true);
  assert.equal(adminPath(base,'DELETE'),false);
  assert.equal(adminPath(base+'/other','GET'),false);
});
