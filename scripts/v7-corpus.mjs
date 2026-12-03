// Issue #1863, v7 release step 4: build the v7 corpus from the shipped-refit
// per-puzzle scores, and declare it current in a generated rollout commit.
//
// Option A (owner): stored values are J's plain (tempered) probabilities; only
// the server's v4 rule (Map B) changes how they score. A v7 puzzle is its v10
// parent with each candidate's model_probability replaced by the sealed score
// record's value, under a new corpus version and a derived puzzle id. Nothing
// else in the payload changes.
//
//   export-parents CONNECTION PARENT_VERSION OUT.jsonl     read-only SELECT of stored parents
//   build --version V --model-version M --parents P.jsonl --scores DIR --out DIR [--max-unscored N] [--max-not-carried N]
//   declare --version V                                    rewrite draft-run.mjs and serving-quality.mjs
//   self-test
//
// Puzzle-level files name stored puzzles: they are written mode 0600 and only
// leave a job sealed (v7-corpus-scores-seal.mjs). Printed output and the
// catalog are counts and digests only.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

export const SCORE_FORMAT_VERSION='v7-corpus-scores-1';
export const CANDIDATE_FORMAT_VERSION='v7-corpus-candidate-1';
const VERSION_PATTERN=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sha256=value=>createHash('sha256').update(value).digest('hex');

export function v7PuzzleId(version,parentId) {return sha256(`${version}|${parentId}`).slice(0,32);}
export function v7SnapshotId(version,parentSnapshotId) {return sha256(`${version}|${parentSnapshotId}`);}

// Pure build. `grade(puzzle, candidateId)` must be the server's scoring for the
// new corpus (draft-run.mjs v4 profile with the version listed); every
// precomputed grade must be reproduced exactly.
export function buildV7Corpus({version,modelVersion,parentVersion,parents,records,grade,maxUnscored=0,maxNotCarried=0}) {
  if(!VERSION_PATTERN.test(version||'')||!VERSION_PATTERN.test(modelVersion||'')||!VERSION_PATTERN.test(parentVersion||''))
    throw Error('Version, model version and parent version must be lowercase hyphenated names.');
  if(version===parentVersion)throw Error('The v7 corpus needs a new version.');
  if(typeof grade!=='function')throw Error('A server grade function is required.');
  const byId=new Map();
  for(const record of records) {
    if(byId.has(record.puzzle_id))throw Error('A puzzle has two score records.');
    byId.set(record.puzzle_id,record);
  }
  const sets=new Map(),seen=new Set();
  const counts=()=>({parents:0,built:0,unscored:0,cards:0,grade_mismatches:0,below_findability_12:0,under_four_candidates:0});
  for(const parent of parents) {
    if(parent.corpus_version!==parentVersion)throw Error('A parent puzzle is not from the parent corpus.');
    if(seen.has(parent.puzzle_id))throw Error('A parent puzzle appears twice.');
    seen.add(parent.puzzle_id);
    const set=sets.get(parent.set_id)||{counts:counts(),puzzles:[]};sets.set(parent.set_id,set);
    set.counts.parents++;
    const record=byId.get(parent.puzzle_id);
    if(!record){set.counts.unscored++;continue;}
    const names=parent.candidates.map(c=>c.name),trophy=parent.candidates.findIndex(c=>c.id===parent.historical_pick_id);
    if(record.parent_corpus_version!==parentVersion||JSON.stringify(record.names)!==JSON.stringify(names)||record.trophy_index!==trophy
      ||Number(record.pick)!==Number(parent.pick_number))
      throw Error('A score record does not match its stored parent.');
    const p=record.probability;
    if(!Array.isArray(p)||p.length!==names.length||!Array.isArray(record.grades)||record.grades.length!==names.length
      ||p.some(x=>typeof x!=='number'||!Number.isFinite(x)||x<0||x>1)||Math.abs(p.reduce((a,b)=>a+b,0)-1)>1e-4||!(Math.max(...p)>0))
      throw Error('Invalid stored probabilities in a score record.');
    if(record.findability!==p[trophy])throw Error('Findability is not the trophy probability.');
    const puzzle={...parent,puzzle_id:v7PuzzleId(version,parent.puzzle_id),corpus_version:version,model_version:modelVersion,
      source_puzzle_id:parent.puzzle_id,source_corpus_version:parentVersion,
      candidates:parent.candidates.map((card,i)=>({...card,model_probability:p[i]}))};
    if(parent.source_snapshot_id)puzzle.source_snapshot_id=v7SnapshotId(version,parent.source_snapshot_id);
    for(const [i,card] of puzzle.candidates.entries()) {
      set.counts.cards++;
      if(grade(puzzle,card.id)!==record.grades[i])set.counts.grade_mismatches++;
    }
    if(p[trophy]<.12)set.counts.below_findability_12++;
    if(names.length<4)set.counts.under_four_candidates++;
    set.counts.built++;
    set.puzzles.push(puzzle);
  }
  if(seen.size!==parents.length)throw Error('Parent accounting mismatch.');
  // Records for stored puzzles outside the exported parents (older snapshots,
  // Traditional components) are not carried; they are counted, not built.
  const notCarried=[...byId.keys()].filter(id=>!seen.has(id)).length;
  if(notCarried>maxNotCarried)throw Error(`${notCarried} score records have no exported parent (allowed ${maxNotCarried}).`);
  const total=[...sets.values()].reduce((sum,set)=>({unscored:sum.unscored+set.counts.unscored,mismatches:sum.mismatches+set.counts.grade_mismatches}),{unscored:0,mismatches:0});
  if(total.mismatches)throw Error(`${total.mismatches} grades differ from the server rule.`);
  if(total.unscored>maxUnscored)throw Error(`${total.unscored} stored parents have no score record (allowed ${maxUnscored}).`);
  for(const set of sets.values())set.puzzles.sort((a,b)=>a.puzzle_id<b.puzzle_id?-1:1);
  const result=new Map([...sets].sort(([a],[b])=>a.localeCompare(b)));
  result.notCarried=notCarried;
  return result;
}

