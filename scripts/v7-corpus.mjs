// Issue #1863, v7 release step 4: build the v7 corpus from the shipped-refit
// per-puzzle scores, and declare it current in a generated rollout commit.
//
// Option A (owner): stored values are J's plain (tempered) probabilities; only
// the server's v4 rule (Map B) changes how they score. A v7 puzzle is a stored
// v10 puzzle with each candidate's model_probability replaced by the sealed
// score record's value, under its v7 corpus version and a derived puzzle id.
// Premier puzzles move from the v10 parent to the v7 parent; every Live v6
// Traditional component moves to its v7 component (corpus-components.mjs
// V7_COMPONENT_CARRY) on the same window, under the v7 parent. Nothing else in
// a payload changes. Names come from model-versions.json (v7).
//
//   export-parents CONNECTION OUT.jsonl     read-only SELECT of the stored v10 serving membership
//   build --parents P.jsonl --scores DIR --out DIR [--max-unscored N] [--max-not-carried N]
//   declare                                 rewrite draft-run.mjs and serving-quality.mjs
//   self-test
//
// Real runs keep --max-unscored and --max-not-carried at 0 (the defaults).
// Puzzle-level files name stored puzzles: they are written mode 0600 and only
// leave a job sealed (v7-corpus-scores-seal.mjs). Printed output and the
// catalog are counts and digests only.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import modelVersions from '../model-versions.json' with {type:'json'};
import {V7_COMPONENT_CARRY} from '../corpus-components.mjs';
import selectionPolicy from '../data/selection-policy.json' with {type:'json'};

export const SCORE_FORMAT_VERSION='v7-corpus-scores-1';
export const CANDIDATE_FORMAT_VERSION='v7-corpus-candidate-2';
export const V7_RELEASE=Object.freeze({
  parentVersion:modelVersions.v6.corpus_version,
  version:modelVersions.v7.corpus_version,
  modelVersion:modelVersions.v7.model_version,
  components:V7_COMPONENT_CARRY,
});
const VERSION_PATTERN=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sha256=value=>createHash('sha256').update(value).digest('hex');

export function v7PuzzleId(version,parentId) {return sha256(`${version}|${parentId}`).slice(0,32);}
export function v7SnapshotId(version,parentSnapshotId) {return sha256(`${version}|${parentSnapshotId}`);}
export const partFile=part=>`${part.set_id}.${part.corpus_version}.jsonl`;

