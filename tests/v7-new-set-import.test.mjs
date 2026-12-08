// Issue #1728: a set with no stored puzzles, from the importer's v10 parents
// and the v7 new-set fit's score records, to an import the real loader accepts
// at the v7 identity. Synthetic set, drafts and cards only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import * as draftRun from '../draft-run.mjs';
import {v7SnapshotId} from '../scripts/v7-corpus.mjs';
import {newSetParents} from '../scripts/v7-new-set-parents.mjs';
import {run,rescoreNewSet,parentsText,loaderPuzzleId,verifyProvenance,newSetSnapshotId,BUNDLE_FORMAT} from '../scripts/v7-new-set-import.mjs';

const {V6_CORPUS_VERSION:V10,V6_CONTEXT_MODEL_VERSION:V6_MODEL,V7_CORPUS_VERSION:V11,V7_CONTEXT_MODEL_VERSION:V7_MODEL}=draftRun;
const SET='zzt',SNAP='5'.repeat(64);
const sha256=v=>createHash('sha256').update(v).digest('hex');
const gz=rows=>zlib.gzipSync(rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
const builder={run_id:'123',sha:'a'.repeat(40),ingestion_revision:'b'.repeat(64)};
const img=n=>'https://cards.example.invalid/'+n+'.jpg';

// Two qualified trophy drafts with picks 1-11 (pick 11 is outside the model's window), one rejected draft.
function parentImport() {
  const puzzles=[],ledger=[];
  for(const draft of ['draft-a','draft-b']) {
    const hash=sha256(`${SET}|${draft}`).slice(0,32),fingerprint=sha256('fp|'+draft);
    for(let pick=1;pick<=11;pick++) {
      const names=['Alpha','Bravo','Charlie','Delta','Echo'].map(n=>`${n} ${draft} ${pick}`);
      puzzles.push({puzzle_id:sha256(`${V10}|${SNAP}|${SET}|${draft}|${pick}`).slice(0,32),set_id:SET,source_snapshot_id:SNAP,
        source_draft_hash:hash,source_fingerprint:fingerprint,corpus_version:V10,model_version:V6_MODEL,
        source_evidence:'official_archive_trajectory',skill_evidence:'win_rate_bucket',player_rank_tier:null,pick_number:pick,
        historical_pick_id:'c1',prior_picks:Array.from({length:pick-1},(_,i)=>({id:'p'+i,name:`Prior ${draft} ${i}`,image_url:img('p'+i)})),
        candidates:names.map((name,i)=>({id:'c'+i,name,model_probability:[.4,.3,.15,.1,.05][i],image_url:img(name.replace(/ /g,'-'))})),
        event_match_wins:7,player_games_lower_bound:150,player_win_rate_bucket:.64});
    }
    ledger.push({draft_id:draft,source_draft_hash:hash,status:'included',qualified:true,puzzles:11,additional_puzzles:11,
      trajectory_limit:null,excluded_decisions:{},source_fingerprint:fingerprint,wins:7,losses:1,event_type:'PremierDraft'});
  }
  ledger.push({draft_id:'draft-c',status:'excluded',qualified:false,reason:'win_rate_unverified_or_below_cutoff',
    source_draft_hash:sha256(`${SET}|draft-c`).slice(0,32),wins:7,losses:2,event_type:'PremierDraft'});
  puzzles.sort((a,b)=>a.puzzle_id<b.puzzle_id?-1:1);
  const entry={id:SET,import_version:'all-premier-trophies-v1',corpus_version:V10,model_version:V6_MODEL,source_snapshot_id:SNAP,
    schema_version:'premier-modern-skill-buckets-v1',input_signature:'9'.repeat(64),source_event_type:'PremierDraft',
    source_archive:{url:'https://example.invalid/draft.csv.gz',sha256:'1'.repeat(64)},skill_source:{url:'https://example.invalid/game.csv.gz',sha256:'2'.repeat(64)},
    source_trophies:3,qualified_trophies:2,included_trophies:2,excluded_trophies:1,exclusion_reasons:{win_rate_unverified_or_below_cutoff:1},
    existing_puzzles_preserved:0,additional_puzzles:22,total_puzzles:22,training_drafts:40,training_cap:null,qualified_training_drafts:40,
    training_mode:'all-qualified',puzzle_file:'puzzles.jsonl.gz',ledger_file:'trophies.jsonl.gz'};
  return {entry,puzzles,ledger};
}
function scores(parents,tweak=(r,i)=>r) {
  return parents.map((p,i)=>{
    const q=[.5,.2,.15,.1,.05],trophy=1,lead=Math.max(...q);
    return tweak({puzzle_id:p.puzzle_id,parent_corpus_version:V10,mode:'PremierDraft',pick:p.pick_number,names:p.candidates.map(c=>c.name),
      trophy_index:trophy,probability:q,findability:q[trophy],candidates:q.length,
      grades:q.map((x,j)=>j===trophy?100:draftRun.mapBAward(x,lead,SET))},i);
  });
}
function fitFor(entry,parents,records,extra={}) {
  return {format:BUNDLE_FORMAT,set_id:SET,run_id:'456',parent_source_snapshot_id:entry.source_snapshot_id,
    parents_sha256:sha256(parentsText(parents)),scores_sha256:sha256(records.map(r=>JSON.stringify(r)).join('\n')+'\n'),
    selection:{rank:8,ridge:1},joint_config_sha256:'c'.repeat(64),bundle_sha256:'d'.repeat(64),...extra};
}
function writeBundle(dir,{entry,puzzles,ledger},records,fit) {
  fs.mkdirSync(path.join(dir,'import',SET),{recursive:true});fs.mkdirSync(path.join(dir,'scores'));
  const p=gz(puzzles),l=gz(ledger);
  fs.writeFileSync(path.join(dir,'import',SET,'puzzles.jsonl.gz'),p);fs.writeFileSync(path.join(dir,'import',SET,'trophies.jsonl.gz'),l);
  fs.writeFileSync(path.join(dir,'import',SET,'images.json'),'{}\n');
  fs.writeFileSync(path.join(dir,'import','catalog.json'),JSON.stringify({complete:true,errors:{},corpus_version:V10,requested_sets:[SET],
    sets:[{...entry,puzzle_file_sha256:sha256(p),ledger_file_sha256:sha256(l)}],builder:{run_id:'456',sha:'e'.repeat(40),ingestion_revision:'f'.repeat(64)}}));
  fs.writeFileSync(path.join(dir,'scores',SET+'.jsonl'),records.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const {bundle_sha256,...stored}=fit;
  fs.writeFileSync(path.join(dir,'fit.json'),JSON.stringify(stored));
}
const prepared=()=>{
  const data=parentImport(),{parents}=newSetParents({entry:data.entry,puzzles:data.puzzles,setId:SET});
  const records=scores(parents);
  return {data,parents,records,fit:fitFor(data.entry,parents,records)};
};
const loader=(dir)=>spawnSync(process.execPath,['scripts/load_all_trophies.mjs','unused',dir,'--validate-only'],{encoding:'utf8'});

test('parents keep the model window and require the v10/v6 parent identity', () => {
  const {data,parents}=prepared();
  assert.equal(parents.length,20);
  assert.ok(parents.every(p=>p.pick_number<=10));
  assert.throws(()=>newSetParents({entry:{...data.entry,corpus_version:V11},puzzles:data.puzzles,setId:SET}),/v10\/v6 parent/);
});

test('rescoring builds every parent at the v7 identity with loader ids and recounted accounting', () => {
  const {data,records,fit}=prepared();
  const out=rescoreNewSet({...data,records,grade,fit});
  const snap=newSetSnapshotId({parentSnapshotId:SNAP,parentsSha256:fit.parents_sha256,scoresSha256:fit.scores_sha256});
  assert.notEqual(snap,v7SnapshotId(V11,SNAP));   // never the migrated-set identity
  assert.equal(out.entry.corpus_version,V11);
  assert.equal(out.entry.model_version,V7_MODEL);
  assert.equal(out.entry.source_snapshot_id,snap);
  assert.equal(out.entry.total_puzzles,20);
  assert.equal(out.entry.additional_puzzles,20);
  assert.equal(out.entry.input_signature,data.entry.input_signature);   // the health gate requires the archive inputs
  assert.deepEqual(out.ledger.filter(d=>d.qualified).map(d=>[d.puzzles,d.additional_puzzles]),[[10,10],[10,10]]);
  for(const p of out.puzzles) {
    assert.ok(draftRun.validateDraftRunPuzzle(p,V11));
    const draft=out.ledger.find(d=>d.source_draft_hash===p.source_draft_hash).draft_id;
    assert.equal(p.puzzle_id,loaderPuzzleId(snap,SET,draft,p.pick_number));
    assert.equal(p.source_snapshot_id,snap);
    assert.deepEqual(p.candidates.map(c=>c.model_probability),[.5,.2,.15,.1,.05]);
    assert.equal(p.source_corpus_version,V10);
  }
  assert.deepEqual(out.puzzles.map(p=>p.puzzle_id),[...out.puzzles.map(p=>p.puzzle_id)].sort());
  assert.equal(verifyProvenance(out.entry).parents_sha256,fit.parents_sha256);
  // Run and seal metadata are transport evidence, never part of the stored manifest.
  assert.ok(!('fit_run_id' in out.entry.v7_new_set)&&!('fit_bundle_sha256' in out.entry.v7_new_set));
  assert.deepEqual(out.transport,{format:'v7-new-set-transport-1',set_id:SET,source_snapshot_id:snap,fit_run_id:'456',fit_bundle_sha256:'d'.repeat(64)});
});

test('a repeat fit reproduces the same immutable snapshot; different scores get their own', () => {
  const {data,parents,records,fit}=prepared();
  const first=rescoreNewSet({...data,records,grade,fit});
  const again=rescoreNewSet({...data,records,grade,fit:{...fit,run_id:'789',bundle_sha256:'a'.repeat(64)}});
  assert.deepEqual(again.entry,first.entry);
  assert.deepEqual(again.puzzles,first.puzzles);
  assert.notDeepEqual(again.transport,first.transport);
  const q=[.45,.25,.15,.1,.05];
  const other=scores(parents,(r,i)=>i?r:{...r,probability:q,findability:q[1],grades:q.map((x,j)=>j===1?100:draftRun.mapBAward(x,.45,SET))});
  const changed=rescoreNewSet({...data,records:other,grade,fit:fitFor(data.entry,parents,other)});
  assert.notEqual(changed.entry.source_snapshot_id,first.entry.source_snapshot_id);
  assert.equal(new Set([...changed.puzzles,...first.puzzles].map(p=>p.puzzle_id)).size,changed.puzzles.length+first.puzzles.length);
});

test('rescoring refuses other parents, missing or changed scores, and grades the server does not reproduce', () => {
  const {data,parents,records,fit}=prepared();
  const bad=[
    {fit:{...fit,parents_sha256:'0'.repeat(64)}},
    {fit:{...fit,set_id:'other'}},
    {records:records.slice(1)},
    {records:scores(parents,(r,i)=>i?r:{...r,grades:r.grades.map((g,j)=>j===0?g-1:g)})},
    {records:scores(parents,(r,i)=>i?r:{...r,names:[...r.names].reverse()})},
  ];
  for(const change of bad)assert.throws(()=>rescoreNewSet({...data,records,grade,fit,...change}));
});

test('end to end: the bundle becomes an import the real loader validates; provenance is required', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-new-set-'));
  try {
    const {data,records,fit}=prepared(),bundle=path.join(dir,'bundle'),out=path.join(dir,'out');
    writeBundle(bundle,data,records,fit);
    const summary=await run(bundle,out,builder,{bundleSha256:fit.bundle_sha256});
    assert.equal(summary.built,20);
    const catalog=JSON.parse(fs.readFileSync(path.join(out,'catalog.json'),'utf8'));
    assert.deepEqual(catalog.builder,builder);
    assert.equal(catalog.v7_new_set_transport.fit_bundle_sha256,fit.bundle_sha256);
    assert.equal(catalog.corpus_version,V11);
    assert.ok(fs.existsSync(path.join(out,SET,'images.json')));
    const ok=loader(out);
    assert.equal(ok.status,0,ok.stderr);
    assert.match(ok.stdout,new RegExp(`${SET} 20 additional decisions validated`));
    // Without the v7 new-set provenance the loader refuses a v7 import.
    const {v7_new_set,...bare}=catalog.sets[0];
    fs.writeFileSync(path.join(out,'catalog.json'),JSON.stringify({...catalog,sets:[bare]}));
    const refused=loader(out);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/no verified v7 new-set provenance/);
    // Nor without its transport evidence.
    const {v7_new_set_transport,...untransported}=catalog;
    fs.writeFileSync(path.join(out,'catalog.json'),JSON.stringify(untransported));
    const untraced=loader(out);
    assert.notEqual(untraced.status,0);
    assert.match(untraced.stderr,/no fit transport evidence/);
    // Score records that differ from the fit are refused before anything is written.
    fs.appendFileSync(path.join(bundle,'scores',SET+'.jsonl'),'\n');
    await assert.rejects(run(bundle,path.join(dir,'out2'),builder,{bundleSha256:fit.bundle_sha256}),/differ from the fit/);
    await assert.rejects(run(bundle,path.join(dir,'out3'),builder,{}),/bundle digest/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('the loader still refuses v10 parent imports while v7 is served', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-new-set-'));
  try {
    const {data}=prepared();
    writeBundle(dir,data,[],{});
    const r=loader(path.join(dir,'import'));
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/rescore them with the v7 new-set build/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('parity: a rebuild from the file path must equal every live v7 payload exactly', async () => {
  const {compareSet}=await import('../scripts/v7-new-set-parity.mjs');
  const {buildV7Corpus}=await import('../scripts/v7-corpus.mjs');
  const {parents,records}=prepared();
  const build=recs=>buildV7Corpus({version:V11,modelVersion:V7_MODEL,parentVersion:V10,components:{},parents,records:recs,grade})[0].puzzles;
  const live=build(records);
  assert.equal(compareSet({parents,records,live,grade}).pass,true);
  const changed=live.map((p,i)=>i?p:{...p,interesting:!p.interesting});
  const r=compareSet({parents,records,live:changed,grade});
  assert.equal(r.pass,false);assert.equal(r.payload_differs,1);assert.equal(r.probability_differs,0);
  assert.equal(compareSet({parents,records,live:live.slice(1),grade}).missing_live,1);
  assert.equal(compareSet({parents,records,live:[],grade}).pass,false);
});

test('a failed load followed by a same-fit retry resumes only into the exact persisted snapshot', async () => {
  const {resumeDecision}=await import('../scripts/v7-new-set-resume.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v7-new-set-'));
  try {
    const built=async(name,records,fit)=>{
      const {data}=prepared(),bundle=path.join(dir,name+'-bundle'),out=path.join(dir,name);
      writeBundle(bundle,data,records,fit);
      await run(bundle,out,builder,{bundleSha256:fit.bundle_sha256});
      return JSON.parse(fs.readFileSync(path.join(out,'catalog.json'),'utf8'));
    };
    const {parents,records,fit}=prepared();
    const first=await built('first',records,fit);
    // What load_all_trophies.mjs inserted before the interrupted batches (jsonb reorders keys).
    const entry=first.sets[0];
    const reordered=Object.fromEntries(Object.entries(entry).reverse());
    const stored={source_snapshot_id:entry.source_snapshot_id,set_id:entry.id,corpus_version:V11,lifecycle_status:'Blocked',
      manifest:{full_import:{...reordered,seconds:entry.seconds+99}}};
    // The retry is a new fit run and a fresh seal of the same scores.
    const retry=await built('retry',records,{...fit,run_id:'789',bundle_sha256:'a'.repeat(64)});
    assert.equal(retry.sets[0].source_snapshot_id,entry.source_snapshot_id);
    assert.deepEqual(resumeDecision(retry,stored),{resume:true,set_id:SET,source_snapshot_id:entry.source_snapshot_id,lifecycle_status:'Blocked'});
    assert.equal(resumeDecision(retry,{...stored,lifecycle_status:'Candidate'}).resume,true);
    // Anything else is refused.
    assert.equal(resumeDecision(retry,undefined).resume,false);
    for(const status of ['Live','Retired','Paused'])assert.equal(resumeDecision(retry,{...stored,lifecycle_status:status}).resume,false);
    assert.equal(resumeDecision(retry,{...stored,set_id:'other'}).resume,false);
    assert.equal(resumeDecision(retry,{...stored,manifest:{full_import:{...entry,total_puzzles:entry.total_puzzles+1}}}).resume,false);
    const q=[.45,.25,.15,.1,.05];
    const other=scores(parents,(r,i)=>i?r:{...r,probability:q,findability:q[1],grades:q.map((x,j)=>j===1?100:draftRun.mapBAward(x,.45,SET))});
    const changed=await built('changed',other,fitFor(prepared().data.entry,parents,other));
    assert.equal(resumeDecision(changed,stored).resume,false);
    assert.throws(()=>resumeDecision({...retry,v7_new_set_transport:undefined},stored),/transport evidence/);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
