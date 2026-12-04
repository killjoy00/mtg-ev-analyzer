// Issue #1863 step 4: building the v7 corpus (Premier parent and carried
// Traditional components) from sealed score records, and the generated
// declaration that lists it for the v4 (Map B) rule. Synthetic puzzles only;
// no stored puzzle ids or player data.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import modelVersions from '../model-versions.json' with {type:'json'};
import {buildV7Corpus,declareV7,v7PuzzleId,v7SnapshotId,candidateCatalog,partFile,exportParentsSql,V7_RELEASE,MAP_B_DECLARATION} from '../scripts/v7-corpus.mjs';
import {TRADITIONAL_V6_PHASE2_COMPONENT_VERSION,CUBE_TRADITIONAL_V6_COMPONENT_VERSION,TRADITIONAL_V6_P1P6_COMPONENT_VERSION,
  TRADITIONAL_V7_PHASE2_COMPONENT_VERSION,CUBE_TRADITIONAL_V7_COMPONENT_VERSION,TRADITIONAL_V7_P1P6_COMPONENT_VERSION,
  V7_COMPONENT_CARRY,TRADITIONAL_V5_PHASE2_COMPONENT_VERSION} from '../corpus-components.mjs';
import {corpusMembership} from '../worker/corpus-components.mjs';
import * as current from '../draft-run.mjs';
import * as serving from '../serving-quality.mjs';
import {V7_DECLARED} from './support/v7-rollout-fixture.mjs';

const V7=V7_RELEASE.version,PARENT=current.V6_CORPUS_VERSION,MODEL=V7_RELEASE.modelVersion;
const COMPONENTS=Object.values(V7_COMPONENT_CARRY);

import {declaredModules} from './support/v7-declared.mjs';

const cardNames=['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot'];
const card=(name,i,p)=>({id:'c'+i,name,model_probability:p,image_url:'https://cards.example.invalid/'+i+'.jpg',rarity:'common',type_line:'Creature'});
function parent(n,setId,probs,{trophy=1,pick=3,corpus=PARENT}={}) {
  const traditional=corpus!==PARENT;
  return {puzzle_id:'fixture-parent-'+String(n).padStart(4,'0'),set_id:setId,corpus_version:corpus,
    model_version:current.V6_CONTEXT_MODEL_VERSION,
    source_snapshot_id:traditional?undefined:'a'.repeat(64),source_draft_hash:'d'.repeat(32),source_fingerprint:'f'.repeat(64),
    source_evidence:'official_archive_trajectory',skill_evidence:'win_rate_bucket',player_win_rate_bucket:.66,player_games_lower_bound:120,
    ...(traditional?{source_event_type:'TradDraft',event_match_wins:3,event_match_losses:0,model_source_event:'PremierDraft',parent_corpus_version:PARENT}
      :{event_match_wins:7}),
    pick_number:pick,historical_pick_id:'c'+trophy,
    prior_picks:Array.from({length:pick-1},(_,i)=>({id:'p'+i,name:'Prior '+i})),
    candidates:probs.map((p,i)=>card(cardNames[i],i,p))};
}
function record(p,q) {
  const trophy=p.candidates.findIndex(c=>c.id===p.historical_pick_id),lead=Math.max(...q);
  return {puzzle_id:p.puzzle_id,parent_corpus_version:p.corpus_version,mode:p.source_event_type||'PremierDraft',pick:p.pick_number,
    names:p.candidates.map(c=>c.name),trophy_index:trophy,probability:q,findability:q[trophy],candidates:q.length,
    grades:q.map((x,i)=>i===trophy?100:current.mapBAward(x,lead,p.set_id))};
}
const fixture=()=>{
  const parents=[parent(1,'ktk',[.4,.3,.2,.1]),parent(2,'ktk',[.3,.3,.2,.1,.1],{trophy:2}),parent(3,'powered-cube',[.5,.2,.2,.1]),
    parent(4,'ktk',[.6,.3,.1])];
  const q=[[.62,.08,.25,.05],[.35,.05,.4,.1,.1],[.7,.15,.1,.05],[.7,.2,.1]];
  return {parents,records:parents.map((p,i)=>record(p,q[i]))};
};
// Traditional puzzles from each Live v6 component window.
const traditional=()=>{
  const parents=[parent(11,'ktk',[.4,.3,.2,.1],{corpus:TRADITIONAL_V6_PHASE2_COMPONENT_VERSION,pick:8}),
    parent(12,'fra',[.5,.2,.2,.1],{corpus:TRADITIONAL_V6_P1P6_COMPONENT_VERSION,pick:6}),
    parent(13,'powered-cube',[.3,.3,.3,.1],{corpus:CUBE_TRADITIONAL_V6_COMPONENT_VERSION,pick:2})];
  const q=[[.55,.25,.15,.05],[.6,.2,.15,.05],[.2,.5,.2,.1]];
  return {parents,records:parents.map((p,i)=>record(p,q[i]))};
};
const run=async(changes={})=>{
  const {draftRun}=await declaredModules();
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  const premier=fixture(),trad=traditional();
  return buildV7Corpus({...V7_RELEASE,parents:[...premier.parents,...trad.parents],records:[...premier.records,...trad.records],grade,...changes});
};

