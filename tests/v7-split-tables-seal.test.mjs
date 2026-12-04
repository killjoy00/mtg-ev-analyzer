import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {sealFile,openFile} from '../scripts/v7-split-tables-seal.mjs';

const secret='s'.repeat(40);
function tmp(){return fs.mkdtempSync(path.join(os.tmpdir(),'v7-split-seal-'));}

test('split tables seal round-trips and hides the plain text',async()=>{
  const dir=tmp();
  try {
    const plain=path.join(dir,'t.tar'),sealed=path.join(dir,'t.sealed'),back=path.join(dir,'back.tar');
    fs.writeFileSync(plain,Buffer.from('{"puzzle_id":"secret-puzzle"}\n'.repeat(1000)));
    await sealFile(plain,sealed,secret);
    assert.ok(!fs.readFileSync(sealed).includes(Buffer.from('secret-puzzle')));
    await openFile(sealed,back,secret);
    assert.deepEqual(fs.readFileSync(back),fs.readFileSync(plain));
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('split tables open refuses a wrong key or a changed byte and leaves nothing behind',async()=>{
  const dir=tmp();
  try {
    const plain=path.join(dir,'t.tar'),sealed=path.join(dir,'t.sealed'),back=path.join(dir,'back.tar');
    fs.writeFileSync(plain,Buffer.alloc(5000,7));
    await sealFile(plain,sealed,secret);
    await assert.rejects(openFile(sealed,back,'w'.repeat(40)),/authentication failed/);
    const bytes=fs.readFileSync(sealed);bytes[bytes.length-30]^=1;fs.writeFileSync(sealed,bytes);
    await assert.rejects(openFile(sealed,back,secret),/authentication failed/);
    assert.deepEqual(fs.readdirSync(dir).sort(),['t.sealed','t.tar']);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
