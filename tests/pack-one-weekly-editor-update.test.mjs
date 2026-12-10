import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,copyFile,cp,rm,unlink} from 'node:fs/promises';
import {spawnSync,spawn,execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
test('actual Windows editor overlay updates compatible source and installed copies; corrupt/incompatible/locked attempts do not mutate them',{skip:process.platform!=='win32'},async()=>{
 const local=await mkdtemp(join(tmpdir(),'packone-editor-update-'));
 try{
  const bootstrap=process.env.PACKONE_EDITOR_BOOTSTRAP_TEST==='true';
  const bundle=resolve(bootstrap?'dist/weekly-editor-bootstrap':'dist/weekly-editor-update'),root=join(local,'extracted'),app=join(local,'PackOneWeekly');
  const manifest=JSON.parse(await readFile(join(bundle,'editor-update','manifest.json'),'utf8'));
  const revision=bootstrap?manifest.bootstrap.base:manifest.season?'b618b2fa7e1807b11d999e10c5ca941b6fc90795':'a'.repeat(40),installed=join(app,'release-'+revision);
  const patch=manifest.patch,old=Buffer.from('// previously installed editor\n'),extras=manifest.season?.files||[],additions=manifest.additions||[];
  const previous=new Map(extras.map(x=>[x.path,execFileSync('git',['show',revision+':'+x.path])]));
  // Independently obtain the Windows checkout representation from Git's
  // filters, as the original Windows installer copied it into runtime.
  const previousWindows=new Map(extras.map(x=>[x.path,execFileSync('git',['-c','core.autocrlf=true','cat-file','--filters','--path='+x.path,revision+':'+x.path])]));
  for(const x of extras){
   assert.equal(hash(previous.get(x.path)),x.previousSha256);
   if(manifest.version>=4){
    assert.notEqual(hash(previousWindows.get(x.path)),x.previousSha256,'historical Windows checkout must exercise different bytes: '+x.path);
    assert.equal(hash(previousWindows.get(x.path)),x.previousWindowsSha256);
   }
  }
  const oldBytes=(folder,path)=>manifest.version>=4&&folder===root?previousWindows.get(path):previous.get(path);
  const make=async folder=>{
   await mkdir(join(folder,'runtime'),{recursive:true});
   await writeFile(join(folder,'PackOnePatreonPublisher.exe'),'fixture');
   await writeFile(join(folder,'runtime','node.exe'),'fixture');
   await writeFile(join(folder,'runtime','build.json'),JSON.stringify({revision}));
   for(const [name,expected] of Object.entries(manifest.requires)){
    const file=join(folder,'runtime',name);await mkdir(dirname(file),{recursive:true});
    await copyFile(name,file);assert.equal(hash(await readFile(file)),expected);
   }
   const editor=join(folder,'runtime',patch);
   await mkdir(dirname(editor),{recursive:true});await writeFile(editor,old);
   for(const item of extras){const file=join(folder,'runtime',item.path);await mkdir(dirname(file),{recursive:true});await writeFile(file,oldBytes(folder,item.path));}
   if(bootstrap){
    await writeFile(join(folder,'runtime','patreon-post-read.mjs'),old);
    await writeFile(join(folder,'runtime','WeeklyPrivateBridge.exe'),old);
   }
   return editor;
  };
  const first=await make(root),second=await make(installed);
  await cp(bundle,root,{recursive:true});
  const script=join(root,'editor-update','apply-editor-update.mjs'),payload=join(root,'editor-update','native-editor.mjs');
  const env={...process.env,LOCALAPPDATA:local};
  const run=(...args)=>spawnSync(process.execPath,[script,...args],{env,encoding:'utf8',timeout:60000,windowsHide:true});
  const same=async expected=>{
   assert.equal(hash(await readFile(first)),expected);assert.equal(hash(await readFile(second)),expected);
   for(const folder of [root,installed])for(const item of extras)assert.equal(hash(await readFile(join(folder,'runtime',item.path))),expected===manifest.sha256?item.sha256:hash(oldBytes(folder,item.path)));
   for(const folder of [root,installed])for(const item of additions){
    const path=join(folder,'runtime',item.path);
    if(expected===manifest.sha256)assert.equal(hash(await readFile(path)),item.sha256);
    else await assert.rejects(()=>readFile(path),{code:'ENOENT'});
   }
   if(bootstrap)for(const folder of [root,installed]){
    for(const [name,digest] of [['patreon-post-read.mjs',manifest.bootstrap.readerSha256],['WeeklyPrivateBridge.exe',manifest.bootstrap.bridgeSha256]])
     assert.equal(hash(await readFile(join(folder,'runtime',name))),expected===manifest.sha256?digest:hash(old));
   }
  };
  const pass=run();
  assert.equal(pass.status,0,pass.stdout+'\n'+pass.stderr);
  await same(manifest.sha256);
  assert.equal((await readFile(join(root,'runtime','build.json'),'utf8')),JSON.stringify({revision}));
  const again=run();assert.equal(again.status,0,again.stdout+'\n'+again.stderr);
  await same(manifest.sha256);
  if(manifest.version>=5){
   // Independently reconstruct the actual previously released v4 overlay
   // from its pinned commit's Windows checkout, not the current payload.
   const prior=manifest.season.installedBase;
   assert.equal(prior,'d7facc79b8f1381bb2ab9475afa0ea06fb0c46f6');
   const priorRaw=path=>execFileSync('git',['show',prior+':'+path],{maxBuffer:2*1024*1024});
   const priorWin=path=>execFileSync('git',['-c','core.autocrlf=true','cat-file','--filters','--path='+path,prior+':'+path],{maxBuffer:2*1024*1024});
   for(const [name,expected] of Object.entries(manifest.requires)){
    assert.equal(hash(priorWin(name)),expected,'released v4 unchanged dependency: '+name);
   }
   for(const item of extras){
    const raw=priorRaw(item.path),windows=priorWin(item.path);
    assert.equal(hash(raw),item.installedSeasonSha256);
    assert.equal(hash(windows),item.installedSeasonWindowsSha256);
    await writeFile(join(root,'runtime',item.path),windows);
    await writeFile(join(installed,'runtime',item.path),raw);
   }
   const editorial=extras.find(item=>item.path==='scripts/pack-one-weekly-editorial.mjs');
   assert.notEqual(editorial.installedSeasonWindowsSha256,editorial.sha256,'exercise changed editorial payload from v4 rather than an already-current file');
   await writeFile(first,priorWin(patch));await writeFile(second,priorWin(patch));
   const direct=run();assert.equal(direct.status,0,direct.stdout+'\\n'+direct.stderr);
   await same(manifest.sha256);
   if(manifest.version===6){
    assert.equal(manifest.season.fridayBase,'ea437ce329f00143f476d6957a79e22c1516c1fd');
    const friday=manifest.season.fridayBase;
    const bytes=(path,windows)=>windows?execFileSync('git',['-c','core.autocrlf=true','cat-file','--filters','--path='+path,friday+':'+path]):execFileSync('git',['show',friday+':'+path]);
    for(const [name,expected] of Object.entries(manifest.requires))assert.equal(hash(bytes(name,true)),expected,'Friday unchanged dependency: '+name);
    for(const folder of [root,installed]){
     for(const item of extras){
      const old=bytes(item.path,folder===root);
      assert.equal(hash(old),folder===root?item.fridayWindowsSha256:item.fridaySha256);
      await writeFile(join(folder,'runtime',item.path),old);
     }
     for(const item of additions)await unlink(join(folder,'runtime',item.path));
     await writeFile(join(folder,'runtime',patch),bytes(patch,folder===root));
    }
    const fridayUpdate=run();assert.equal(fridayUpdate.status,0,fridayUpdate.stdout+'\n'+fridayUpdate.stderr);
    await same(manifest.sha256);
   }
  }
  for(const folder of [root,installed])for(const item of additions)await unlink(join(folder,'runtime',item.path));
  await writeFile(first,old);await writeFile(second,old);
  for(const folder of [root,installed])for(const item of extras)await writeFile(join(folder,'runtime',item.path),oldBytes(folder,item.path));
  if(bootstrap)for(const folder of [root,installed])for(const name of ['patreon-post-read.mjs','WeeklyPrivateBridge.exe'])await writeFile(join(folder,'runtime',name),old);
  if(bootstrap){
   const bridge=join(root,'editor-update','WeeklyPrivateBridge.exe'),saved=await readFile(bridge);
   await writeFile(bridge,'corrupted bridge');assert.notEqual(run().status,0);await same(hash(old));await writeFile(bridge,saved);
   const base=join(root,'runtime','build.json');
   await writeFile(base,JSON.stringify({revision:'b'.repeat(40)}));assert.notEqual(run().status,0);await same(hash(old));await writeFile(base,JSON.stringify({revision}));
  }
  const original=await readFile(payload);await writeFile(payload,'corrupted');
  assert.notEqual(run().status,0);await same(hash(old));
  await writeFile(payload,original);
  const dep=join(installed,'runtime','weekly-patreon-contract.mjs'),saved=await readFile(dep);
  await writeFile(dep,'incompatible');
  assert.notEqual(run().status,0);await same(hash(old));
  await writeFile(dep,saved);
  if(extras.length){
   const extraPayload=join(root,'editor-update','season-0.mjs'),original=await readFile(extraPayload);
   await writeFile(extraPayload,'corrupted season update');assert.notEqual(run().status,0);await same(hash(old));await writeFile(extraPayload,original);
   const target=join(installed,'runtime',extras[0].path);
   await writeFile(target,Buffer.concat([oldBytes(installed,extras[0].path),Buffer.from('\n// unreviewed change\n')]));
   const rejected=run();assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/installed copy: weekly-native-contract\.mjs/);
   assert.equal(hash(await readFile(first)),hash(old));assert.equal(hash(await readFile(second)),hash(old));await writeFile(target,oldBytes(installed,extras[0].path));await same(hash(old));
  }
  if(additions.length){
   const target=join(installed,'runtime',additions[0].path);
   await writeFile(target,'unreviewed new module');
   const rejected=run();assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/installed copy: patreon-native-additional-contract\.mjs/);
   assert.equal(await readFile(target,'utf8'),'unreviewed new module');
   await unlink(target);await same(hash(old));
  }
  // Actual Windows file lock, held by another process. The existing GUI
  // uses the same byte range. No update can be applied while it is held.
  const ready=join(local,'lock-ready'),release=join(local,'lock-release');
  const lock=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',String.raw`$ErrorActionPreference='Stop'
$f=[IO.File]::Open((Join-Path $env:LOCALAPPDATA 'PackOneWeekly\running.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::ReadWrite)
try {$f.Lock(0,1); [IO.File]::WriteAllText($env:LOCK_READY,'yes'); while (!(Test-Path $env:LOCK_RELEASE)) {Start-Sleep -Milliseconds 100}} finally {$f.Dispose()}`],{env:{...env,LOCK_READY:ready,LOCK_RELEASE:release},windowsHide:true,stdio:'ignore'});
  try{
   let locked=false;
   for(let i=0;i<100;i++){try{await readFile(ready);locked=true;break;}catch{await sleep(100);}}
   assert.equal(locked,true,'fixture process acquired byte-range lock');
   assert.notEqual(run().status,0);await same(hash(old));
  }finally{await writeFile(release,'yes');await new Promise(resolve=>{if(lock.exitCode!==null)resolve();else lock.once('exit',resolve)});}
  // The copied report reconstructs only the approved fixed schema.
  await writeFile(join(app,'native-diagnostic-report.json'),JSON.stringify({version:1,stage:'inline-upload',mediaIndex:2,code:'native-diagnostic-inline-plus',markerState:'PRIVATE-MARKER',clearState:'slot-missing',plusState:'hidden',previewState:'saved-audience',account:'SECRET-ACCOUNT',url:'https://example.invalid/PRIVATE-DRAFT',controls:{labels:{Image:{count:2,matches:[{self:{tag:'DIV',role:'button',visible:true,html:'PRIVATE-HTML'},parents:[{tag:'PRIVATE-TAG',role:'PRIVATE-ROLE'}]}]}},fileInputs:1,images:1,dialogs:1}}));
  const report=run('--report');assert.equal(report.status,0,report.stdout+'\n'+report.stderr);
  assert.match(report.stdout,/native-diagnostic-inline-plus/);
  const copied=JSON.parse(report.stdout.slice(report.stdout.indexOf('{'),report.stdout.lastIndexOf('}')+1));
  assert.equal(copied.plusState,'hidden');
  assert.equal(copied.clearState,'slot-missing');
  assert.equal(copied.previewState,'saved-audience');
  assert.equal(copied.markerState,null);
  assert.doesNotMatch(report.stdout,/SECRET-ACCOUNT|PRIVATE-DRAFT|PRIVATE-HTML|PRIVATE-TAG|PRIVATE-ROLE|PRIVATE-MARKER/);
 }finally{await rm(local,{recursive:true,force:true});}
});