// Pure build. `grade(puzzle, candidateId)` must be the server's scoring for the
// new corpus (draft-run.mjs v4 profile with every v7 version listed); every
// precomputed grade must be reproduced exactly. Output parts are one per set
// and target corpus version (the v7 parent, or one v7 component).
export function buildV7Corpus({version,modelVersion,parentVersion,components={},parents,records,grade,maxUnscored=0,maxNotCarried=0}) {
  const names=[version,modelVersion,parentVersion,...Object.keys(components),...Object.values(components)];
  if(names.some(v=>!VERSION_PATTERN.test(v||'')))throw Error('Every version must be a lowercase hyphenated name.');
  if(version===parentVersion||Object.entries(components).some(([from,to])=>from===to||to===version||from===parentVersion))
    throw Error('The v7 corpus and components need new versions.');
  if(typeof grade!=='function')throw Error('A server grade function is required.');
  const byId=new Map();
  for(const record of records) {
    if(byId.has(record.puzzle_id))throw Error('A puzzle has two score records.');
    byId.set(record.puzzle_id,record);
  }
  const parts=new Map(),seen=new Set();
  const counts=()=>({parents:0,built:0,unscored:0,cards:0,grade_mismatches:0,below_findability_12:0,under_four_candidates:0});
  for(const parent of parents) {
    const source=parent.corpus_version,component=source!==parentVersion;
    const target=component?components[source]:version;
    if(!target)throw Error('A stored puzzle is neither from the parent corpus nor from a carried component.');
    if(component&&(parent.parent_corpus_version!==parentVersion||parent.source_event_type!=='TradDraft'))
      throw Error('A component puzzle does not belong to the parent corpus.');
    if(seen.has(parent.puzzle_id))throw Error('A parent puzzle appears twice.');
    seen.add(parent.puzzle_id);
    const key=`${target}\u0000${parent.set_id}`;
    const part=parts.get(key)||{set_id:parent.set_id,kind:component?'component':'parent',corpus_version:target,
      source_corpus_version:source,counts:counts(),puzzles:[]};
    parts.set(key,part);
    part.counts.parents++;
    const record=byId.get(parent.puzzle_id);
    if(!record){part.counts.unscored++;continue;}
    const cardNames=parent.candidates.map(c=>c.name),trophy=parent.candidates.findIndex(c=>c.id===parent.historical_pick_id);
    if(record.parent_corpus_version!==source||JSON.stringify(record.names)!==JSON.stringify(cardNames)||record.trophy_index!==trophy
      ||Number(record.pick)!==Number(parent.pick_number))
      throw Error('A score record does not match its stored parent.');
    const p=record.probability;
    if(!Array.isArray(p)||p.length!==cardNames.length||!Array.isArray(record.grades)||record.grades.length!==cardNames.length
      ||p.some(x=>typeof x!=='number'||!Number.isFinite(x)||x<0||x>1)||Math.abs(p.reduce((a,b)=>a+b,0)-1)>1e-4||!(Math.max(...p)>0))
      throw Error('Invalid stored probabilities in a score record.');
    if(record.findability!==p[trophy])throw Error('Findability is not the trophy probability.');
    const puzzle={...parent,puzzle_id:v7PuzzleId(target,parent.puzzle_id),corpus_version:target,model_version:modelVersion,
      source_puzzle_id:parent.puzzle_id,source_corpus_version:source,
      ...(component?{parent_corpus_version:version}:{}),
      candidates:parent.candidates.map((card,i)=>({...card,model_probability:p[i]}))};
    if(parent.source_snapshot_id)puzzle.source_snapshot_id=v7SnapshotId(target,parent.source_snapshot_id);
    for(const [i,card] of puzzle.candidates.entries()) {
      part.counts.cards++;
      if(grade(puzzle,card.id)!==record.grades[i])part.counts.grade_mismatches++;
    }
    if(p[trophy]<.12)part.counts.below_findability_12++;
    if(cardNames.length<4)part.counts.under_four_candidates++;
    part.counts.built++;
    part.puzzles.push(puzzle);
  }
  if(seen.size!==parents.length)throw Error('Parent accounting mismatch.');
  // Records for stored puzzles outside the exported serving membership are
  // counted. Real runs allow none: membership drift fails the build.
  const notCarried=[...byId.keys()].filter(id=>!seen.has(id)).length;
  if(notCarried>maxNotCarried)throw Error(`${notCarried} score records have no exported parent (allowed ${maxNotCarried}).`);
  const all=[...parts.values()];
  const mismatches=all.reduce((n,part)=>n+part.counts.grade_mismatches,0),unscored=all.reduce((n,part)=>n+part.counts.unscored,0);
  if(mismatches)throw Error(`${mismatches} grades differ from the server rule.`);
  if(unscored>maxUnscored)throw Error(`${unscored} stored parents have no score record (allowed ${maxUnscored}).`);
  for(const part of all)part.puzzles.sort((a,b)=>a.puzzle_id<b.puzzle_id?-1:1);
  const result=all.sort((a,b)=>a.kind.localeCompare(b.kind)||a.corpus_version.localeCompare(b.corpus_version)||a.set_id.localeCompare(b.set_id));
  result.notCarried=notCarried;
  return result;
}

export function candidateCatalog({version,modelVersion,parentVersion,components,parts,files}) {
  return {format_version:CANDIDATE_FORMAT_VERSION,corpus_version:version,model_version:modelVersion,parent_corpus_version:parentVersion,
    components,scoring_profile:'trophy-consensus-v4',score_records_not_carried:parts.notCarried||0,
    parts:parts.map(part=>{const file=files.get(partFile(part));return {set_id:part.set_id,kind:part.kind,corpus_version:part.corpus_version,
      source_corpus_version:part.source_corpus_version,...part.counts,file:partFile(part),sha256:file.sha256};})};
}

// The generated rollout commit's only source edits. Each pattern must match
// exactly once, and the result is read back. The Map B list names the v7
// parent and every v7 component (component puzzles carry their own version)
// through the v7 constants, so no corpus-version literal is copied
// (tests/test_all_trophies.py refuses copies).
export const MAP_B_DECLARATION='V7_CORPUS_VERSION,...Object.values(V7_COMPONENT_CARRY)';
export function declareV7(texts,{version=V7_RELEASE.version}={}) {
  if(!VERSION_PATTERN.test(version||''))throw Error('Invalid corpus version.');
  if(!/export const V7_CORPUS_VERSION = /.test(texts['draft-run.mjs'])||!/import \{[^}]*\bV7_COMPONENT_CARRY\b[^}]*\} from '\.\/corpus-components\.mjs'/.test(texts['draft-run.mjs']))
    throw Error('draft-run.mjs does not define the v7 constants.');
  const list=MAP_B_DECLARATION;
  const edits=[
    ['draft-run.mjs',/(export const DRAFT_RUN_CORPUS_VERSION = )'[^']+'/,`$1'${version}'`],
    ['draft-run.mjs',/(export const DRAFT_RUN_SCORING_VERSION = )'[^']+'/,"$1'trophy-consensus-v4'"],
    ['draft-run.mjs',/(export const DRAFT_RUN_MAP_B_CORPORA=Object\.freeze\()\[[^\]]*\](\);)/,`$1[${list}]$2`],
    ['serving-quality.mjs',/(export const SERVING_POLICY_VERSION = )'[^']+'/,"$1'trophy-findability-12-v1'"],
  ];
  const out={...texts};
  for(const [file,pattern,replacement] of edits) {
    const matches=out[file].match(new RegExp(pattern.source,'g'))||[];
    if(matches.length!==1)throw Error(`${file}: expected one ${pattern.source}`);
    out[file]=out[file].replace(pattern,replacement);
  }
  if(!out['draft-run.mjs'].includes(`DRAFT_RUN_MAP_B_CORPORA=Object.freeze([${list}])`))throw Error('Declaration did not read back.');
  return out;
}

