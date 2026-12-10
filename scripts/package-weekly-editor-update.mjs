// Small, reviewed editor-only update. The Windows shell and browser runtime
// remain installed. A changed dependency requires a full compatible release.
import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve,dirname,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const bootstrap=process.argv.includes('--bootstrap');
const root=process.cwd(),output=resolve(bootstrap?'dist/weekly-editor-bootstrap':'dist/weekly-editor-update');
const bootstrapBase='b618b2fa7e1807b11d999e10c5ca941b6fc90795';
const seasonBase='945b5d339eede3914409bdd62fe65a8af6a269bc';
// The released v4 overlay is already installed on the owner's publisher.
const installedSeasonBase='d7facc79b8f1381bb2ab9475afa0ea06fb0c46f6';
const fridayBase='ea437ce329f00143f476d6957a79e22c1516c1fd';
const seasonFiles=['weekly-native-contract.mjs','scripts/pack-one-weekly-editorial.mjs','scripts/pack-one-season-render.mjs','scripts/pack-one-weekly-native-runner.mjs','scripts/pack-one-patreon-publisher.mjs','scripts/pack-one-weekly-render.mjs'];
const newFiles=['patreon-native-additional-contract.mjs','scripts/pack-one-native-additional-render.mjs'];

const tracked=new Set(execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean));
const revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const patch='scripts/pack-one-weekly-native-editor.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const reviewedSource= (ref,path)=>{
 const bytes=execFileSync('git',['show',ref+':'+path],{maxBuffer:2*1024*1024});
 const source=bytes.toString('utf8');
 if(!Buffer.from(source,'utf8').equals(bytes)||source.includes('\0'))throw Error('season-update-previous-source-invalid');
 return {raw:hash(bytes),windows:hash(Buffer.from(source.replace(/\r?\n/g,'\r\n'),'utf8'))};
};
const entry='scripts/pack-one-patreon-publisher.mjs';
const assets=[
 'package.json','package-lock.json','pack1.css','draft-run.css','visual-c.css',
 'assets/fonts/barlow-condensed-600.woff2','assets/fonts/barlow-condensed-700.woff2',
 'assets/fonts/source-sans-3-400.woff2','assets/fonts/source-sans-3-600.woff2',
 'mobile/assets/images/brand-mark.svg','assets/store-badges/app-store-en-black.svg','assets/store-badges/google-play-en.png'
];
const visited=new Set(),todo=[entry,...assets],requires={};
const specifier=/(?:\bimport\s*(?:[^'";]*?\s+from\s*|\s*)|\bexport\s+[^'";]*?\s+from\s*|\bimport\s*\(\s*)['"](\.[^'"]+)['"]/g;
while(todo.length){
 const file=todo.pop();
 if(visited.has(file))continue;
 if(isAbsolute(file)||file.startsWith('../')||!tracked.has(file))throw Error('editor-update-untracked-source');
 visited.add(file);
 const bytes=await readFile(resolve(root,file));
 if(/\.(?:mjs|js|cjs)$/.test(file)){
  for(const [,spec] of bytes.toString('utf8').matchAll(specifier)){
   const dependency=relative(root,fileURLToPath(new URL(spec,pathToFileURL(resolve(root,file))))).replaceAll('\\','/');
   if(!tracked.has(dependency)||!/\.(?:mjs|js|cjs|json)$/.test(dependency))throw Error('editor-update-untracked-dependency');
   todo.push(dependency);
  }
 }
 if(file!==patch&&!(bootstrap&&file==='patreon-post-read.mjs')&&(bootstrap||!seasonFiles.includes(file)&&!newFiles.includes(file)))requires[file]=hash(bytes);
}
if(!visited.has(patch)||!/^[a-f0-9]{40}$/.test(revision))throw Error('editor-update-revision');
await mkdir(join(output,'editor-update'),{recursive:true});
const payload=await readFile(patch);
await writeFile(join(output,'editor-update','native-editor.mjs'),payload);
const manifest={version:1,revision,patch,sha256:hash(payload),requires};
if(!bootstrap){
 const extras=[];
 for(const [i,path] of seasonFiles.entries()){
  if(!visited.has(path))throw Error('season-update-dependency-missing');
  const bytes=await readFile(path);
  // Pin both the pre-season runtime and the exact already-released v4
  // season overlay, in raw Git and Windows checkout byte forms.
  const previous=reviewedSource(seasonBase,path),installed=reviewedSource(installedSeasonBase,path),friday=reviewedSource(fridayBase,path);
  const filename='season-'+i+'.mjs';
  await writeFile(join(output,'editor-update',filename),bytes);
  extras.push({path,sha256:hash(bytes),previousSha256:previous.raw,previousWindowsSha256:previous.windows,installedSeasonSha256:installed.raw,installedSeasonWindowsSha256:installed.windows,fridaySha256:friday.raw,fridayWindowsSha256:friday.windows});
 }
 const additions=[];
 for(const [i,path] of newFiles.entries()){
  if(!visited.has(path))throw Error('additional-update-dependency-missing');
  // Prove these modules are new relative to the pinned installed versions.
  for(const prior of [seasonBase,installedSeasonBase,fridayBase]){
   const present=execFileSync('git',['ls-tree','--name-only',prior,'--',path],{encoding:'utf8'}).trim();
   if(present)throw Error('additional-update-file-not-new');
  }
  const bytes=await readFile(path);
  await writeFile(join(output,'editor-update','additional-'+i+'.mjs'),bytes);
  additions.push({path,sha256:hash(bytes)});
 }
 manifest.version=6;manifest.season={base:seasonBase,installedBase:installedSeasonBase,fridayBase,files:extras};
 manifest.additions=additions;
}
if(bootstrap){
 if(!visited.has('patreon-post-read.mjs'))throw Error('bootstrap-reader-not-packaged');
 const reader=await readFile('patreon-post-read.mjs');
 const bridge=await readFile('dist/weekly-setup/runtime/WeeklyPrivateBridge.exe');
 if(bridge.length>40*1024*1024||bridge.length<100000||bridge.toString('ascii',0,2)!=='MZ')throw Error('bootstrap-bridge-invalid');
 await writeFile(join(output,'editor-update','patreon-post-read.mjs'),reader);
 await writeFile(join(output,'editor-update','WeeklyPrivateBridge.exe'),bridge);
 manifest.version=2;
 manifest.bootstrap={base:bootstrapBase,readerSha256:hash(reader),bridgeSha256:hash(bridge)};
}
await writeFile(join(output,'editor-update','manifest.json'),JSON.stringify(manifest,null,2)+'\n');
await copyFile('scripts/patreon-desktop/apply-editor-update.mjs',join(output,'editor-update','apply-editor-update.mjs'));
for(const [name,args] of [['UpdatePublisher.cmd',''],['CopyDiagnosticReport.cmd',' --report'],['ResetDiagnosticCheckpoint.cmd',' --reset']]){
 const confirmation=args===' --reset'?'choice /C YN /M "Reset only after deleting the synthetic diagnostic draft in Patreon Library?"\r\nif errorlevel 2 exit /b 0\r\n':'';
 await writeFile(join(output,name),'@echo off\r\nsetlocal\r\n'+confirmation+'if not exist "%~dp0runtime\\node.exe" (\r\n  echo Extract this small ZIP into the existing publisher folder, next to PackOnePatreonPublisher.exe.\r\n  pause\r\n  exit /b 1\r\n)\r\n"%~dp0runtime\\node.exe" "%~dp0editor-update\\apply-editor-update.mjs"'+args+'\r\nset "RESULT=%ERRORLEVEL%"\r\npause\r\nexit /b %RESULT%\r\n','utf8');
}
console.log(bootstrap?'One-time editor and bridge upgrade assembled; no browser, shell, secrets or production content.':'Editor and native season update assembled; no browser, executable, secrets, or production content.');
