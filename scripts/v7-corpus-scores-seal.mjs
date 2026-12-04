// Issue #1863, v7 corpus step 1: seal per-puzzle J scores before they leave a job.
// The records name stored puzzles, so they never travel in clear: Actions
// artifacts of this public repository are readable by any signed-in user.
// AES-256-GCM with an HKDF key from the existing release credential, as
// v6-release-evidence.mjs, under a separate context so the two can never be
// swapped. `open` authenticates before writing anything.
//
// Two file formats under the same key context. Version 1 is a JSON envelope
// (base64), limited by the largest string Node can hold, so `seal` now writes
// version 2: a binary header, the streamed ciphertext and the tag, with no size
// limit. `open` reads both, so version 1 files sealed by earlier runs still open.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {randomBytes,hkdfSync,createCipheriv,createDecipheriv} from 'node:crypto';

const context='pack-one/v7-corpus-scores/v1';
function key(secret,salt) {
  if(typeof secret!=='string'||secret.length<16)throw Error('Corpus score credential is unavailable.');
  return hkdfSync('sha256',secret,salt,context,32);
}
export function seal(bytes,secret) {
  const salt=randomBytes(32),iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(secret,salt),iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return JSON.stringify({version:1,context,salt:salt.toString('base64'),iv:iv.toString('base64'),
    tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')})+'\n';
}
export function open(envelope,secret) {
  try {
    const value=JSON.parse(envelope);
    if(value.version!==1||value.context!==context)throw Error();
    const salt=Buffer.from(value.salt,'base64'),iv=Buffer.from(value.iv,'base64'),tag=Buffer.from(value.tag,'base64');
    if(salt.length!==32||iv.length!==12||tag.length!==16)throw Error();
    const decipher=createDecipheriv('aes-256-gcm',key(secret,salt),iv);
    decipher.setAAD(Buffer.from(context));decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(value.ciphertext,'base64')),decipher.final()]);
  } catch {throw Error('Corpus score authentication failed.');}
}
const MAGIC=Buffer.from('PK1-V7-CORPUS-SEAL-2\n'),AAD2=Buffer.from(context+'#2');
const SALT=32,IV=12,TAG=16,HEADER=MAGIC.length+SALT+IV;
export async function sealFile(input,output,secret) {
  const salt=randomBytes(SALT),iv=randomBytes(IV);
  const cipher=createCipheriv('aes-256-gcm',key(secret,salt),iv);
  cipher.setAAD(AAD2);
  const fd=fs.openSync(output,'w',0o600);
  try {
    fs.writeSync(fd,Buffer.concat([MAGIC,salt,iv]));
    await pipeline(fs.createReadStream(input),cipher,fs.createWriteStream(null,{fd,autoClose:false}));
    fs.writeSync(fd,cipher.getAuthTag());
  } finally {fs.closeSync(fd);}
}
function isVersion2(file) {
  const fd=fs.openSync(file,'r'),head=Buffer.alloc(MAGIC.length);
  try {return fs.readSync(fd,head,0,MAGIC.length,0)===MAGIC.length&&head.equals(MAGIC);} finally {fs.closeSync(fd);}
}
// Plain text reaches OUTPUT only after the tag authenticates.
export async function openFile(input,output,secret) {
  const tmp=`${output}.unverified-${process.pid}`;
  try {
    if(!isVersion2(input)) {
      fs.writeFileSync(tmp,open(fs.readFileSync(input),secret),{mode:0o600});
    } else {
      const size=fs.statSync(input).size;
      if(size<HEADER+TAG)throw Error();
      const fd=fs.openSync(input,'r'),head=Buffer.alloc(HEADER),tag=Buffer.alloc(TAG);
      try {fs.readSync(fd,head,0,HEADER,0);fs.readSync(fd,tag,0,TAG,size-TAG);} finally {fs.closeSync(fd);}
      const salt=head.subarray(MAGIC.length,MAGIC.length+SALT),iv=head.subarray(MAGIC.length+SALT);
      const decipher=createDecipheriv('aes-256-gcm',key(secret,salt),iv);
      decipher.setAAD(AAD2);decipher.setAuthTag(tag);
      const body=size===HEADER+TAG?Readable.from([]):fs.createReadStream(input,{start:HEADER,end:size-TAG-1});
      await pipeline(body,decipher,fs.createWriteStream(tmp,{mode:0o600}));
    }
    fs.renameSync(tmp,output);
  } catch {
    fs.rmSync(tmp,{force:true});
    throw Error('Corpus score authentication failed.');
  }
}

async function selfTest() {
  const secret='x'.repeat(32),bytes=Buffer.from('{"puzzle_id":"p"}\n');
  if(!open(seal(bytes,secret),secret).equals(bytes))throw Error('round trip');
  for(const bad of [()=>open(seal(bytes,secret),'y'.repeat(32)),
    ()=>open(seal(bytes,secret).replace('"version":1','"version":2'),secret)]) {
    let ok=false;try{bad();}catch{ok=true;}
    if(!ok)throw Error('tampered envelope accepted');
  }
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-seal-'));
  try {
    const plain=path.join(dir,'p'),sealed=path.join(dir,'s'),back=path.join(dir,'b');
    for(const data of [Buffer.alloc(0),bytes,randomBytes(3*1024*1024+5)]) {
      fs.writeFileSync(plain,data);
      await sealFile(plain,sealed,secret);
      if(data.length&&fs.readFileSync(sealed).includes(bytes))throw Error('plain text in sealed file');
      await openFile(sealed,back,secret);
      if(!fs.readFileSync(back).equals(data))throw Error('round trip (version 2)');
      fs.rmSync(back);
    }
    fs.writeFileSync(sealed,seal(bytes,secret));
    await openFile(sealed,back,secret);
    if(!fs.readFileSync(back).equals(bytes))throw Error('version 1 file does not open');
    fs.rmSync(back);
    fs.writeFileSync(plain,randomBytes(4096));
    await sealFile(plain,sealed,secret);
    const good=fs.readFileSync(sealed),flipped=Buffer.from(good);flipped[HEADER+9]^=1;
    for(const [data,s] of [[good,'y'.repeat(32)],[flipped,secret],[good.subarray(0,good.length-1),secret]]) {
      fs.writeFileSync(sealed,data);
      let ok=false;try{await openFile(sealed,back,s);}catch{ok=true;}
      if(!ok)throw Error('tampered or wrongly keyed file accepted');
      if(fs.existsSync(back)||fs.readdirSync(dir).some(f=>f.includes('unverified')))throw Error('unauthenticated bytes left on disk');
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
  console.log('self-test ok');
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [action,input,output]=process.argv.slice(2);
  if(action==='self-test')await selfTest();
  else {
    if(!['seal','open'].includes(action)||!input||!output)throw Error('Expected seal|open INPUT OUTPUT');
    await (action==='seal'?sealFile:openFile)(input,output,process.env.NEON_API_KEY);
    console.log('Corpus scores '+(action==='seal'?'sealed.':'authenticated.'));
  }
}
