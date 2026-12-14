// Content manifest for the published Pages site.
//
// The December 13, 2026 website incident showed that a GitHub Pages
// deployment can report success while production serves bodies that differ
// from the deployed artifact. This manifest is the source of truth for what
// production must serve: the exact path, byte size and SHA-256 of every file
// in the built site. It is deterministic (no timestamps or commit IDs), so
// identical website content always produces an identical content hash.
//
// Usage:
//   node scripts/pages-site-manifest.mjs write _site
//     Writes _site/site-manifest.json and prints {content_sha256, files, bytes}.
import {readdir,readFile,writeFile,lstat} from 'node:fs/promises';
import {resolve,relative,sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {MANIFEST_PATH,MANIFEST_VERSION,sha256,contentHash,normalizeManifest} from '../worker/site-integrity.mjs';

// The comparison rules live with the backend monitor so both use one copy.
export {MANIFEST_PATH,MANIFEST_VERSION,contentHash,normalizeManifest,expectedContentType,responseMismatch,productionUrl} from '../worker/site-integrity.mjs';

export async function buildManifest(siteDir) {
  const root=resolve(siteDir),files=[];
  async function visit(dir) {
    for(const entry of await readdir(dir,{withFileTypes:true})) {
      const abs=resolve(dir,entry.name),path=relative(root,abs).split(sep).join('/');
      if(entry.isSymbolicLink())throw Error('Site contains a symlink: '+path);
      if(entry.isDirectory()) {
        // upload-pages-artifact excludes these directories from the artifact.
        if(entry.name==='.git'||entry.name==='.github')continue;
        await visit(abs);
      } else if(entry.isFile()) {
        if(path===MANIFEST_PATH)continue;
        const bytes=await readFile(abs);
        files.push({path,size:bytes.length,sha256:sha256(bytes)});
      } else throw Error('Unexpected site entry: '+path);
    }
  }
  await visit(root);
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  if(!files.length)throw Error('Site is empty');
  return normalizeManifest({version:MANIFEST_VERSION,content_sha256:contentHash(files),files});
}

export async function writeManifest(siteDir) {
  const manifest=await buildManifest(siteDir);
  const target=resolve(siteDir,MANIFEST_PATH);
  await writeFile(target,JSON.stringify(manifest)+'\n');
  if(!(await lstat(target)).isFile())throw Error('Manifest was not written');
  return manifest;
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href) {
  const [command,dir]=process.argv.slice(2);
  if(command!=='write'||!dir)throw Error('Usage: node scripts/pages-site-manifest.mjs write <site-dir>');
  const manifest=await writeManifest(dir);
  const bytes=manifest.files.reduce((sum,file)=>sum+file.size,0);
  console.log(JSON.stringify({content_sha256:manifest.content_sha256,files:manifest.files.length,bytes}));
}
