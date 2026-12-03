// Issue #1863 step 4: building the v7 corpus from sealed score records, and the
// generated declaration that lists it for the v4 (Map B) rule. Synthetic
// puzzles only; no stored puzzle ids or player data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {buildV7Corpus,declareV7,v7PuzzleId,v7SnapshotId,candidateCatalog} from '../scripts/v7-corpus.mjs';
import * as current from '../draft-run.mjs';
import * as serving from '../serving-quality.mjs';
import {V7_DECLARED} from './support/v7-rollout-fixture.mjs';

const V7='joint-fixture-corpus-v1';
const PARENT=current.V6_CORPUS_VERSION;

// Import draft-run.mjs and serving-quality.mjs as the generated rollout commit
// would leave them. Copies sit beside the originals so relative imports resolve.
async function declaredModules(version=V7) {
  const texts=declareV7({'draft-run.mjs':fs.readFileSync('draft-run.mjs','utf8'),'serving-quality.mjs':fs.readFileSync('serving-quality.mjs','utf8')},version);
  const id=randomUUID(),servingFile=`.v7-declared-serving-${id}.mjs`,draftFile=`.v7-declared-draft-run-${id}.mjs`;
  fs.writeFileSync(servingFile,texts['serving-quality.mjs']);
  fs.writeFileSync(draftFile,texts['draft-run.mjs'].replace("from './serving-quality.mjs'",`from './${servingFile}'`));
  try {
    return {draftRun:await import('../'+draftFile),servingQuality:await import('../'+servingFile),texts};
  } finally {fs.rmSync(draftFile,{force:true});fs.rmSync(servingFile,{force:true});}
}

const cardNames=['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot'];
function parent(n,setId,probs,trophy=1) {
  return {puzzle_id:'fixture-parent-'+String(n).padStart(4,'0'),set_id:setId,corpus_version:PARENT,model_version:current.V6_CONTEXT_MODEL_VERSION,
    source_snapshot_id:'a'.repeat(64),source_draft_hash:'d'.repeat(32),pick_number:3,historical_pick_id:'c'+trophy,prior_picks:[],
    candidates:probs.map((p,i)=>({id:'c'+i,name:cardNames[i],model_probability:p}))};
}
function record(p,q) {
  const trophy=p.candidates.findIndex(c=>c.id===p.historical_pick_id),lead=Math.max(...q);
  return {puzzle_id:p.puzzle_id,parent_corpus_version:PARENT,mode:'PremierDraft',pick:p.pick_number,names:p.candidates.map(c=>c.name),
    trophy_index:trophy,probability:q,findability:q[trophy],candidates:q.length,
    grades:q.map((x,i)=>i===trophy?100:current.mapBAward(x,lead,p.set_id))};
}
const fixture=()=>{
  const parents=[parent(1,'ktk',[.4,.3,.2,.1]),parent(2,'ktk',[.3,.3,.2,.1,.1],2),parent(3,'powered-cube',[.5,.2,.2,.1]),parent(4,'ktk',[.6,.3,.1])];
  const q=[[.62,.08,.25,.05],[.35,.05,.4,.1,.1],[.7,.15,.1,.05],[.7,.2,.1]];
  return {parents,records:parents.map((p,i)=>record(p,q[i]))};
};