async function* jsonLines(file) {
  const lines=readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity});
  for await(const line of lines)if(line.trim())yield JSON.parse(line);
}
async function readAll(file) {const rows=[];for await(const row of jsonLines(file))rows.push(row);return rows;}
function writePrivate(file,text) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,text,{mode:0o600});fs.chmodSync(file,0o600);
}
function args(argv) {
  const out={};
  for(let i=0;i<argv.length;i++)if(argv[i].startsWith('--'))out[argv[i].slice(2)]=argv[++i];
  return out;
}

// The shadow's exact membership (pool_aware_v7_joint_production.where_clause):
// the v10 serving membership, Live components included, pack one, without
// removed picks or excluded sources. Read-only: one bounded SELECT per page.
// J's pick window, which is also the selection policy's max pick (2026-12-01
// protocol rule): the shipped refit never scores a stored puzzle beyond it, and
// no run serves one, so the v7 corpus does not carry it. Every puzzle inside
// the window still needs its score record (--max-unscored 0).
export function modelPickWindowSql(policy=selectionPolicy) {
  const cube=Number(policy.max_pick?.['powered-cube']),mixed=Number(policy.max_pick?.mixed);
  if(!Number.isInteger(cube)||!Number.isInteger(mixed))throw Error('The selection policy has no max pick.');
  return `p.pick_number<=CASE WHEN p.set_id='powered-cube' THEN ${cube} ELSE ${mixed} END`;
}
export function exportParentsSql(membership) {
  return `SELECT p.puzzle_id,p.payload FROM draft_run_verified_puzzles p
    WHERE (${membership}) AND p.pack_number=1 AND ${modelPickWindowSql()}
      AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
        WHERE m.puzzle_id=p.puzzle_id AND q.removed)
      AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id
        AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
      AND p.puzzle_id>$2 ORDER BY p.puzzle_id LIMIT 5000`;
}
async function exportParents(connection,output) {
  const {corpusDatabase}=await import('./neon-corpus-db.mjs');
  const {corpusMembership}=await import('../worker/corpus-components.mjs');
  const query=corpusDatabase(connection),parentVersion=V7_RELEASE.parentVersion,sql=exportParentsSql(corpusMembership({serving:true}));
  // Written page by page: the whole membership is larger than one string can hold.
  let after='';const counts={};
  fs.mkdirSync(path.dirname(output),{recursive:true});
  const partial=`${output}.partial`,fd=fs.openSync(partial,'w',0o600);
  try {
    for(;;) {
      const rows=(await query(sql,[parentVersion,after])).rows;
      if(!rows.length)break;
      let page='';
      for(const row of rows) {
        const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;
        if(payload.puzzle_id!==row.puzzle_id)throw Error('Stored payload identity mismatch.');
        counts[payload.corpus_version]=(counts[payload.corpus_version]||0)+1;
        page+=JSON.stringify(payload)+'\n';
      }
      fs.writeSync(fd,page);
      after=rows.at(-1).puzzle_id;
    }
  } catch(error) {fs.closeSync(fd);fs.rmSync(partial,{force:true});throw error;}
  fs.closeSync(fd);fs.chmodSync(partial,0o600);fs.renameSync(partial,output);
  console.log(JSON.stringify({parent_corpus_version:parentVersion,parents_by_version:counts}));
}

