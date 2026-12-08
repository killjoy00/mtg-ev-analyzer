// Small, reviewed editor-only update. The Windows shell and browser runtime
// remain installed. A changed dependency requires a full compatible release.
import {copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {resolve,dirname,join,relative,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=process.cwd(),output=resolve('dist/weekly-editor-update');
const tracked=new Set(execFileSync('git',['ls-files','-z'],{encoding:'utf8'}).split('\0').filter(Boolean));
const revision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const patch='scripts/pack-one-weekly-native-editor.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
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
 if(file!==patch)requires[file]=hash(bytes);
}
if(!visited.has(patch)||!/^[a-f0-9]{40}$/.test(revision))throw Error('editor-update-revision');
await mkdir(join(output,'editor-update'),{recursive:true});
const payload=await readFile(patch);
await writeFile(join(output,'editor-update','native-editor.mjs'),payload);
await writeFile(join(output,'editor-update','manifest.json'),JSON.stringify({version:1,revision,patch,sha256:hash(payload),requires},null,2)+'\n');
await copyFile('scripts/patreon-desktop/apply-editor-update.mjs',join(output,'editor-update','apply-editor-update.mjs'));
for(const [name,args] of [['UpdatePublisher.cmd',''],['CopyDiagnosticReport.cmd',' --report'],['ResetDiagnosticCheckpoint.cmd',' --reset']]){
 const confirmation=args===' --reset'?'choice /C YN /M "Reset only after deleting the synthetic diagnostic draft in Patreon Library?"\r\nif errorlevel 2 exit /b 0\r\n':'';
 await writeFile(join(output,name),'@echo off\r\nsetlocal\r\n'+confirmation+'if not exist "%~dp0runtime\\node.exe" (\r\n  echo Extract this small ZIP into the existing publisher folder, next to PackOnePatreonPublisher.exe.\r\n  pause\r\n  exit /b 1\r\n)\r\n"%~dp0runtime\\node.exe" "%~dp0editor-update\\apply-editor-update.mjs"'+args+'\r\nset "RESULT=%ERRORLEVEL%"\r\npause\r\nexit /b %RESULT%\r\n','utf8');
}
console.log('Editor-only update assembled; no browser, executable, secrets, or production content.');
