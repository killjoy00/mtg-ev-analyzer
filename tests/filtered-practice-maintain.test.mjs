import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {failureClass,reusable,maintainFilteredPractice} from '../scripts/filtered-practice-maintain.mjs';

const stored={picks:10,covered:10,metadataVersions:1,metadata:'a'.repeat(64),strengthVersions:1,strength:'b'.repeat(64),catalogVersions:1,catalog:'c'.repeat(64)};
const current={strength:'b'.repeat(64),catalog:'c'.repeat(64)};

test('stored facts are reused only when they cover the set from current inputs',()=>{
  assert.equal(reusable(stored,current),true);
  assert.equal(reusable({...stored,covered:9},current),false,'new picks need facts');
  assert.equal(reusable({...stored,metadataVersions:2},current),false,'mixed metadata pins');
  assert.equal(reusable(stored,{...current,strength:'d'.repeat(64)}),false,'changed strength table');
  assert.equal(reusable(stored,{...current,catalog:'d'.repeat(64)}),false,'changed deck catalog');
  assert.equal(reusable({...stored,catalogVersions:0,catalog:null},{...current,catalog:null}),true,'set without a deck catalog');
  assert.equal(reusable({...stored,strengthVersions:0,strength:null},{...current,strength:null}),true,'set without a strength table');
  assert.equal(reusable({...stored,picks:0,covered:0},current),false);
});

test('failures are reported as finite classes, never raw messages',()=>{
  assert.equal(failureClass(Object.assign(Error('x'),{code:'40001'})),'revision_changed');
  assert.equal(failureClass(Error('Scryfall rate limit reached; stop and retry later or use a bulk input.')),'scryfall_rate_limited');
  assert.equal(failureClass(Error('Scryfall metadata request failed (500).')),'scryfall_failed');
  assert.equal(failureClass(Error('Incomplete or stale filtered Practice attributes')),'facts_incomplete');
  assert.equal(failureClass(Object.assign(Error('canceling statement due to statement timeout'),{code:'57014'})),'timeout');
  assert.equal(failureClass(Error('duplicate key value violates unique constraint "x" (puzzle_id)=(abc)')),'failed');
});

test('a database without the Custom Practice schema is left alone',async()=>{
  const sql=[];
  const result=await maintainFilteredPractice(async text=>{sql.push(text);return {rows:[{ok:false}]};});
  assert.deepEqual(result,{status:'not_installed'});
  assert.equal(sql.length,1);
});

test('the maintenance job runs reviewed main code with one run at a time per database',()=>{
  const workflow=fs.readFileSync('.github/workflows/filtered-practice-maintenance.yml','utf8');
  assert.match(workflow,/test "\$GITHUB_REF" = refs\/heads\/main/);
  assert.match(workflow,/concurrency:\n\s+group: filtered-practice-maintenance-\$\{\{ matrix\.target \}\}\n\s+cancel-in-progress: false/);
  assert.match(workflow,/TARGET: \$\{\{ matrix\.target \}\}/);
  assert.match(workflow,/::add-mask::/);
  assert.match(workflow,/node scripts\/filtered-practice-maintain\.mjs/);
  assert.doesNotMatch(workflow,/pull_request/);
  assert.doesNotMatch(workflow,/^\s+schedule\s*:/m);
  assert.match(workflow,/^  workflow_dispatch:\s*$/m);
});

test('corpus workflows that write a database start maintenance by their exact names',()=>{
  const workflow=fs.readFileSync('.github/workflows/filtered-practice-maintenance.yml','utf8');
  const listed=workflow.match(/workflow_run:\n\s+workflows:\n((?:\s+- .+\n)+)/)[1].trim().split('\n').map(line=>line.replace(/^\s*- /,'').trim());
  const names=new Set(fs.readdirSync('.github/workflows').filter(f=>f.endsWith('.yml')).map(f=>fs.readFileSync('.github/workflows/'+f,'utf8').match(/^name: (.+)$/m)?.[1].trim()));
  assert.deepEqual(listed,['Release exact v5 corpus','Release exact v6 corpus','Release exact v7 corpus','Corpus Operations','Retire superseded corpus versions']);
  for(const name of listed)assert.ok(names.has(name),name);
  assert.match(workflow,/'\["development","production"\]'/);
});