export function candidateCatalog({version,modelVersion,parentVersion,sets,files}) {
  return {format_version:CANDIDATE_FORMAT_VERSION,corpus_version:version,model_version:modelVersion,parent_corpus_version:parentVersion,
    scoring_profile:'trophy-consensus-v4',score_records_not_carried:sets.notCarried||0,
    sets:[...sets].map(([id,set])=>({id,...set.counts,file:files.get(id).file,sha256:files.get(id).sha256}))};
}

// The generated rollout commit's only source edits. Each pattern must match
// exactly once, and the result is read back.
export function declareV7(texts,version) {
  if(!VERSION_PATTERN.test(version||''))throw Error('Invalid corpus version.');
  const edits=[
    ['draft-run.mjs',/(export const DRAFT_RUN_CORPUS_VERSION = )'[^']+'/,`$1'${version}'`],
    ['draft-run.mjs',/(export const DRAFT_RUN_SCORING_VERSION = )'[^']+'/,"$1'trophy-consensus-v4'"],
    ['draft-run.mjs',/(export const DRAFT_RUN_MAP_B_CORPORA=Object\.freeze\()\[[^\]]*\](\);)/,`$1['${version}']$2`],
    ['serving-quality.mjs',/(export const SERVING_POLICY_VERSION = )'[^']+'/,"$1'trophy-findability-12-v1'"],
  ];
  const out={...texts};
  for(const [file,pattern,replacement] of edits) {
    const matches=out[file].match(new RegExp(pattern.source,'g'))||[];
    if(matches.length!==1)throw Error(`${file}: expected one ${pattern.source}`);
    out[file]=out[file].replace(pattern,replacement);
  }
  if(!out['draft-run.mjs'].includes(`DRAFT_RUN_MAP_B_CORPORA=Object.freeze(['${version}'])`))throw Error('Declaration did not read back.');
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

async function exportParents(connection,parentVersion,output) {
  const {corpusDatabase}=await import('./neon-corpus-db.mjs');
  const query=corpusDatabase(connection);
  let after='',count=0,text='';
  for(;;) {
    // Read-only: one SELECT per page, ordered and bounded.
    // Only what each set serves now: puzzles of its active first-class parent snapshot.
    const rows=(await query(`SELECT p.puzzle_id,p.payload FROM draft_run_verified_puzzles p
      JOIN draft_run_environment_policy e ON e.set_id=p.set_id AND e.active_snapshot_id=p.source_snapshot_id
      WHERE p.corpus_version=$1 AND p.puzzle_id>$2 ORDER BY p.puzzle_id LIMIT 5000`,[parentVersion,after])).rows;
    if(!rows.length)break;
    for(const row of rows) {
      const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;
      if(payload.puzzle_id!==row.puzzle_id||payload.corpus_version!==parentVersion)throw Error('Stored payload identity mismatch.');
      text+=JSON.stringify(payload)+'\n';count++;
    }
    after=rows.at(-1).puzzle_id;
  }
  writePrivate(output,text);
  console.log(JSON.stringify({parent_corpus_version:parentVersion,parents:count}));
}

