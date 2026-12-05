// CI applies migrations to a copy of production before testing. Replaying a
// migration the copy already holds is not harmless: an older migration's
// CREATE OR REPLACE FUNCTION puts back definitions a later release replaced
// (for example the v10-only serving snapshot functions over v7's). Apply only
// what the copy lacks, the way the reviewed release applier does.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {migrationIdentity} from './apply-release-migrations.mjs';

// Owner-gated releases are installed by their own release workflow, outside
// the migration ledger. Each entry names an object only that migration creates.
export const OWNER_GATED_MARKERS=Object.freeze({
  '0090_v7_difficulty_quantiles.sql':'public.draft_run_v7_difficulty_cuts',
});

const nameOf=path=>{
  const match=/^migrations\/(\d{4}_[A-Za-z0-9_]+\.sql)$/.exec(path);
  if(!match)throw Error('Invalid migration path: '+path);
  return match[1];
};

// ledger: rows of {name,sha256,state}; installed: owner-gated migration names
// whose marker exists in the copy.
export function pendingMigrations(paths,{ledger=[],installed=[],ordered,identity=migrationIdentity}) {
  if(!Array.isArray(ordered))throw Error('Ordered migration manifest required');
  const applied=new Map();
  for(const row of ledger) {
    if(row.state!=='applied')continue;
    if(row.sha256!==identity(row.name))throw Error('Applied migration identity mismatch: '+row.name);
    applied.set(row.name,row);
  }
  let floor=-1;
  for(const name of installed) {
    const at=ordered.indexOf(name);
    if(at<0)throw Error('Unregistered owner-gated migration: '+name);
    floor=Math.max(floor,at);
  }
  return paths.filter(path=>{
    const name=nameOf(path),at=ordered.indexOf(name);
    if(at<0)throw Error('Unregistered migration: '+name);
    return !applied.has(name)&&at>floor;
  });
}

function psqlRows(databaseUrl,sql,exec) {
  const out=exec('psql',[databaseUrl,'-X','-At','-F','\t','-v','ON_ERROR_STOP=1','-c',sql],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
  return String(out).split('\n').filter(Boolean).map(line=>line.split('\t'));
}

export function readCopyState(databaseUrl,{exec=execFileSync,markers=OWNER_GATED_MARKERS}={}) {
  const [[hasLedger]]=psqlRows(databaseUrl,"SELECT to_regclass('public.pack1_applied_migrations') IS NOT NULL",exec);
  const ledger=hasLedger==='t'
    ?psqlRows(databaseUrl,'SELECT name,sha256,state FROM public.pack1_applied_migrations',exec).map(([name,sha256,state])=>({name,sha256,state}))
    :[];
  const installed=[];
  for(const [name,relation] of Object.entries(markers)) {
    if(!/^public\.[a-z0-9_]+$/.test(relation))throw Error('Invalid owner-gated marker: '+name);
    const [[present]]=psqlRows(databaseUrl,`SELECT to_regclass('${relation}') IS NOT NULL`,exec);
    if(present==='t')installed.push(name);
  }
  return {ledger,installed};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const databaseUrl=process.env.DATABASE_URL;
  if(!databaseUrl)throw Error('DATABASE_URL is required');
  const paths=fs.readFileSync(0,'utf8').split('\n').map(line=>line.trim()).filter(Boolean);
  const {ordered}=JSON.parse(fs.readFileSync('migrations/manifest.json','utf8'));
  const state=readCopyState(databaseUrl);
  const pending=pendingMigrations(paths,{...state,ordered});
  console.error(`Migrations already in this copy: ${paths.length-pending.length} of ${paths.length} planned (ledger ${state.ledger.length}, owner-gated releases ${state.installed.join(', ')||'none'}).`);
  for(const path of pending)console.log(path);
}
