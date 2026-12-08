// Explicit, local, owner-run update only. No network requests or remote
// execution. Never touch pairing, profile, receipt, or startup settings.
import {readFile,writeFile,mkdir,lstat,realpath,rename,unlink} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve,relative,isAbsolute} from 'node:path';
const here=dirname(fileURLToPath(import.meta.url)),root=dirname(here);
const patch='scripts/pack-one-weekly-native-editor.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const local=process.env.LOCALAPPDATA;
const fail=message=>{throw Error(message);};
const safeName=p=>typeof p==='string'&&/^[a-zA-Z0-9_.\/-]+$/.test(p)&&!p.split('/').some(x=>!x||x==='.'||x==='..')&&!isAbsolute(p);
async function exists(path){try{await lstat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function regular(base,name){
 if(!safeName(name))fail('Invalid update path.');
 let path=base;
 for(const part of name.split('/')){
  path=join(path,part);const st=await lstat(path);
  if(st.isSymbolicLink())fail('Linked runtime files are not supported.');
 }
 const final=await realpath(path),parent=await realpath(base);
 const rel=relative(parent,final);
 if(!rel||isAbsolute(rel)||rel.startsWith('..')||!(await lstat(final)).isFile())fail('Invalid runtime file.');
 return final;
}
async function manifest(){
 const data=JSON.parse(await readFile(await regular(here,'manifest.json'),'utf8'));
 const digest=/^[a-f0-9]{64}$/;
 if(!data||Object.keys(data).sort().join(',')!=='patch,requires,revision,sha256,version'||data.version!==1||data.patch!==patch||
    !/^[a-f0-9]{40}$/.test(data.revision)||!digest.test(data.sha256)||!data.requires||Array.isArray(data.requires))fail('Invalid update manifest.');
 const entries=Object.entries(data.requires);
 if(entries.length<10||entries.length>500||entries.some(([p,h])=>!safeName(p)||p===patch||!digest.test(h))||
    !['package.json','package-lock.json','weekly-native-contract.mjs','weekly-patreon-contract.mjs','scripts/pack-one-patreon-publisher.mjs','scripts/pack-one-weekly-native-runner.mjs'].every(p=>Object.hasOwn(data.requires,p)))fail('Invalid compatibility manifest.');
 const bytes=await readFile(await regular(here,'native-editor.mjs'));
 if(hash(bytes)!==data.sha256||bytes.length>500000)fail('Update file failed SHA256 verification.');
 return {data,bytes};
}
async function validate(folder,data){
 await regular(folder,'PackOnePatreonPublisher.exe');
 const runtime=join(folder,'runtime');
 await regular(runtime,'node.exe');
 const build=JSON.parse(await readFile(await regular(runtime,'build.json'),'utf8'));
 if(!/^[a-f0-9]{40}$/.test(build.revision))fail('Invalid installed publisher revision.');
 for(const [name,digest] of Object.entries(data.requires)){
  if(hash(await readFile(await regular(runtime,name)))!==digest)fail('This publisher runtime is incompatible. Use a matching full release once; no files were changed.');
 }
 const file=await regular(runtime,patch);
 return {runtime,revision:build.revision,file,old:await readFile(file)};
}
async function atomic(file,bytes){
 const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{await writeFile(temp,bytes,{flag:'wx'});await rename(temp,file);}
 finally{await unlink(temp).catch(()=>{});}
}
async function apply(){
 const {data,bytes}=await manifest(),first=await validate(root,data);
 const folders=[first];
 // The existing application can copy its runtime under this exact base
 // revision for Windows sign-in. Patch the matching copy too, otherwise
 // reopening automatic mode could silently revert the editor fix.
 const installed=join(local,'PackOneWeekly','release-'+first.revision);
 if(await exists(installed)&&(await realpath(installed)).toLowerCase()!==(await realpath(root)).toLowerCase())folders.push(await validate(installed,data));
 const syntax=spawnSync(process.execPath,['--check',join(here,'native-editor.mjs')],{stdio:'ignore',windowsHide:true});
 if(syntax.status!==0)fail('Editor update failed syntax validation.');
 const changed=[];
 try{
  for(const folder of folders){
   if(hash(folder.old)===data.sha256)continue;
   await atomic(folder.file,bytes);
   changed.push(folder);
   if(hash(await readFile(folder.file))!==data.sha256)fail('Editor update readback failed.');
  }
 }catch(e){
  for(const folder of changed.reverse())await atomic(folder.file,folder.old);
  throw e;
 }
 console.log('Editor update installed and verified: '+data.revision.slice(0,12));
 console.log('Open the existing PackOnePatreonPublisher.exe and run Test Patreon editor (draft only).');
}
const allowedStages=new Set(['creator','create','editor','audience','text','inline-upload','draft-validation','confirmation','publish','verified']);
const allowedTags=new Set(['DIV','SPAN','BUTTON','INPUT','LABEL','A','P','H2','H3','SECTION','ASIDE','SVG','other']);
const allowedRoles=new Set(['button','menuitem','option','radio','dialog','heading','menu','textbox','none']);
const reportNames=['Basics','Image','Paywall','Video','Audio','Others','Button','Divider','Attachments','Upload image','Select image file','Confirm','Cancel','Next','Publish','Saved','Everyone'];
const count=(value,max)=>Number.isInteger(value)&&value>=0&&value<=max?value:0;
const desc=value=>({tag:allowedTags.has(value?.tag)?value.tag:'other',role:allowedRoles.has(value?.role)?value.role:'none',ariaHidden:value?.ariaHidden===true,disabled:value?.disabled===true,visible:value?.visible===true});
async function report(){
 const raw=await readFile(join(local,'PackOneWeekly','native-diagnostic-report.json'),'utf8');
 if(raw.length>30000)fail('Diagnostic report is invalid.');
 const d=JSON.parse(raw),c=d.controls;
 const code=typeof d.code==='string'&&/^native-diagnostic-(?:inline-(?:marker|plus|menu|dialog|file|confirm|inserted|alt)|audience-(?:free|more|everyone|selection|restricted|back)|navigation-(?:ambiguous|closed|login|menu|route|existing-draft|editor|preview|preview-draft|preview-content|preview-audience)|layout-t[01]-b[01]-p[01]-e[0-9]-i[0-9]-s[01]-v[01](?:-n[01])?-r(?:new|edit|post|other))$/.test(d.code)?d.code:null;
 const layout=typeof d.layout==='string'&&/^native-diagnostic-layout-t[01]-b[01]-p[01]-e[0-9]-i[0-9]-s[01]-v[01](?:-n[01])?-r(?:new|edit|post|other)$/.test(d.layout)?d.layout:null;
 const matchList=(value,fn)=>Array.isArray(value)?value.slice(0,3).map(fn):[];
 const controls=c&&typeof c==='object'?{
  labels:Object.fromEntries(reportNames.map(name=>[name,{count:count(c.labels?.[name]?.count,9),matches:matchList(c.labels?.[name]?.matches,m=>({self:desc(m?.self),parents:matchList(m?.parents,desc)}))}])),
  insertion:{count:count(c.insertion?.count,9),matches:matchList(c.insertion?.matches,desc)},
  fileInputs:count(c.fileInputs,9),images:count(c.images,99),dialogs:count(c.dialogs,9)
 }:null;
 const text=JSON.stringify({version:1,stage:allowedStages.has(d.stage)?d.stage:'unknown',code,mediaIndex:count(d.mediaIndex,10),layout,controls},null,2);
 console.log(text);
 const clip=spawnSync('clip.exe',[],{input:text,windowsHide:true});
 if(clip.status===0)console.log('Safe diagnostic report copied. Paste it into chat if needed.');
}
async function reset(){
 await unlink(join(local,'PackOneWeekly','native-diagnostic-checkpoint.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});
 console.log('Synthetic diagnostic checkpoint reset. No Patreon post or production receipt was changed.');
}
// Hold the SAME Windows byte-range lock as the existing Python GUI while
// replacing the runtime. The guard invokes only this local reviewed script.
function withWindowsLock(mode){
 const guard=String.raw`$ErrorActionPreference='Stop'
$dir=Join-Path $env:LOCALAPPDATA 'PackOneWeekly'
[IO.Directory]::CreateDirectory($dir) | Out-Null
$path=Join-Path $dir 'running.lock'
$lock=[IO.File]::Open($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
try {
 try { $lock.Lock(0,1) } catch { throw 'Close the publisher before updating or resetting.' }
 if (Get-Process -Name PackOnePatreonPublisher -ErrorAction SilentlyContinue) { throw 'Close the publisher before updating or resetting.' }
 & $env:PACKONE_UPDATE_NODE $env:PACKONE_UPDATE_SCRIPT $env:PACKONE_UPDATE_MODE --locked
 exit $LASTEXITCODE
} finally { $lock.Dispose() }`;
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',guard],{stdio:'inherit',env:{...process.env,PACKONE_UPDATE_NODE:process.execPath,PACKONE_UPDATE_SCRIPT:fileURLToPath(import.meta.url),PACKONE_UPDATE_MODE:mode},windowsHide:true});
 if(result.status!==0)fail('Update or reset stopped. Close the publisher and review the message above.');
}
try{
 if(process.platform!=='win32'||!local)fail('Run this update on the existing Windows publisher.');
 const mode=process.argv.includes('--report')?'--report':process.argv.includes('--reset')?'--reset':'--apply';
 if(mode==='--report')await report();
 else if(!process.argv.includes('--locked'))withWindowsLock(mode);
 else if(mode==='--reset')await reset();
 else await apply();
}catch(error){
 // Do not print provider data, environment or filesystem paths.
 console.error(error?.message&&/^(?:Invalid update|Invalid runtime|Invalid installed|Linked runtime|This publisher|Update file|Editor update|Update or reset|Diagnostic report|Run this update)/.test(error.message)?error.message:'Update could not be completed safely. No automatic publication was attempted.');
 process.exitCode=1;
}
