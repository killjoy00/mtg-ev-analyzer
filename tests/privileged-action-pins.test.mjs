import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {PRIVILEGED_ACTION_PINS,auditActionPins} from './support/privileged-action-pins.mjs';

function* actionDefinitions(dir) {
  for(const entry of readdirSync(dir,{withFileTypes:true})) {
    const pathname=join(dir,entry.name);
    if(entry.isDirectory()) yield* actionDefinitions(pathname);
    else if(/\.ya?ml$/.test(entry.name))yield pathname;
  }
}

test('external Action updates in workflows and composite actions require a commit SHA',()=>{
  const violations=[];
  const sources=[...actionDefinitions('.github/workflows'),...actionDefinitions('.github/actions')];
  const seen=new Set();
  for(const file of sources) {
    const source=readFileSync(file,'utf8');
    violations.push(...auditActionPins(source,file.replaceAll('\\','/')));
    for(const match of source.matchAll(/^\s*(?:-\s*)?uses:\s*['"]?([^\s'"#]+)['"]?/gm))
      seen.add(match[1].split('@')[0]);
  }
  assert.deepEqual(violations,[],'Unpinned or unexpected external Actions');
  for(const action of Object.keys(PRIVILEGED_ACTION_PINS))
    assert.ok(seen.has(action),action+' should remain covered by a workflow');
});

test('new mutable third-party Actions, reviewed SHA drift and edited one-offs fail closed',()=>{
  assert.deepEqual(auditActionPins('steps:\n  - uses: outside/action@v1\n','new.yml').length,1);
  assert.deepEqual(auditActionPins('steps:\n  - uses: outside/action@'+'a'.repeat(40)+'\n','new.yml'),[]);
  assert.deepEqual(auditActionPins('steps:\n  - uses: ./.github/actions/mobile-validate\n','new.yml'),[]);
  assert.deepEqual(auditActionPins('steps:\n  - uses: actions/checkout@v4\n','new.yml').length,1);
  assert.ok(auditActionPins('steps:\n  - uses: google-github-actions/auth@'+'a'.repeat(40)+'\n','new.yml').length);
  assert.ok(auditActionPins('steps:\n  - uses: other/action@v2\n','.github/workflows/android-upload-existing-aab.yml').length);
});

test('QA authentication opt-in protects only the unchanged historical file',()=>{
  const path='.github/workflows/auth-localhost-hardening.yml';
  assert.ok(auditActionPins('steps:\n  - uses: actions/setup-node@v4\n',path).length);
});

test('historical measurements respond to research inputs and explicit dispatch, with the release gate intact',()=>{
  for(const [name,input] of [
    ['traditional-inventory-phase1','scripts/traditional_inventory_phase1.py'],
    ['traditional-phase2','scripts/traditional_phase2.py'],
    ['traditional-v4-revalidation','scripts/traditional_v4_revalidation.py'],
  ]){
    const path='.github/workflows/'+name+'.yml';
    const triggers=readFileSync(path,'utf8').split('permissions:')[0];
    assert.match(triggers,/pull_request:/);
    assert.match(triggers,/workflow_dispatch:/);
    assert.ok(triggers.includes(input));
    assert.ok(triggers.includes(path));
    const workflow=readFileSync(path,'utf8');
    const sources=workflow.split('sources: |\n')[1].split(/\n  [a-z]/)[0].trim().split('\n').map(line=>line.trim());
    const inputs=[...triggers.matchAll(/- '((?:scripts|tests|research)\/[^']+)'/g)].map(m=>m[1]);
    assert.deepEqual(sources,inputs);
    assert.match(workflow,/needs: contract\s+if: needs.contract.outputs.measure == 'true'/);
  }
  const gate='.github/workflows/traditional-release-gate.yml';
  assert.ok(readFileSync(gate,'utf8').split('permissions:')[0].includes(gate));
});
