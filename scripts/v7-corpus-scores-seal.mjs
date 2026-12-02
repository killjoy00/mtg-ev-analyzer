// Issue #1863, v7 corpus step 1: seal per-puzzle J scores before they leave a job.
// The records name stored puzzles, so they never travel in clear: Actions
// artifacts of this public repository are readable by any signed-in user.
// AES-256-GCM with an HKDF key from the existing release credential, as
// v6-release-evidence.mjs, under a separate context so the two can never be
// swapped. `open` authenticates before writing anything.
import fs from 'node:fs';
import path from 'node:path';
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
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [action,input,output]=process.argv.slice(2);
  if(action==='self-test') {
    const secret='x'.repeat(32),bytes=Buffer.from('{"puzzle_id":"p"}\n');
    if(!open(seal(bytes,secret),secret).equals(bytes))throw Error('round trip');
    for(const bad of [()=>open(seal(bytes,secret),'y'.repeat(32)),
      ()=>open(seal(bytes,secret).replace('"version":1','"version":2'),secret)]) {
      let ok=false;try{bad();}catch{ok=true;}
      if(!ok)throw Error('tampered envelope accepted');
    }
    console.log('self-test ok');
  } else {
    if(!['seal','open'].includes(action)||!input||!output)throw Error('Expected seal|open INPUT OUTPUT');
    const bytes=fs.readFileSync(input),secret=process.env.NEON_API_KEY;
    fs.writeFileSync(output,action==='seal'?seal(bytes,secret):open(bytes,secret),{mode:0o600});
    console.log('Corpus scores '+(action==='seal'?'sealed.':'authenticated.'));
  }
}
