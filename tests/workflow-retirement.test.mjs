import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';

test('retired controls stay outside executable discovery and have run and source evidence',()=>{
  const inventory=readFileSync('docs/WORKFLOWS.md','utf8');
  const retired=inventory.split('\n').filter(row=>row.includes('| Completed one-off |'));
  assert.ok(retired.length>0);
  const active=readdirSync('.github/workflows').map(file=>[file,readFileSync('.github/workflows/'+file,'utf8')]);
  for(const row of retired) {
    const source=row.match(/\/blob\/[a-f0-9]{40}\/(\.github\/workflows\/[a-z0-9.-]+\.yml)\)/);
    assert.ok(source,row);
    assert.match(row,/\/actions\/runs\/\d+\)/);
    assert.equal(existsSync(source[1]),false,source[1]);
    for(const [file,text] of active) {
      assert.equal(text.includes(source[1].split('/').pop()),false,file);
    }
  }
});

test('the read-only browser monitor checks out all of its local inputs',()=>{
  const workflow=readFileSync('.github/workflows/site-browser-check.yml','utf8');
  const files=workflow.split('sparse-checkout: |\n')[1].split('\n      - ')[0]
    .trim().split('\n').map(line=>line.trim().slice(1));
  assert.deepEqual(files,['package.json','package-lock.json','scripts/site-browser-check.mjs']);
  for(const path of files)assert.ok(existsSync(path),path);
  assert.match(workflow,/sparse-checkout-cone-mode: false/);
  assert.match(workflow,/persist-credentials: false/);
  assert.equal(workflow.includes('--no-api'),false);
  assert.doesNotMatch(readFileSync(files[2],'utf8'),/(?:from\s*|import\s*\(\s*)['"]\./);
});
