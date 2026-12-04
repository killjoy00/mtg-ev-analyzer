import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {seal,sealFile,openFile} from '../scripts/v7-corpus-scores-seal.mjs';

const secret='k'.repeat(40);
const withDir=async fn=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-scores-seal-'));try{await fn(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}};

test('streamed corpus seal round-trips and hides puzzle ids',()=>withDir(async dir=>{
  const plain=path.join(dir,'p'),sealed=path.join(dir,'s'),back=path.join(dir,'b');
  fs.writeFileSync(plain,'{"puzzle_id":"stored-puzzle"}\n'.repeat(5000));
  await sealFile(plain,sealed,secret);
  assert.ok(!fs.readFileSync(sealed).includes(Buffer.from('stored-puzzle')));
  await openFile(sealed,back,secret);
  assert.deepEqual(fs.readFileSync(back),fs.readFileSync(plain));
}));

test('files sealed in the version 1 envelope by earlier runs still open',()=>withDir(async dir=>{
  const sealed=path.join(dir,'s'),back=path.join(dir,'b'),bytes=Buffer.from('{"puzzle_id":"p"}\n');
  fs.writeFileSync(sealed,seal(bytes,secret));
  await openFile(sealed,back,secret);
  assert.deepEqual(fs.readFileSync(back),bytes);
}));

test('a wrong key or a changed byte is refused and nothing is written',()=>withDir(async dir=>{
  const plain=path.join(dir,'p'),sealed=path.join(dir,'s'),back=path.join(dir,'b');
  fs.writeFileSync(plain,Buffer.alloc(9000,3));
  await sealFile(plain,sealed,secret);
  await assert.rejects(openFile(sealed,back,'z'.repeat(40)),/authentication failed/);
  const bytes=fs.readFileSync(sealed);bytes[bytes.length-40]^=1;fs.writeFileSync(sealed,bytes);
  await assert.rejects(openFile(sealed,back,secret),/authentication failed/);
  assert.deepEqual(fs.readdirSync(dir).sort(),['p','s']);
}));
