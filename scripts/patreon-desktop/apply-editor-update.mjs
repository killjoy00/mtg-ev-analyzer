// Explicit, local, owner-run update only. No network requests or remote
// execution. Never touch pairing, profile, receipt, or startup settings.
import {readFile,writeFile,mkdir,lstat,realpath,rename,unlink} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve,relative,isAbsolute} from 'node:path';
const here=dirname(fileURLToPath(import.meta.url)),root=dirname(here);
const patch='scripts/pack-one-weekly-native-editor.mjs';
const bootstrapBase='b618b2fa7e1807b11d999e10c5ca941b6fc90795';
const seasonBase='945b5d339eede3914409bdd62fe65a8af6a269bc';
const installedSeasonBase='d7facc79b8f1381bb2ab9475afa0ea06fb0c46f6';
const fridayBase='ea437ce329f00143f476d6957a79e22c1516c1fd';
const seasonFiles=['weekly-native-contract.mjs','scripts/pack-one-weekly-editorial.mjs','scripts/pack-one-season-render.mjs','scripts/pack-one-weekly-native-runner.mjs','scripts/pack-one-patreon-publisher.mjs'];
const expandedSeasonFiles=[...seasonFiles,'scripts/pack-one-weekly-render.mjs'];
const newFiles=['patreon-native-additional-contract.mjs','scripts/pack-one-native-additional-render.mjs'];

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
 const expanded=data?.version===6,bootstrap=data?.version===2,installedSeason=data?.version===5||expanded,windowsSeason=data?.version===4||installedSeason,season=data?.version===3||windowsSeason;
 const existing=expanded?expandedSeasonFiles:seasonFiles;
 if(!data||Object.keys(data).sort().join(',')!==(expanded?'additions,patch,requires,revision,season,sha256,version':bootstrap?'bootstrap,patch,requires,revision,sha256,version':season?'patch,requires,revision,season,sha256,version':'patch,requires,revision,sha256,version')||![1,2,3,4,5,6].includes(data.version)||data.patch!==patch||
    !/^[a-f0-9]{40}$/.test(data.revision)||!digest.test(data.sha256)||!data.requires||Array.isArray(data.requires))fail('Invalid update manifest.');
 if(bootstrap&&(!data.bootstrap||Object.keys(data.bootstrap).sort().join(',')!=='base,bridgeSha256,readerSha256'||data.bootstrap.base!==bootstrapBase||!digest.test(data.bootstrap.readerSha256)||!digest.test(data.bootstrap.bridgeSha256)))fail('Invalid update manifest.');
 if(season&&(!data.season||Object.keys(data.season).sort().join(',')!==(expanded?'base,files,fridayBase,installedBase':installedSeason?'base,files,installedBase':'base,files')||data.season.base!==seasonBase||installedSeason&&data.season.installedBase!==installedSeasonBase||expanded&&data.season.fridayBase!==fridayBase||
  !Array.isArray(data.season.files)||data.season.files.length!==existing.length||
  data.season.files.some((p,i)=>!p||Object.keys(p).sort().join(',')!==(expanded?'fridaySha256,fridayWindowsSha256,installedSeasonSha256,installedSeasonWindowsSha256,path,previousSha256,previousWindowsSha256,sha256':installedSeason?'installedSeasonSha256,installedSeasonWindowsSha256,path,previousSha256,previousWindowsSha256,sha256':windowsSeason?'path,previousSha256,previousWindowsSha256,sha256':'path,previousSha256,sha256')||p.path!==existing[i]||!digest.test(p.sha256)||!digest.test(p.previousSha256)||windowsSeason&&!digest.test(p.previousWindowsSha256)||installedSeason&&(!digest.test(p.installedSeasonSha256)||!digest.test(p.installedSeasonWindowsSha256))||expanded&&(!digest.test(p.fridaySha256)||!digest.test(p.fridayWindowsSha256)))))fail('Invalid update manifest.');
 if(expanded&&(!Array.isArray(data.additions)||data.additions.length!==newFiles.length||data.additions.some((p,i)=>!p||Object.keys(p).sort().join(',')!=='path,sha256'||p.path!==newFiles[i]||!digest.test(p.sha256))))fail('Invalid update manifest.');
 const entries=Object.entries(data.requires);
 if(entries.length<10||entries.length>500||entries.some(([p,h])=>!safeName(p)||p===patch||p==='WeeklyPrivateBridge.exe'||bootstrap&&p==='patreon-post-read.mjs'||season&&existing.includes(p)||expanded&&newFiles.includes(p)||!digest.test(h))||
    !['package.json','package-lock.json','weekly-native-contract.mjs','weekly-patreon-contract.mjs','scripts/pack-one-patreon-publisher.mjs','scripts/pack-one-weekly-native-runner.mjs'].every(p=>Object.hasOwn(data.requires,p)||season&&existing.includes(p)))fail('Invalid compatibility manifest.');
 const bytes=await readFile(await regular(here,'native-editor.mjs'));
 if(hash(bytes)!==data.sha256||bytes.length>500000)fail('Update file failed SHA256 verification.');
 const payloads=[{path:patch,filename:'native-editor.mjs',sha256:data.sha256,bytes}];
 if(season)for(const [i,item] of data.season.files.entries()){
  const filename='season-'+i+'.mjs',bytes=await readFile(await regular(here,filename));
  if(bytes.length>500000||hash(bytes)!==item.sha256)fail('Update file failed SHA256 verification.');
  payloads.push({...item,filename,bytes});
 }
 if(expanded)for(const [i,item] of data.additions.entries()){
  const filename='additional-'+i+'.mjs',bytes=await readFile(await regular(here,filename));
  if(bytes.length>500000||hash(bytes)!==item.sha256)fail('Update file failed SHA256 verification.');
  payloads.push({...item,filename,bytes,addition:true});
 }
 if(bootstrap){
  const reader=await readFile(await regular(here,'patreon-post-read.mjs'));
  const bridge=await readFile(await regular(here,'WeeklyPrivateBridge.exe'));
  if(reader.length>500000||bridge.length>40*1024*1024||bridge.length<100000||bridge.toString('ascii',0,2)!=='MZ'||hash(reader)!==data.bootstrap.readerSha256||hash(bridge)!==data.bootstrap.bridgeSha256)fail('Update file failed SHA256 verification.');
  payloads.push({path:'patreon-post-read.mjs',filename:'patreon-post-read.mjs',sha256:data.bootstrap.readerSha256,bytes:reader});
  // Replace the bridge last. A power loss before it is replaced leaves
  // the legacy bridge safely rejecting the new date-free feed.
  payloads.push({path:'WeeklyPrivateBridge.exe',filename:'WeeklyPrivateBridge.exe',sha256:data.bootstrap.bridgeSha256,bytes:bridge});
 }
 return {data,payloads};
}
async function validate(folder,data,payloads,copy='extracted'){
 const incompatible=name=>fail('This publisher runtime is incompatible ('+copy+' copy: '+name+'). No files were changed.');
 await regular(folder,'PackOnePatreonPublisher.exe');
 const runtime=join(folder,'runtime');
 await regular(runtime,'node.exe');
 const build=JSON.parse(await readFile(await regular(runtime,'build.json'),'utf8'));
 if(!/^[a-f0-9]{40}$/.test(build.revision))fail('Invalid installed publisher revision.');
 if(data.bootstrap&&![data.bootstrap.base,data.revision].includes(build.revision))incompatible('build.json');
 for(const [name,digest] of Object.entries(data.requires)){
  if(hash(await readFile(await regular(runtime,name)))!==digest)incompatible(name);
 }
 const files=[];
 for(const payload of payloads){
  // New modules are an explicit fixed allowlist, not arbitrary paths.
  // Verify the existing parent chain even when the leaf is absent.
  let file=join(runtime,payload.path),old;
  if(payload.addition){
   let parent=runtime;
   for(const part of payload.path.split('/').slice(0,-1)){
    parent=join(parent,part);const st=await lstat(parent);
    if(st.isSymbolicLink()||!st.isDirectory())incompatible(payload.path);
   }
   const rel=relative(await realpath(runtime),await realpath(parent));
   if(isAbsolute(rel)||rel.startsWith('..'))incompatible(payload.path);
   if(await exists(file)){
    file=await regular(runtime,payload.path);
    old=await readFile(file);
    if(hash(old)!==payload.sha256)incompatible(payload.path);
   }else old=null;
  }else{
   file=await regular(runtime,payload.path);
   old=await readFile(file);
  }
  // Match exact bytes against the reviewed raw Git, Windows checkout or
  // already-installed payload hash. Do not normalize installed content.
  if(payload.previousSha256&&![payload.previousSha256,payload.previousWindowsSha256,payload.installedSeasonSha256,payload.installedSeasonWindowsSha256,payload.fridaySha256,payload.fridayWindowsSha256,payload.sha256].includes(hash(old)))incompatible(payload.path);
  files.push({file,old,payload});
 }
 return {runtime,revision:build.revision,files};
}
async function atomic(file,bytes){
 const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{await writeFile(temp,bytes,{flag:'wx'});await rename(temp,file);}
 finally{await unlink(temp).catch(()=>{});}
}
async function apply(){
 const {data,payloads}=await manifest(),first=await validate(root,data,payloads);
 const folders=[first];
 // The existing application can copy its runtime under this exact base
 // revision for Windows sign-in. Patch the matching copy too, otherwise
 // reopening automatic mode could silently revert the editor fix.
 const installed=join(local,'PackOneWeekly','release-'+first.revision);
 if(await exists(installed)&&(await realpath(installed)).toLowerCase()!==(await realpath(root)).toLowerCase())folders.push(await validate(installed,data,payloads,'installed'));
 for(const payload of payloads.filter(p=>p.filename.endsWith('.mjs'))){
  const syntax=spawnSync(process.execPath,['--check',join(here,payload.filename)],{stdio:'ignore',windowsHide:true});
  if(syntax.status!==0)fail('Editor update failed syntax validation.');
 }
 const changed=[];
 try{
  for(const folder of folders)for(const item of folder.files){
   if(item.old!==null&&hash(item.old)===item.payload.sha256)continue;
   await atomic(item.file,item.payload.bytes);
   changed.push(item);
   if(hash(await readFile(item.file))!==item.payload.sha256)fail('Editor update readback failed.');
  }
 }catch(e){
  for(const item of changed.reverse())if(item.old===null)await unlink(item.file);else await atomic(item.file,item.old);
  throw e;
 }
 console.log('Editor update installed and verified: '+data.revision.slice(0,12));
 console.log([3,4,5,6].includes(data.version)?'Open the existing PackOnePatreonPublisher.exe. Native season results use the existing pairing and creator profile.':'Open the existing PackOnePatreonPublisher.exe and run Test Patreon editor (draft only).');
}
const allowedStages=new Set(['creator','create','editor','audience','text','inline-upload','draft-validation','confirmation','publish','verified']);
const allowedTags=new Set(['DIV','SPAN','BUTTON','INPUT','LABEL','A','P','H2','H3','SECTION','ASIDE','SVG','other']);
const allowedRoles=new Set(['button','menuitem','option','radio','dialog','heading','menu','textbox','none']);
const reportNames=['Basics','Image','Paywall','Video','Audio','Others','Button','Divider','Attachments','Upload image','Select image file','Confirm','Cancel','Next','Publish','Saved','Everyone','Back','Create','Preview','Preview post','Audience','Who can access this post','More options','Public','Free access','Paid access','Free and paid members','Free members only','Free members and public visitors'];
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
 const markerState=['lookup-missing','lookup-ambiguous','lookup-unsafe','selection','clear','caret','line'].includes(d.markerState)?d.markerState:null;
 const plusState=['missing','ambiguous','caret-lost','hidden','geometry','blocked','click'].includes(d.plusState)?d.plusState:null;
 const clearState=['marker-present','content-changed','slot-missing','slot-ambiguous','slot-unsafe','slot-shifted'].includes(d.clearState)?d.clearState:null;
 const previewState=['draft-changed','paywall','controls-unverified','restricted-summary','unrecognized-layout','saved-readback-failed','preview-changed','next-present','publish-unverified','step-conflict','preview-content','saved-route','saved-content','saved-audience','saved-paywall'].includes(d.previewState)?d.previewState:null;
 const text=JSON.stringify({version:1,stage:allowedStages.has(d.stage)?d.stage:'unknown',code,mediaIndex:count(d.mediaIndex,10),markerState,clearState,plusState,previewState,layout,controls},null,2);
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