test('v7 names follow the v6 pattern and each v6 Traditional window carries to one v7 component',()=>{
  assert.deepEqual(modelVersions.v7,{model_version:'strong-player-colour-stage-v7',corpus_version:V7,recipe:'J2-s1-embedding-hl14-norm',
    scoring_profile:current.DRAFT_RUN_SCORING_V4_PROFILE,serving_policy:serving.FINDABILITY_SERVING_POLICY_VERSION});
  assert.equal(MODEL,modelVersions.v6.model_version.replace(/v6$/,'v7'));
  assert.equal(V7,modelVersions.v6.corpus_version.replace(/v10$/,'v11'));
  assert.deepEqual(V7_COMPONENT_CARRY,{[TRADITIONAL_V6_PHASE2_COMPONENT_VERSION]:TRADITIONAL_V7_PHASE2_COMPONENT_VERSION,
    [TRADITIONAL_V6_P1P6_COMPONENT_VERSION]:TRADITIONAL_V7_P1P6_COMPONENT_VERSION,[CUBE_TRADITIONAL_V6_COMPONENT_VERSION]:CUBE_TRADITIONAL_V7_COMPONENT_VERSION});
  for(const [from,to] of Object.entries(V7_COMPONENT_CARRY))assert.equal(to,from.replace('-v6-','-v7-'));
});

test('v4 applies Map B only when the corpus is listed; the committed list is empty',async()=>{
  // The server rule stays inert until the owner approves; the generated rollout
  // commit lists exactly the v7 corpus and its components.
  assert.deepEqual([...current.DRAFT_RUN_MAP_B_CORPORA],V7_DECLARED?[V7,...COMPONENTS]:[],'the server rule stays inert until the owner approves');
  const {draftRun}=await declaredModules();
  assert.deepEqual([...draftRun.DRAFT_RUN_MAP_B_CORPORA],[V7,...COMPONENTS]);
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
    // And in the committed code, the v7 corpus itself is not yet Map B (in the
    // declared state, the committed code is the declared code).
    assert.deepEqual(current.gradeDraftRunPickForVersion(listed,card.id,current.DRAFT_RUN_SCORING_V4_PROFILE),
      V7_DECLARED?draftRun.gradeDraftRunPickForVersion(listed,card.id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE)
        :current.gradeDraftRunPickForVersion(listed,card.id,current.DRAFT_RUN_SCORING_V3_LINEAR_PROFILE));
  }
  assert.ok(differs>0,'the fixture distinguishes Map B from linear');
});

