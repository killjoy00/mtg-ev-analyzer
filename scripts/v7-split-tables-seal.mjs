// Issue #1863, shipped refit split: one private table build shared by every
// job of a format. The tables, puzzle map and metadata name stored puzzles and
// draft rows, so they travel between jobs only sealed (AES-256-GCM, HKDF key
// from the existing release credential, under a context of its own so a sealed
// tables bundle can never be opened as corpus scores or release evidence).
// Streaming, so bundle size is not limited by memory. `open` writes to a
// temporary file and renames it only after the tag authenticates.
//
//   node scripts/v7-split-tables-seal.mjs seal INPUT OUTPUT   (secret: NEON_API_KEY)
//   node scripts/v7-split-tables-seal.mjs open INPUT OUTPUT
//   node scripts/v7-split-tables-seal.mjs self-test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {randomBytes,hkdfSync,createCipheriv,createDecipheriv} from 'node:crypto';

const context='pack-one/v7-split-tables/v1';
const MAGIC=Buffer.from('PK1-V7-SPLIT-TABLES-1\n');
const SALT=32,IV=12,TAG=16,HEADER=MAGIC.length+SALT+IV;

function key(secret,salt) {
  if(typeof secret!=='string'||secret.length<16)throw Error('Split tables credential is unavailable.');
  return Buffer.from(hkdfSync('sha256',secret,salt,context,32));
}

export async function sealFile(input,output,secret) {
  const salt=randomBytes(SALT),iv=randomBytes(IV);
  const cipher=createCipheriv('aes-256-gcm',key(secret,salt),iv);
  cipher.setAAD(Buffer.from(context));
  const fd=fs.openSync(output,'w',0o600);
  try {
    fs.writeSync(fd,Buffer.concat([MAGIC,salt,iv]));
    const out=fs.createWriteStream(null,{fd,autoClose:false});
    await pipeline(fs.createReadStream(input),cipher,out);
    fs.writeSync(fd,cipher.getAuthTag());
  } finally {fs.closeSync(fd);}
}

export async function openFile(input,output,secret) {
  const tmp=`${output}.unverified-${process.pid}`;
  try {
    const size=fs.statSync(input).size;
    if(size<HEADER+TAG)throw Error();
    const fd=fs.openSync(input,'r');
    const head=Buffer.alloc(HEADER),tag=Buffer.alloc(TAG);
    try {fs.readSync(fd,head,0,HEADER,0);fs.readSync(fd,tag,0,TAG,size-TAG);} finally {fs.closeSync(fd);}
    if(!head.subarray(0,MAGIC.length).equals(MAGIC))throw Error();
    const salt=head.subarray(MAGIC.length,MAGIC.length+SALT),iv=head.subarray(MAGIC.length+SALT);
    const decipher=createDecipheriv('aes-256-gcm',key(secret,salt),iv);
    decipher.setAAD(Buffer.from(context));decipher.setAuthTag(tag);
    const body=size===HEADER+TAG?Readable.from([]):fs.createReadStream(input,{start:HEADER,end:size-TAG-1});
    await pipeline(body,decipher,fs.createWriteStream(tmp,{mode:0o600}));
    fs.renameSync(tmp,output);
  } catch {
    fs.rmSync(tmp,{force:true});
    throw Error('Split tables authentication failed.');
  }
}

async function selfTest() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'split-seal-'));
  try {
    const secret='x'.repeat(32),plain=path.join(dir,'p'),sealed=path.join(dir,'s'),back=path.join(dir,'b');
    for(const bytes of [Buffer.alloc(0),Buffer.from('{"puzzle_id":"p"}\n'),randomBytes(3*1024*1024+7)]) {
      fs.writeFileSync(plain,bytes);
      await sealFile(plain,sealed,secret);
      if(fs.readFileSync(sealed).includes(Buffer.from('puzzle_id')))throw Error('plain text in sealed file');
      await openFile(sealed,back,secret);
      if(!fs.readFileSync(back).equals(bytes))throw Error('round trip');
      fs.rmSync(back);
    }
    fs.writeFileSync(plain,randomBytes(4096));
    await sealFile(plain,sealed,secret);
    const good=fs.readFileSync(sealed);
    const flipped=Buffer.from(good);flipped[HEADER+5]^=1;
    const truncated=good.subarray(0,good.length-1);
    for(const [bytes,s] of [[good,'y'.repeat(32)],[flipped,secret],[truncated,secret]]) {
      fs.writeFileSync(sealed,bytes);
      let ok=false;try{await openFile(sealed,back,s);}catch{ok=true;}
      if(!ok)throw Error('tampered or wrongly keyed file accepted');
      if(fs.existsSync(back)||fs.readdirSync(dir).some(f=>f.includes('unverified')))throw Error('unauthenticated bytes left on disk');
    }
    console.log('self-test ok');
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [action,input,output]=process.argv.slice(2);
  if(action==='self-test')await selfTest();
  else {
    if(!['seal','open'].includes(action)||!input||!output)throw Error('Expected seal|open INPUT OUTPUT');
    await (action==='seal'?sealFile:openFile)(input,output,process.env.NEON_API_KEY);
    console.log('Split tables '+(action==='seal'?'sealed.':'authenticated.'));
  }
}