test('v4 applies Map B only when the corpus is listed; the committed list is empty',async()=>{
  // The server rule stays inert until the owner approves; the generated rollout
  // commit lists exactly the current corpus.
  assert.deepEqual([...current.DRAFT_RUN_MAP_B_CORPORA],V7_DECLARED?[current.DRAFT_RUN_CORPUS_VERSION]:[],'the server rule stays inert until the owner approves');
  const {draftRun}=await declaredModules();
  assert.deepEqual([...draftRun.DRAFT_RUN_MAP_B_CORPORA],[V7]);
  const {parents,records}=fixture();
  const listed={...parents[0],corpus_version:V7,candidates:parents[0].candidates.map((c,i)=>({...c,model_probability:records[0].probability[i]}))};
  const unlisted={...listed,corpus_version:PARENT};
  let differs=0;
  for(const card of listed.candidates) {
    const v4=draftRun.gradeDraftRunPickForVersion(listed,card.id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
    const linear=draftRun.gradeDraftRunPickForVersion(listed,card.id,draftRun.DRAFT_RUN_SCORING_V3_LINEAR_PROFILE).score;
    const expected=card.id===listed.historical_pick_id?100:current.mapBAward(card.model_probability,.62,'ktk');
    assert.equal(v4,expected,'listed corpus: v4 awards Map B');
    differs+=v4!==linear;
    // Same stored values on an unlisted corpus: v4 equals v3 linear, in both builds.
    assert.deepEqual(draftRun.gradeDraftRunPickForVersion(unlisted,card.id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE),
      draftRun.gradeDraftRunPickForVersion(unlisted,card.id,draftRun.DRAFT_RUN_SCORING_V3_LINEAR_PROFILE));
    // And in the committed code, the v7 corpus itself is not yet Map B.
    assert.deepEqual(current.gradeDraftRunPickForVersion(listed,card.id,current.DRAFT_RUN_SCORING_V4_PROFILE),
      current.gradeDraftRunPickForVersion(listed,card.id,current.DRAFT_RUN_SCORING_V3_LINEAR_PROFILE));
  }
  assert.ok(differs>0,'the fixture distinguishes Map B from linear');
});

test('the declaration switches corpus, scoring, Map B list and serving policy together, and nothing else',async()=>{
  const before={'draft-run.mjs':fs.readFileSync('draft-run.mjs','utf8'),'serving-quality.mjs':fs.readFileSync('serving-quality.mjs','utf8')};
  const {draftRun,servingQuality,texts}=await declaredModules();
  assert.equal(draftRun.DRAFT_RUN_CORPUS_VERSION,V7);
  assert.equal(draftRun.DRAFT_RUN_SCORING_VERSION,draftRun.DRAFT_RUN_SCORING_V4_PROFILE);
  assert.equal(servingQuality.SERVING_POLICY_VERSION,serving.FINDABILITY_SERVING_POLICY_VERSION);
  assert.equal(servingQuality.SERVING_QUALITY_SQL,'r.findability >= 0.12::float8 AND p.candidate_count >= 4');
  assert.equal(servingQuality.RATING_FINDABILITY_COLUMN,',r.findability');
  assert.equal(servingQuality.SERVING_POLICY_VERSION===servingQuality.FINDABILITY_SERVING_POLICY_VERSION,
    draftRun.DRAFT_RUN_MAP_B_CORPORA.includes(draftRun.DRAFT_RUN_CORPUS_VERSION));
  // Only the four declaration lines may change. From the committed state that
  // is three lines of draft-run.mjs (corpus, scoring, Map B list) and one of
  // serving-quality.mjs. From an already declared state, only the lines whose
  // value differs change (the corpus name and the Map B list).
  const declaration=/^export const (DRAFT_RUN_CORPUS_VERSION|DRAFT_RUN_SCORING_VERSION|DRAFT_RUN_MAP_B_CORPORA|SERVING_POLICY_VERSION) ?=/;
  for(const file of Object.keys(before)) {
    const after=texts[file].split('\n'),lines=before[file].split('\n');
    assert.equal(after.length,lines.length,file);
    const changed=lines.filter((line,i)=>line!==after[i]);
    assert.ok(changed.every(line=>declaration.test(line)),file+': only declaration lines change');
    assert.equal(changed.length,V7_DECLARED?(file==='draft-run.mjs'?2:0):(file==='draft-run.mjs'?3:1),file);
  }
  assert.deepEqual(declareV7(texts,V7),texts,'declaring twice is a no-op');
  assert.throws(()=>declareV7(before,'Bad Version'),/Invalid/);
  assert.throws(()=>declareV7({...before,'draft-run.mjs':before['draft-run.mjs'].replace('export const DRAFT_RUN_MAP_B_CORPORA=','export const X=')},V7),/expected one/);
});

test('build: v7 puzzles are parents with J probabilities, derived ids, and grades the server reproduces',async()=>{
  const {draftRun}=await declaredModules();
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  const {parents,records}=fixture();
  const sets=buildV7Corpus({version:V7,modelVersion:'j2-s1-embedding-hl14-norm',parentVersion:PARENT,parents,records,grade});
  assert.deepEqual([...sets.keys()],['ktk','powered-cube']);
  const ktk=sets.get('ktk');
  assert.deepEqual(ktk.counts,{parents:3,built:3,unscored:0,cards:12,grade_mismatches:0,below_findability_12:1,under_four_candidates:1});
  const built=ktk.puzzles.find(p=>p.source_puzzle_id===parents[0].puzzle_id);
  assert.equal(built.puzzle_id,v7PuzzleId(V7,parents[0].puzzle_id));
  assert.equal(built.source_snapshot_id,v7SnapshotId(V7,parents[0].source_snapshot_id));
  assert.equal(built.corpus_version,V7);
  assert.equal(built.source_corpus_version,PARENT);
  assert.deepEqual(built.candidates.map(c=>c.model_probability),records[0].probability);
  // Everything else in the payload is the parent's, unchanged.
  const strip=({puzzle_id,corpus_version,model_version,source_snapshot_id,source_puzzle_id,source_corpus_version,candidates,...rest})=>
    ({...rest,candidates:candidates.map(({model_probability,...c})=>c)});
  assert.deepEqual(strip(built),strip(parents[0]));
  assert.ok(ktk.puzzles.every((p,i,a)=>!i||a[i-1].puzzle_id<p.puzzle_id),'sorted by id');
  // The findability serving rule reads the stored trophy probability.
  assert.equal(serving.trophyFindability(built),records[0].findability);
  const catalog=candidateCatalog({version:V7,modelVersion:'j2-s1-embedding-hl14-norm',parentVersion:PARENT,sets,
    files:new Map([...sets.keys()].map(id=>[id,{file:id+'.jsonl',sha256:'0'.repeat(64)}]))});
  assert.doesNotMatch(JSON.stringify(catalog),/fixture-parent|"c[0-9]"/,'the catalog carries counts, never puzzle or card ids');
});

test('build refuses mismatched, incomplete or unreproducible inputs',async()=>{
  const {draftRun}=await declaredModules();
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  const {parents,records}=fixture();
  const run=(changes)=>buildV7Corpus({version:V7,modelVersion:'j2-s1-embedding-hl14-norm',parentVersion:PARENT,parents,records,grade,...changes});
  assert.throws(()=>run({records:records.slice(1)}),/no score record/);
  assert.equal(run({records:records.slice(1),maxUnscored:1}).get('ktk').counts.unscored,1);
  assert.throws(()=>run({records:[...records,{...records[0],puzzle_id:'fixture-orphan'}]}),/no exported parent/);
  assert.equal(run({records:[...records,{...records[0],puzzle_id:'fixture-orphan'}],maxNotCarried:1}).notCarried,1);
  assert.throws(()=>run({records:[records[1],records[0],records[0]]}),/two score records/);
  assert.throws(()=>run({records:[{...records[0],names:[...records[0].names].reverse()},...records.slice(1)]}),/does not match/);
  assert.throws(()=>run({records:[{...records[0],trophy_index:0},...records.slice(1)]}),/does not match/);
  assert.throws(()=>run({records:[{...records[0],grades:[95,100,18,1]},...records.slice(1)]}),/differ from the server rule/);
  assert.throws(()=>run({records:[{...records[0],probability:[.9,.3,.2,.1]},...records.slice(1)]}),/Invalid stored probabilities/);
  assert.throws(()=>run({records:[{...records[0],findability:.5},...records.slice(1)]}),/Findability/);
  assert.throws(()=>run({parents:[...parents,{...parents[0],puzzle_id:'fixture-other',corpus_version:'other'}]}),/parent corpus/);
  assert.throws(()=>run({version:PARENT}),/new version/);
  // The committed rule does not list the version, so its grades cannot match Map B.
  assert.throws(()=>run({grade:(p,id)=>current.gradeDraftRunPickForVersion(p,id,current.DRAFT_RUN_SCORING_V4_PROFILE).score}),/differ from the server rule/);
});