async function build(options) {
  const draftRun=await import('../draft-run.mjs');
  const release=V7_RELEASE,targets=[release.version,...Object.values(release.components)];
  for(const [key,value] of [['version',release.version],['model-version',release.modelVersion]])
    if(options[key]&&options[key]!==value)throw Error(`--${key} differs from model-versions.json v7.`);
  if(targets.some(v=>!draftRun.DRAFT_RUN_MAP_B_CORPORA.includes(v)))
    throw Error('Run `declare` first: the server rule must list every v7 version before grades can be checked.');
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  const parents=await readAll(options.parents);
  const records=[];
  for(const file of fs.readdirSync(options.scores).filter(f=>f.endsWith('.jsonl')).sort())
    for await(const record of jsonLines(path.join(options.scores,file)))records.push(record);
  const parts=buildV7Corpus({...release,parents,records,grade,
    maxUnscored:Number(options['max-unscored']||0),maxNotCarried:Number(options['max-not-carried']||0)});
  const files=new Map();
  for(const part of parts) {
    if(!/^[a-z0-9-]+$/.test(part.set_id))throw Error('Unsafe set id.');
    const text=part.puzzles.map(p=>JSON.stringify(p)).join('\n')+(part.puzzles.length?'\n':'');
    writePrivate(path.join(options.out,partFile(part)),text);
    files.set(partFile(part),{sha256:sha256(text)});
  }
  const catalog=candidateCatalog({...release,parts,files});
  fs.writeFileSync(path.join(options.out,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
  const sum=(kind,key)=>catalog.parts.filter(p=>p.kind===kind).reduce((n,p)=>n+p[key],0);
  console.log(JSON.stringify({corpus_version:catalog.corpus_version,parts:catalog.parts.length,
    premier_built:sum('parent','built'),traditional_built:sum('component','built'),
    unscored:sum('parent','unscored')+sum('component','unscored'),not_carried:catalog.score_records_not_carried,grade_mismatches:0}));
}

function selfTest() {
  const parent=(id,set,probs,extra={})=>({puzzle_id:id,set_id:set,corpus_version:'v10',pick_number:2,historical_pick_id:'b',
    source_snapshot_id:'s'.repeat(64),candidates:probs.map((p,i)=>({id:'abcdef'[i],name:'Card '+'ABCDEF'[i],model_probability:p})),...extra});
  const grade=(puzzle,id)=>id===puzzle.historical_pick_id?100:Math.round(95*puzzle.candidates.find(c=>c.id===id).model_probability/Math.max(...puzzle.candidates.map(c=>c.model_probability)));
  const record=(p,q)=>({puzzle_id:p.puzzle_id,parent_corpus_version:p.corpus_version,pick:2,names:p.candidates.map(c=>c.name),trophy_index:1,probability:q,
    findability:q[1],grades:q.map((x,i)=>i===1?100:Math.round(95*x/Math.max(...q)))});
  const parents=[parent('p1','ktk',[.4,.3,.2,.1]),parent('p2','ktk',[.25,.25,.25,.25],
    {corpus_version:'trad-v6',parent_corpus_version:'v10',source_event_type:'TradDraft',source_snapshot_id:undefined})];
  const records=[record(parents[0],[.5,.3,.15,.05]),record(parents[1],[.1,.6,.2,.1])];
  const base={version:'v7-test',modelVersion:'j-test',parentVersion:'v10',components:{'trad-v6':'trad-v7'},parents,records,grade};
  const parts=buildV7Corpus(base);
  if(parts.length!==2||parts[1].kind!=='parent'||parts[0].corpus_version!=='trad-v7'||parts[0].puzzles[0].parent_corpus_version!=='v7-test')throw Error('build');
  for(const bad of [{records:[records[0]]},{records:[...records,{...records[0],puzzle_id:'x'}]},{components:{}},
    {records:[{...records[0],names:['Card A','Card B','Card C','Card E']},records[1]]},
    {grade:(p,id)=>grade(p,id)+1}])
    {let ok=false;try{buildV7Corpus({...base,...bad});}catch{ok=true;}if(!ok)throw Error('accepted bad input');}
  console.log('self-test ok');
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [action,...rest]=process.argv.slice(2);
  if(action==='self-test')selfTest();
  else if(action==='export-parents') {
    const [connection,output]=rest;
    if(!connection||!output)throw Error('Expected export-parents CONNECTION OUT.jsonl');
    await exportParents(connection,output);
  } else if(action==='build') {
    const options=args(rest);
    for(const key of ['parents','scores','out'])if(!options[key])throw Error('Missing --'+key);
    await build(options);
  } else if(action==='declare') {
    const files=['draft-run.mjs','serving-quality.mjs'];
    const texts=Object.fromEntries(files.map(f=>[f,fs.readFileSync(f,'utf8')]));
    const out=declareV7(texts);
    for(const f of files)fs.writeFileSync(f,out[f]);
    console.log(JSON.stringify({declared:[V7_RELEASE.version,...Object.values(V7_RELEASE.components)]}));
  } else throw Error('Expected export-parents, build, declare or self-test.');
}