test('v4 awards Map B on v7 Traditional components once declared, as on the parent',async()=>{
  const {draftRun}=await declaredModules();
  const [built]=(await run()).filter(part=>part.corpus_version===TRADITIONAL_V7_PHASE2_COMPONENT_VERSION).map(part=>part.puzzles[0]);
  const lead=Math.max(...built.candidates.map(c=>c.model_probability));
  for(const c of built.candidates) {
    const expected=c.id===built.historical_pick_id?100:current.mapBAward(c.model_probability,lead,built.set_id);
    assert.equal(draftRun.gradeDraftRunPickForVersion(built,c.id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score,expected);
  }
  // Unlisted in the committed code until the declaration; listed after it.
  assert.equal(built.candidates.some(c=>current.gradeDraftRunPickForVersion(built,c.id,current.DRAFT_RUN_SCORING_V4_PROFILE).score
    !==draftRun.gradeDraftRunPickForVersion(built,c.id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score),!V7_DECLARED,'unlisted in the committed code');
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
  // serving-quality.mjs. The generated rollout commit is already declared, so
  // there nothing changes.
  const declaration=/^export const (DRAFT_RUN_CORPUS_VERSION|DRAFT_RUN_SCORING_VERSION|DRAFT_RUN_MAP_B_CORPORA|SERVING_POLICY_VERSION) ?=/;
  for(const file of Object.keys(before)) {
    const after=texts[file].split('\n'),lines=before[file].split('\n');
    assert.equal(after.length,lines.length,file);
    const changed=lines.filter((line,i)=>line!==after[i]);
    assert.ok(changed.every(line=>declaration.test(line)),file+': only declaration lines change');
    assert.equal(changed.length,V7_DECLARED?0:(file==='draft-run.mjs'?3:1),file);
  }
  assert.deepEqual(declareV7(texts),texts,'declaring twice is a no-op');
  assert.throws(()=>declareV7(before,{version:'Bad Version'}),/Invalid/);
  assert.throws(()=>declareV7({...before,'draft-run.mjs':before['draft-run.mjs'].replace('export const DRAFT_RUN_MAP_B_CORPORA=','export const X=')}),/expected one/);
  assert.throws(()=>declareV7({...before,'draft-run.mjs':before['draft-run.mjs'].replace('export const V7_CORPUS_VERSION = ','export const OTHER = ')}),/v7 constants/);
  // The Map B list is written from the v7 constants: no corpus-version literal
  // is copied, so the corpus-version guard (test_all_trophies) holds.
  assert.ok(texts['draft-run.mjs'].includes(`DRAFT_RUN_MAP_B_CORPORA=Object.freeze([${MAP_B_DECLARATION}])`));
  const declarationLine=texts['draft-run.mjs'].split('\n').find(line=>line.startsWith('export const DRAFT_RUN_MAP_B_CORPORA='));
  assert.doesNotMatch(declarationLine,/['"][a-z0-9-]+['"]/);
});

test('build: Premier puzzles become v7 parent puzzles with J probabilities and derived ids',async()=>{
  const parts=await run();
  const ktk=parts.find(part=>part.kind==='parent'&&part.set_id==='ktk');
  assert.deepEqual(ktk.counts,{parents:3,built:3,unscored:0,cards:12,grade_mismatches:0,below_findability_12:1,under_four_candidates:1});
  const {parents,records}=fixture();
  const built=ktk.puzzles.find(p=>p.source_puzzle_id===parents[0].puzzle_id);
  assert.equal(built.puzzle_id,v7PuzzleId(V7,parents[0].puzzle_id));
  assert.equal(built.source_snapshot_id,v7SnapshotId(V7,parents[0].source_snapshot_id));
  assert.equal(built.corpus_version,V7);
  assert.equal(built.model_version,MODEL);
  assert.equal(built.source_corpus_version,PARENT);
  assert.deepEqual(built.candidates.map(c=>c.model_probability),records[0].probability);
  // Everything else in the payload is the parent's, unchanged.
  const strip=({puzzle_id,corpus_version,model_version,source_snapshot_id,source_puzzle_id,source_corpus_version,candidates,...rest})=>
    ({...rest,candidates:candidates.map(({model_probability,...c})=>c)});
  assert.deepEqual(strip(built),strip(parents[0]));
  assert.ok(ktk.puzzles.every((p,i,a)=>!i||a[i-1].puzzle_id<p.puzzle_id),'sorted by id');
  assert.equal(serving.trophyFindability(built),records[0].findability);
});

test('build: every Live v6 Traditional component carries to its v7 component under the v7 parent',async()=>{
  // Before the carry, these puzzles were left out of the build ("not carried"),
  // so Traditional would have stopped serving after activation.
  const {draftRun}=await declaredModules();
  const parts=await run();
  const components=parts.filter(part=>part.kind==='component');
  assert.deepEqual(components.map(part=>[part.set_id,part.source_corpus_version,part.corpus_version]),[
    ['ktk',TRADITIONAL_V6_PHASE2_COMPONENT_VERSION,TRADITIONAL_V7_PHASE2_COMPONENT_VERSION],
    ['fra',TRADITIONAL_V6_P1P6_COMPONENT_VERSION,TRADITIONAL_V7_P1P6_COMPONENT_VERSION],
    ['powered-cube',CUBE_TRADITIONAL_V6_COMPONENT_VERSION,CUBE_TRADITIONAL_V7_COMPONENT_VERSION],
  ].sort((a,b)=>a[2].localeCompare(b[2])||a[0].localeCompare(b[0])));
  const {parents,records}=traditional();
  for(const [i,source] of parents.entries()) {
    const part=components.find(p=>p.source_corpus_version===source.corpus_version);
    const built=part.puzzles[0];
    assert.equal(built.puzzle_id,v7PuzzleId(part.corpus_version,source.puzzle_id));
    assert.equal(built.corpus_version,part.corpus_version);
    assert.equal(built.parent_corpus_version,V7);
    assert.equal(built.model_version,MODEL);
    assert.equal(built.source_snapshot_id,undefined);
    assert.deepEqual(built.candidates.map(c=>c.model_probability),records[i].probability);
    // The server accepts it as a v7 Traditional puzzle on its approved window.
    assert.equal(draftRun.validateDraftRunPuzzle(built,part.corpus_version),true,part.corpus_version);
    assert.equal(draftRun.validateDraftRunPuzzle({...built,parent_corpus_version:PARENT},part.corpus_version),false,'wrong parent');
    assert.equal(draftRun.validateDraftRunPuzzle({...built,model_version:current.V6_CONTEXT_MODEL_VERSION},part.corpus_version),false,'wrong model');
  }
  assert.equal(parts.notCarried,0);
});

test('build refuses mismatched, incomplete, uncarried or unreproducible inputs',async()=>{
  const premier=fixture(),trad=traditional();
  const parents=[...premier.parents,...trad.parents],records=[...premier.records,...trad.records];
  assert.equal((await run()).notCarried,0);
  // Real runs allow no unscored parent and no uncarried record (defaults 0).
  await assert.rejects(run({records:records.slice(1)}),/no score record/);
  assert.equal((await run({records:records.slice(1),maxUnscored:1})).reduce((n,part)=>n+part.counts.unscored,0),1);
  await assert.rejects(run({parents:premier.parents}),/3 score records have no exported parent \(allowed 0\)/,
    'Traditional records without their component parents fail, they are not dropped');
  await assert.rejects(run({records:[...records,{...records[0],puzzle_id:'fixture-orphan'}]}),/no exported parent/);
  await assert.rejects(run({records:[records[1],...records]}),/two score records/);
  await assert.rejects(run({records:[{...records[0],names:[...records[0].names].reverse()},...records.slice(1)]}),/does not match/);
  await assert.rejects(run({records:[{...records[0],trophy_index:0},...records.slice(1)]}),/does not match/);
  await assert.rejects(run({records:[{...records[0],parent_corpus_version:TRADITIONAL_V6_PHASE2_COMPONENT_VERSION},...records.slice(1)]}),/does not match/);
  await assert.rejects(run({records:[{...records[0],grades:[95,100,18,1]},...records.slice(1)]}),/differ from the server rule/);
  await assert.rejects(run({records:[{...records[0],probability:[.9,.3,.2,.1]},...records.slice(1)]}),/Invalid stored probabilities/);
  await assert.rejects(run({records:[{...records[0],findability:.5},...records.slice(1)]}),/Findability/);
  // Only the parent corpus and the carried components are accepted.
  await assert.rejects(run({parents:[...parents,{...parents[0],puzzle_id:'fixture-other',corpus_version:'other-corpus'}]}),/neither from the parent corpus nor from a carried component/);
  await assert.rejects(run({parents:[...parents,{...trad.parents[0],puzzle_id:'fixture-v5',corpus_version:TRADITIONAL_V5_PHASE2_COMPONENT_VERSION}]}),/carried component/);
  await assert.rejects(run({parents:[...premier.parents,{...trad.parents[0],parent_corpus_version:'other-parent'},...trad.parents.slice(1)]}),/does not belong to the parent corpus/);
  await assert.rejects(run({components:{}}),/carried component/);
  await assert.rejects(run({version:PARENT}),/new versions/);
  // The committed rule does not list the versions, so its grades cannot match
  // Map B. In the generated rollout commit it does, and they match.
  const premierOnly={parents:premier.parents,records:premier.records};
  const committed=run({...premierOnly,grade:(p,id)=>current.gradeDraftRunPickForVersion(p,id,current.DRAFT_RUN_SCORING_V4_PROFILE).score});
  if(V7_DECLARED)assert.equal((await committed).reduce((n,part)=>n+part.counts.grade_mismatches,0),0);
  else await assert.rejects(committed,/differ from the server rule/);
});

test('the catalog carries counts and digests, never puzzle or card ids',async()=>{
  const parts=await run();
  const catalog=candidateCatalog({...V7_RELEASE,parts,files:new Map(parts.map(part=>[partFile(part),{sha256:'0'.repeat(64)}]))});
  assert.equal(catalog.format_version,'v7-corpus-candidate-2');
  assert.deepEqual(catalog.components,V7_COMPONENT_CARRY);
  assert.equal(catalog.score_records_not_carried,0);
  assert.equal(catalog.parts.filter(p=>p.kind==='component').length,3);
  assert.ok(catalog.parts.every(p=>p.file===`${p.set_id}.${p.corpus_version}.jsonl`));
  assert.doesNotMatch(JSON.stringify(catalog),/fixture-parent|"c[0-9]"/);
});

test('the parent export reads exactly the shadow membership, read-only',()=>{
  const sql=exportParentsSql(corpusMembership({serving:true}));
  assert.match(sql,/^SELECT p\.puzzle_id,p\.payload FROM draft_run_verified_puzzles p/);
  assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE)\b/i);
  // pool_aware_v7_joint_production.where_clause: membership, pack one, removals, exclusions.
  for(const clause of [corpusMembership({serving:true}),'p.pack_number=1','draft_run_pick_removals q USING(decision_key)','corpus_source_exclusions x'])
    assert.ok(sql.includes(clause),clause);
  assert.match(corpusMembership({serving:true}),/c\.status='Live'/,'Live components are part of the membership');
});

test('the parent export stops at the model pick window, which is the selection max pick',()=>{
  const policy=JSON.parse(fs.readFileSync(new URL('../data/selection-policy.json',import.meta.url)));
  assert.deepEqual(policy.max_pick,{mixed:10,'powered-cube':11});
  assert.ok(exportParentsSql(corpusMembership({serving:true})).includes("p.pick_number<=CASE WHEN p.set_id='powered-cube' THEN 11 ELSE 10 END"));
  // The shipped refit's tables use the same window and never score a puzzle beyond it.
  const tables=fs.readFileSync(new URL('../scripts/pool_aware_v7_joint_tables.py',import.meta.url),'utf8');
  assert.ok(tables.includes("max_pick = 11 if sid == 'powered-cube' else 10"));
  assert.ok(tables.includes("inside = [z for z in puzzles if z['pick'] <= max_pick]"));
});

test('v7 interesting rule: only the four-card minimum, for J corpora only (owner decision)',async()=>{
  const {draftRun}=await declaredModules();
  const pack=(corpus_version,probs)=>({corpus_version,historical_pick_id:'c1',candidates:probs.map((p,i)=>card(cardNames[i],i,p))});
  const cases={
    leaderCap:[.8,.12,.05,.03],         // leader above 0.75
    runnerUp:[.7,.1,.1,.1],             // runner-up under 0.2 of the leader
    threeCards:[.5,.3,.2],
    shaped:[.5,.3,.15,.05],             // passes the v6 shape gate too
  };
  for(const corpus of [V7,...COMPONENTS]) {
    assert.equal(draftRun.interestingDraftRunPuzzle(pack(corpus,cases.leaderCap)),true,corpus+': leader cap dropped');
    assert.equal(draftRun.interestingDraftRunPuzzle(pack(corpus,[.7,.1,.1,.1])),true,corpus+': runner-up minimum dropped');
    assert.equal(draftRun.interestingDraftRunPuzzle(pack(corpus,cases.threeCards)),false,corpus+': four-card minimum kept');
    assert.equal(draftRun.interestingDraftRunPuzzle(pack(corpus,[0,0,0,0])),false,corpus+': no support is never a decision');
    // Committed code: not yet a J corpus, so the v6 rule still applies; in the
    // generated rollout commit the committed code is the declared code.
    assert.equal(current.interestingDraftRunPuzzle(pack(corpus,cases.leaderCap)),V7_DECLARED,
      corpus+(V7_DECLARED?': J rule once declared':': inert before the declaration'));
  }
  // v6 corpora keep the v6 rule byte for byte, before and after the declaration.
  for(const module of [current,draftRun])
    for(const corpus of [PARENT,TRADITIONAL_V6_PHASE2_COMPONENT_VERSION])
      for(const [name,probs] of Object.entries(cases))
        assert.equal(module.interestingDraftRunPuzzle(pack(corpus,probs)),name==='shaped',`${corpus} ${name}`);
  // Serving: a J puzzle that fails only the old shape is served above the
  // findability floor, and excluded below it or under four cards.
  const v7=serving.FINDABILITY_SERVING_POLICY_VERSION;
  const served=probs=>draftRun.interestingDraftRunPuzzle(pack(V7,probs))&&serving.meetsServingQuality(pack(V7,probs),v7);
  assert.equal(served([.8,.12,.05,.03]),true,'leader cap only: served (trophy findability 0.12)');
  assert.equal(served([.85,.06,.05,.04]),false,'below the findability floor');
  assert.equal(served([.5,.3,.2]),false,'three cards');
});

test('health accepts the v10 checked-in catalog as the v7 baseline, and nothing else changes',async()=>{
  const {checkedInBaselineVersion}=await import('../corpus-components.mjs');
  const catalog=JSON.parse(fs.readFileSync('corpus/draft-run/catalog.json','utf8'));
  assert.equal(checkedInBaselineVersion(V7),catalog.corpus_version,'v7 runtime: the v10 catalog is its baseline');
  assert.equal(checkedInBaselineVersion(current.DRAFT_RUN_CORPUS_VERSION),catalog.corpus_version,'v6 runtime: unchanged');
  assert.equal(checkedInBaselineVersion(modelVersions.v5.corpus_version),modelVersions.v5.corpus_version);
  assert.match(fs.readFileSync('worker/draft-run-function.mjs','utf8'),/corpusCatalog\.corpus_version===checkedInBaselineVersion\(DRAFT_RUN_CORPUS_VERSION\)/);
});

test('corpus health scans skip derived v7 snapshots; the stage carries their health',()=>{
  const health=fs.readFileSync('scripts/check-corpus-health.mjs','utf8');
  const skip=health.indexOf('if(parse(s.manifest)?.v7_parent_snapshot_id)');
  assert.ok(skip>0&&health.indexOf('continue;}',skip)-skip<200&&skip<health.indexOf('const manifest=parse(s.manifest)'),'skips before scanning');
  const release=fs.readFileSync('scripts/v7-corpus-release.mjs','utf8');
  assert.match(release,/'v7_parent_snapshot_id',source_snapshot_id/,'derived snapshots carry the marker');
  assert.match(release,/registerHealthyCandidate\(query,item\.set_id,hash,item\.target_snapshot_id\)/);
  assert.doesNotMatch(fs.readFileSync('.github/workflows/release-v7-corpus.yml','utf8'),/check-corpus-health/);
});
