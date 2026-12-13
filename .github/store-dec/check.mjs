import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const read = name => readFileSync(new URL(name, import.meta.url));
const manifest = read('approved.sha256');
export const hash = (data,algo='sha256')=>createHash(algo).update(data).digest('hex');
assert.equal(hash(manifest),'75e16b1e7b424673a154fd6cfc3db4b1a9e24ba77b13276a7e1bf6c6124b890c');
const specs={
  iPhone:[1320,2868], iPad:[2064,2752],
  'Android-phone':[1080,1920], 'Android-7-inch':[2160,1215], 'Android-10-inch':[2880,1620],
  'Apple-header.png':[3840,1646], 'Apple-search.png':[3840,2560], 'Google-Play-feature.png':[1024,500]
};
export const groups={};
for(const line of manifest.toString().trim().split('\n')){
  const [sha,path]=line.split('  ');
  const [folder,name]=path.split('/');
  const key=folder==='Store-art'?name:folder;
  const buffer=read(path);
  assert.equal(hash(buffer),sha);
  assert.equal(buffer.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual([buffer.readUInt32BE(16),buffer.readUInt32BE(20),buffer[24],buffer[25]],[...specs[key],8,2]);
  assert.ok(buffer.length<8*1024*1024);
  const group=groups[key]??=[];
  if(folder!=='Store-art')assert.equal(Number(name.slice(0,2)),group.length+1);
  group.push({path,buffer,sha});
}
for(const key of Object.keys(specs))assert.equal(groups[key].length,key.endsWith('.png')?1:8);
if(process.argv[1]===fileURLToPath(import.meta.url))console.log('All 43 approved files verified');
