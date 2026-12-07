import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProductionRequest,googlePlayReleaseMode} from '../scripts/edge-production-control.mjs';

test('production secure-auth request is fixed and non-parameterized',()=>{
  assert.equal(parseProductionRequest({operation:'deploy-secure-auth',reason:'reviewed release'}),'deploy-secure-auth');
  for(const value of [
    null,
    {operation:'deploy-preview',reason:'x'},
    {operation:'deploy-secure-auth',reason:''},
    {operation:'deploy-secure-auth',reason:'x',host:'evil.test'},
  ])assert.throws(()=>parseProductionRequest(value));
});

test('Google Play runtime mode is explicit, enumerated and defaults off',()=>{
  const base={operation:'deploy-secure-auth',reason:'reviewed release'};
  assert.equal(googlePlayReleaseMode(base),'off');
  for(const mode of ['off','verify','checkout'])assert.equal(googlePlayReleaseMode({...base,google_play:mode}),mode);
  for(const mode of ['on',true,1,'',null,'CHECKOUT'])assert.throws(()=>parseProductionRequest({...base,google_play:mode}));
});

test('player Daily request is explicit and enumerated',()=>{
  const base={operation:'deploy-secure-auth',reason:'reviewed release'};
  for(const mode of ['off','on'])assert.equal(parseProductionRequest({...base,player_daily_selection:mode}),base.operation);
  for(const mode of [null,true,1,'','ON','verify','on\nignored'])assert.throws(()=>parseProductionRequest({...base,player_daily_selection:mode}));
});
