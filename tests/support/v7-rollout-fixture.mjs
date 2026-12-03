// Issue #1863: test fixtures for the declared v7 rollout state.
//
// The checked-in corpus samples hold v10 puzzles. In the generated v7 rollout
// commit (`node scripts/v7-corpus.mjs declare`), the current corpus is the v7
// corpus instead, whose puzzles are only ever built privately from sealed
// score records. Tests that need "a current puzzle" take it from here: today
// that is the checked-in v10 puzzle itself; in the declared state it is the v7
// puzzle the real builder (buildV7Corpus) makes from that parent.
//
// The v7 probabilities are synthetic: each parent's own probabilities,
// normalized to sum to 1. They are not J's scores, so no test may read
// calibration or score levels from them. Ids are derived by the builder, so no
// stored puzzle id is copied anywhere.
import modelVersions from '../../model-versions.json' with {type:'json'};
import * as draftRun from '../../draft-run.mjs';
import {buildV7Corpus} from '../../scripts/v7-corpus.mjs';

// True only in the declared rollout state: the current corpus is listed for Map B.
export const V7_DECLARED=draftRun.DRAFT_RUN_MAP_B_CORPORA.includes(draftRun.DRAFT_RUN_CORPUS_VERSION);
// The v7 parent: the corpus every v7 puzzle is derived from.
export const V7_PARENT_CORPUS_VERSION=draftRun.V6_CORPUS_VERSION;
// A recorded v7 model name when one exists, otherwise a neutral fixture name.
export const V7_FIXTURE_MODEL_VERSION=draftRun.V7_CONTEXT_MODEL_VERSION||modelVersions.v7?.model_version||'fixture-joint-model-v1';

const v4Grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;

// Synthetic score record for one parent, in the sealed record format.
export function v7FixtureRecord(parent,version=draftRun.DRAFT_RUN_CORPUS_VERSION) {
  const raw=parent.candidates.map(c=>Number(c.model_probability)),total=raw.reduce((a,b)=>a+b,0);
  if(!(total>0))throw Error('A fixture parent needs positive probabilities.');
  const probability=raw.map(x=>x/total);
  const trophy=parent.candidates.findIndex(c=>c.id===parent.historical_pick_id);
  // Graded exactly as the build grades: the derived puzzle under the server's v4 profile.
  const derived={...parent,corpus_version:version,candidates:parent.candidates.map((c,i)=>({...c,model_probability:probability[i]}))};
  return {puzzle_id:parent.puzzle_id,parent_corpus_version:parent.corpus_version,mode:parent.source_event_type||'PremierDraft',
    pick:parent.pick_number,names:parent.candidates.map(c=>c.name),trophy_index:trophy,probability,findability:probability[trophy],
    candidates:probability.length,grades:parent.candidates.map(c=>v4Grade(derived,c.id))};
}

// v7 puzzles built from v10 parents by the release builder, in parent order.
export function v7FixtureCorpus(parents,{version=draftRun.DRAFT_RUN_CORPUS_VERSION,modelVersion=V7_FIXTURE_MODEL_VERSION}={}) {
  const sets=buildV7Corpus({version,modelVersion,parentVersion:V7_PARENT_CORPUS_VERSION,parents,
    records:parents.map(p=>v7FixtureRecord(p,version)),grade:v4Grade});
  const built=new Map([...sets.values()].flatMap(set=>set.puzzles.map(p=>[p.source_puzzle_id,p])));
  return parents.map(p=>built.get(p.puzzle_id));
}

const cache=new Map();
// The puzzle the current corpus serves for this checked-in parent.
export function currentCorpusPuzzle(parent) {
  if(!V7_DECLARED||parent?.corpus_version!==V7_PARENT_CORPUS_VERSION)return parent;
  if(!cache.has(parent.puzzle_id))cache.set(parent.puzzle_id,v7FixtureCorpus([parent])[0]);
  return structuredClone(cache.get(parent.puzzle_id));
}
export function currentCorpusPuzzles(parents) {
  if(!V7_DECLARED)return parents;
  const missing=parents.filter(p=>p.corpus_version===V7_PARENT_CORPUS_VERSION&&!cache.has(p.puzzle_id));
  if(missing.length)v7FixtureCorpus(missing).forEach((p,i)=>cache.set(missing[i].puzzle_id,p));
  return parents.map(currentCorpusPuzzle);
}

// Serving metadata for synthetic rows: what the readiness query returns for a
// rating under either policy (the implied-score ratio, and findability, the
// column the v7 policy selects). Rows without them would be unservable under v7.
export function servingMetadata(row,{findability=.5}={}) {
  return {...row,findability:row.findability??findability};
}
