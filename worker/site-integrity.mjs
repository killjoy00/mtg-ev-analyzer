// Shared, dependency-free rules for comparing what packone.pro serves with the
// deployed site manifest. Used by the deploy workflow's scripts and by the
// backend website monitor, so both judge production the same way.
import {createHash} from 'node:crypto';

export const MANIFEST_PATH='site-manifest.json';
export const MANIFEST_VERSION=1;

export const sha256=value=>createHash('sha256').update(value).digest('hex');

// Content types GitHub Pages serves for the extensions this site publishes.
// Paths with other extensions are compared by bytes only.
const CONTENT_TYPES=new Map([
  ['html',/^text\/html\b/i],
  ['mjs',/^(?:text|application)\/javascript\b/i],
  ['js',/^(?:text|application)\/javascript\b/i],
  ['css',/^text\/css\b/i],
  ['json',/^application\/json\b/i],
  ['txt',/^text\/plain\b/i],
  ['xml',/^(?:application|text)\/xml\b/i],
  ['png',/^image\/png\b/i],
  ['jpg',/^image\/jpeg\b/i],
  ['jpeg',/^image\/jpeg\b/i],
  ['webp',/^image\/webp\b/i],
  ['svg',/^image\/svg\+xml\b/i],
  ['woff2',/^font\/woff2\b/i],
]);

export function expectedContentType(path) {
  const name=String(path).split('/').pop();
  const dot=name.lastIndexOf('.');
  return dot<0?null:CONTENT_TYPES.get(name.slice(dot+1).toLowerCase())||null;
}

export function contentHash(files) {
  return sha256(files.map(file=>`${file.path}\t${file.size}\t${file.sha256}`).join('\n'));
}

export function normalizeManifest(value) {
  const manifest=typeof value==='string'?JSON.parse(value):value;
  if(!manifest||manifest.version!==MANIFEST_VERSION||!Array.isArray(manifest.files)||!manifest.files.length)
    throw Error('Invalid site manifest');
  const seen=new Set();
  const files=manifest.files.map(file=>{
    const path=String(file?.path||'');
    if(!path||path.startsWith('/')||path.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('Invalid manifest path');
    if(seen.has(path))throw Error('Duplicate manifest path');
    seen.add(path);
    if(!Number.isInteger(file.size)||file.size<0||!/^[a-f0-9]{64}$/.test(String(file.sha256)))throw Error('Invalid manifest entry: '+path);
    return {path,size:file.size,sha256:file.sha256};
  });
  for(let i=1;i<files.length;i++)if(files[i-1].path>=files[i].path)throw Error('Manifest paths are not sorted');
  if(contentHash(files)!==manifest.content_sha256)throw Error('Manifest content hash does not match its files');
  return {version:MANIFEST_VERSION,content_sha256:manifest.content_sha256,files};
}

// Compare what a URL returned with what the manifest says it must return.
// Returns null when the response is correct, otherwise a short reason.
export function responseMismatch(file,{status,contentType,body}) {
  if(status!==200)return 'http_'+status;
  const bytes=Buffer.isBuffer(body)?body:Buffer.from(body||'');
  if(file.size>0&&bytes.length===0)return 'empty_body';
  if(bytes.length!==file.size)return 'size_mismatch';
  if(sha256(bytes)!==file.sha256)return 'content_mismatch';
  const expected=expectedContentType(file.path);
  if(expected&&!expected.test(String(contentType||'')))return 'content_type_mismatch';
  return null;
}

// Production URL for a manifest path. The query string is a per-check cache
// key so the request reaches GitHub Pages instead of a cached CDN copy.
export function productionUrl(origin,path,token) {
  const url=new URL('/'+path,origin);
  if(token)url.searchParams.set('pages-verify',token);
  return url.toString();
}