async function build(options) {
  const draftRun=await import('../draft-run.mjs');
  if(!draftRun.DRAFT_RUN_MAP_B_CORPORA.includes(options.version))
    throw Error('Run `declare` first: the server rule must list the version before grades can be checked.');
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  const parents=await readAll(options.parents);
  const records=[];
  for(const file of fs.readdirSync(options.scores).filter(f=>f.endsWith('.jsonl')).sort())
    for await(const record of jsonLines(path.join(options.scores,file)))records.push(record);
  const parentVersion=options['parent-version']||draftRun.V6_CORPUS_VERSION;
  const sets=buildV7Corpus({version:options.version,modelVersion:options['model-version'],parentVersion,parents,records,grade,
    maxUnscored:Number(options['max-unscored']||0),maxNotCarried:Number(options['max-not-carried']||0)});
  const files=new Map();
  for(const [id,set] of sets) {
    if(!/^[a-z0-9-]+$/.test(id))throw Error('Unsafe set id.');
    const text=set.puzzles.map(p=>JSON.stringify(p)).join('\n')+(set.puzzles.length?'\n':'');
    writePrivate(path.join(options.out,id+'.jsonl'),text);
    files.set(id,{file:id+'.jsonl',sha256:sha256(text)});
  }
  const catalog=candidateCatalog({version:options.version,modelVersion:options['model-version'],parentVersion,sets,files});
  fs.writeFileSync(path.join(options.out,'catalog.json'),JSON.stringify(catalog,null,2)+'\n');
  console.log(JSON.stringify({corpus_version:catalog.corpus_version,sets:catalog.sets.length,
    built:catalog.sets.reduce((n,s)=>n+s.built,0),unscored:catalog.sets.reduce((n,s)=>n+s.unscored,0),
    not_carried:catalog.score_records_not_carried,grade_mismatches:0}));
}

function selfTest() {
  const parent=(id,set,probs,trophy='b')=>({puzzle_id:id,set_id:set,corpus_version:'v10',pick_number:2,historical_pick_id:trophy,
    source_snapshot_id:'s'.repeat(64),candidates:probs.map((p,i)=>({id:'abcdef'[i],name:'Card '+'ABCDEF'[i],model_probability:p}))});
  const grade=(puzzle,id)=>id===puzzle.historical_pick_id?100:Math.round(95*puzzle.candidates.find(c=>c.id===id).model_probability/Math.max(...puzzle.candidates.map(c=>c.model_probability)));
  const record=(p,q)=>({puzzle_id:p.puzzle_id,parent_corpus_version:'v10',pick:2,names:p.candidates.map(c=>c.name),trophy_index:1,probability:q,
    findability:q[1],grades:q.map((x,i)=>i===1?100:Math.round(95*x/Math.max(...q)))});
  const parents=[parent('p1','ktk',[.4,.3,.2,.1]),parent('p2','ktk',[.25,.25,.25,.25])];
  const records=[record(parents[0],[.5,.3,.15,.05]),record(parents[1],[.1,.6,.2,.1])];
  const sets=buildV7Corpus({version:'v7-test',modelVersion:'j-test',parentVersion:'v10',parents,records,grade});
  const built=sets.get('ktk').puzzles;
  if(built.length!==2||built.some(p=>p.corpus_version!=='v7-test'||p.puzzle_id.length!==32))throw Error('build');
  for(const bad of [{records:[records[0]]},{records:[...records,{...records[0],puzzle_id:'x'}]},
    {records:[{...records[0],names:['Card A','Card B','Card C','Card E']},records[1]]},
    {grade:(p,id)=>grade(p,id)+1}])
    {let ok=false;try{buildV7Corpus({version:'v7-test',modelVersion:'j-test',parentVersion:'v10',parents,records,grade,...bad});}catch{ok=true;}if(!ok)throw Error('accepted bad input');}
  console.log('self-test ok');
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [action,...rest]=process.argv.slice(2);
  if(action==='self-test')selfTest();
  else if(action==='export-parents') {
    const [connection,parentVersion,output]=rest;
    if(!connection||!parentVersion||!output)throw Error('Expected export-parents CONNECTION PARENT_VERSION OUT.jsonl');
    await exportParents(connection,parentVersion,output);
  } else if(action==='build') {
    const options=args(rest);
    for(const key of ['version','model-version','parents','scores','out'])if(!options[key])throw Error('Missing --'+key);
    await build(options);
  } else if(action==='declare') {
    const {version}=args(rest);
    const files=['draft-run.mjs','serving-quality.mjs'];
    const texts=Object.fromEntries(files.map(f=>[f,fs.readFileSync(f,'utf8')]));
    const out=declareV7(texts,version);
    for(const f of files)fs.writeFileSync(f,out[f]);
    console.log(JSON.stringify({declared:version}));
  } else throw Error('Expected export-parents, build, declare or self-test.');
}
