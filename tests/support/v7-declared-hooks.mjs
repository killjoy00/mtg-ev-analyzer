// Module hooks for v7-declared-state.mjs. Runs on the loader thread.
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {declareV7} from '../../scripts/v7-corpus.mjs';
const FILES=['draft-run.mjs','serving-quality.mjs'];
let declared=null,targets=new Map();
export async function initialize({version,root}) {
  const texts=Object.fromEntries(FILES.map(file=>[file,fs.readFileSync(fileURLToPath(new URL(file,root)),'utf8')]));
  declared=declareV7(texts,{version});
  targets=new Map(FILES.map(file=>[fileURLToPath(new URL(file,root)),file]));
}
export async function load(url,context,nextLoad) {
  const file=url.startsWith('file:')?targets.get(fileURLToPath(url.split(/[?#]/)[0])):null;
  if(!file)return nextLoad(url,context);
  return {format:'module',shortCircuit:true,source:declared[file]};
}
