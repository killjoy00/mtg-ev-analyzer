import {difficultyVersionForCorpus} from '../draft-run-difficulty.mjs';
// Import reviewed research artifacts as independently gated Candidates only.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import readline from 'node:readline';
import {createHash} from 'node:crypto';
import modelVersions from '../model-versions.json' with {type:'json'};
import {DRAFT_RUN_CORPUS_VERSION as parent,validateDraftRunPuzzle,interestingDraftRunPuzzle} from '../draft-run.mjs';
import {
 TRADITIONAL_COMPONENT_VERSION,TRADITIONAL_PHASE2_COMPONENT_VERSION,CUBE_TRADITIONAL_COMPONENT_VERSION,
 TRADITIONAL_V4_PHASE2_COMPONENT_VERSION,CUBE_TRADITIONAL_V4_COMPONENT_VERSION,
 TRADITIONAL_V5_PHASE2_COMPONENT_VERSION,CUBE_TRADITIONAL_V5_COMPONENT_VERSION,TRADITIONAL_V5_P1P6_COMPONENT_VERSION,V5_CONTEXT_MODEL_VERSION,V5_PARENT_CORPUS_VERSION,
 TRADITIONAL_V6_PHASE2_COMPONENT_VERSION,TRADITIONAL_V6_P1P6_COMPONENT_VERSION,CUBE_TRADITIONAL_V6_COMPONENT_VERSION,V6_CONTEXT_MODEL_VERSION,V6_PARENT_CORPUS_VERSION,
 FROZEN_CONTEXT_MODEL_VERSION,V4_CONTEXT_MODEL_VERSION,modelVersionForComponent,TRADITIONAL_GATE_VERSION as gate
} from '../corpus-components.mjs';
import {insertTrophyBatch} from '../worker/trophy-import.mjs';
import {refreshServingStatistics} from '../worker/serving-statistics.mjs';
import {effectiveCardMetadata} from '../card-metadata.mjs';
import {corpusDatabase} from './neon-corpus-db.mjs';
import {checkTrophyDecks} from './trophy-deck-coverage.mjs';
import {scoreImportedPuzzles} from './score-puzzle-selection.mjs';
import {readVerifiedAddition,v7AdditionSets} from './verify-v7-traditional-addition.mjs';
import {checkCandidateTraditionalArt} from './traditional-premier-art.mjs';
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const files=root=>fs.readdirSync(root,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(root,e.name)):[path.join(root,e.name)]);
async function* records(file){const reader=readline.createInterface({input:fs.createReadStream(file).pipe(zlib.createGunzip()),crlfDelay:Infinity});for await(const line of reader)if(line.trim())yield JSON.parse(line);}
const PHASE2_SCOPE=['hob','msh','sos','eoe','fin','tdm','dft','fdn','dsk','blb','mh3','otj','mkm','ktk','lci','woe','ltr','mom','one','bro','dmu','snc','neo','hbg','sir','pio','powered-cube'];
const sameSet=(a,b)=>[...a].sort().join(',')===[...b].sort().join(',');
// Owner-approved restricted new-set admissions (P1P1-P1P6 only). Each set is
// named explicitly; a restricted report for any other set is refused.
const P1P6_POLICY='new-set-p1p6-v5-admission-v1',P1P6_SETS=['fra'];
const isP1P6=report=>report.schema===P1P6_POLICY;
// v6 rescoring scores each set on its approved window only; there is no
// fallback. Each window has exactly one component and width.
const V6_SCHEMA='v6-traditional-rescore-v1';
const V6_WINDOWS=Object.freeze({
 'phase2':{component:TRADITIONAL_V6_PHASE2_COMPONENT_VERSION,first:1,last:8},
 'p1p6':{component:TRADITIONAL_V6_P1P6_COMPONENT_VERSION,first:1,last:6},
 'cube-p2p7':{component:CUBE_TRADITIONAL_V6_COMPONENT_VERSION,first:2,last:7},
});
const isV6=report=>report.schema===V6_SCHEMA;
const v6Window=sid=>({'powered-cube':'cube-p2p7',fra:'p1p6'})[sid]||'phase2';
const isV4Phase2=report=>report.schema===1&&report.corrected?.component_version===TRADITIONAL_V4_PHASE2_COMPONENT_VERSION&&report.corrected?.parent_corpus===modelVersions.v4.corpus_version&&report.corrected?.model===V4_CONTEXT_MODEL_VERSION;
const isV4Cube=report=>report.schema==='cube-p2p7-v4-admission-v1';
const expansionSupported=report=>report.expansion_supported===true||report.automatic_expansion_supported===true||
 (isV4Phase2(report)&&report.format_training_audit?.valid_despite_issue_164===true&&!report.persistent_category_patterns?.length&&!report.residuals?.persistent_category_patterns?.length);

export function sourceQuality(report,sid,{puzzles,usable,metadataComplete,storedMetadataComplete=metadataComplete,imagesComplete},evidence=null) {
 const set=evidence||report.sets[sid];if(!set)throw Error('Missing per-set evidence');
 const v6=isV6(report),s=v6?set.windows?.[set.admitted_window]:set;if(!s)throw Error('Missing admitted window evidence');
 const checks=v6?s.checks:isP1P6(report)?['early_picks','serving_early_picks','quality']:sid==='powered-cube'?['all_picks','serving_picks','quality','snapshot']:['all_picks','late_picks','serving_picks','serving_late_picks','quality'];
 const gates=Object.fromEntries(checks.map(k=>[k,s[k]?.pass===true]));
 const v5=report.schema==='v5-traditional-rescore-v1'||isP1P6(report);
 const parity=Number(v6?set.v6_parity_picks:v5?s.v5_parity_picks:s.parity_picks??s.v8_parity_picks??0);
 Object.assign(gates,{independent_expansion:expansionSupported(report)&&!report.residuals?.persistent_category_patterns?.length&&!report.persistent_category_patterns?.length,
  [v6?'v6_model_reconstruction':v5?'v5_model_reconstruction':'frozen_model_parity']:parity>=200,source_accounting:puzzles===s.quality?.usable_traditional_puzzles,
  metadata_complete:metadataComplete===puzzles,images_complete:imagesComplete===puzzles,usable_inventory:usable>=200});
 return {ready:Object.values(gates).every(Boolean),gates,usable_puzzles:usable,puzzles,
  metadata:{stored_complete_puzzles:storedMetadataComplete,resolved_complete_puzzles:metadataComplete,repaired_puzzles:metadataComplete-storedMetadataComplete},
  thresholds:report.thresholds,scoring_checks:Object.fromEntries(checks.filter(k=>k.includes('picks')).map(k=>[k,{gates:s[k].gates,intervals:s[k].intervals_traditional_minus_premier,difficulty_total_variation:s[k].difficulty_total_variation}])),
  parity_picks:parity,premier_source_audit:set.premier_source_audit,...(v6?{admitted_window:set.admitted_window}:{})};
}
export async function validateComponents(root) {
 const all=files(root),reports=all.filter(f=>path.basename(f)==='report.json');
 const manifests=all.filter(f=>path.basename(f)==='manifest.json').map(file=>({file,value:JSON.parse(fs.readFileSync(file))}));
 if(manifests.some(({value})=>value.schema==='v7-traditional-addition-v1'))return validateV7Additions(manifests,reports);
 if(reports.length!==1)throw Error('One complete research report required');
 const report=JSON.parse(fs.readFileSync(reports[0]));
 const v5=report.schema==='v5-traditional-rescore-v1';
 const pinnedV5=v5||isP1P6(report)?JSON.parse(fs.readFileSync(new URL('../research/v5-production-component-pins.json',import.meta.url))).sets:[];
 if(v5&&(report.model_version!==V5_CONTEXT_MODEL_VERSION||parent!==V5_PARENT_CORPUS_VERSION||report.parent_corpus_version!==parent||report.production_changed!==false||report.publication_authorized!==false||report.traditional_used_for_training!==false||report.source_membership_preserved!==true||report.failing_sets?.length))throw Error('Invalid or blocked complete v5 Traditional evidence');
 const v6=isV6(report);
 const pinnedV6=v6?JSON.parse(fs.readFileSync(new URL('../research/v6-traditional-source-pins.json',import.meta.url))).sets:[];
 if(v6) {
  const admitted=Object.entries(report.admitted||{});
  if(report.model_version!==V6_CONTEXT_MODEL_VERSION||parent!==V6_PARENT_CORPUS_VERSION||report.parent_corpus_version!==parent||report.production_changed!==false||report.publication_authorized!==false||report.traditional_used_for_training!==false||report.source_membership_preserved!==true)throw Error('Invalid complete v6 Traditional evidence');
  if(!sameSet(Object.keys(report.sets||{}),pinnedV6.map(p=>p.set_id))||admitted.some(([sid,window])=>window!==v6Window(sid)||report.sets[sid]?.admitted_window!==window||report.sets[sid]?.pass!==true)||
     !sameSet(report.not_admitted||[],Object.keys(report.sets).filter(sid=>!report.admitted[sid]))||Object.values(report.sets).some(s=>s.pass!==Boolean(s.admitted_window)))throw Error('v6 admissions differ from their per-set evidence');
 }
 const p1p6=isP1P6(report);
 if(p1p6&&(report.model_version!==V5_CONTEXT_MODEL_VERSION||parent!==V5_PARENT_CORPUS_VERSION||report.parent_corpus_version!==parent||report.production_changed!==false||report.model_training_changed!==false||report.publication_authorized!==false||report.traditional_used_for_training!==false))throw Error('Invalid restricted v5 Traditional evidence');
 const cubeV3=report.schema==='cube-p2p7-admission-v1',cubeV4=isV4Cube(report),cubeReport=cubeV3||cubeV4;
 const cube=cubeReport;
 const phase2V3=!cube&&report.schema===2&&Array.isArray(report.passing_sets)&&Array.isArray(report.failed_sets);
 const phase2V4=!cube&&isV4Phase2(report)&&Array.isArray(report.passing_sets)&&Array.isArray(report.failing_sets);
 const phase2=phase2V3||phase2V4;
 const defaultComponent=v6?TRADITIONAL_V6_PHASE2_COMPONENT_VERSION:p1p6?TRADITIONAL_V5_P1P6_COMPONENT_VERSION:cubeV4?CUBE_TRADITIONAL_V4_COMPONENT_VERSION:cubeV3?CUBE_TRADITIONAL_COMPONENT_VERSION:
  phase2V4?TRADITIONAL_V4_PHASE2_COMPONENT_VERSION:phase2V3?TRADITIONAL_PHASE2_COMPONENT_VERSION:TRADITIONAL_COMPONENT_VERSION;
 const defaultModel=modelVersionForComponent(defaultComponent);
 const expectedSets=v6?Object.keys(report.admitted||{}):v5?pinnedV5.map(p=>p.set_id):cube?['powered-cube']:phase2?PHASE2_SCOPE:p1p6?P1P6_SETS.filter(sid=>report.sets?.[sid]):['blb','dft','fin','hob'];
 if(p1p6&&(expectedSets.length!==1||expectedSets.some(sid=>pinnedV5.some(p=>p.set_id===sid))))throw Error('Restricted admission must name exactly one approved new set');
 const preparedSets=phase2?PHASE2_SCOPE.filter(s=>s!=='powered-cube'):expectedSets;
 if(!defaultModel)throw Error('Unsupported component identity');
 if(phase2V4) {
  if(report.production_changed!==false||report.publication_authorized!==false||report.format_training_audit?.valid_despite_issue_164!==true||report.persistent_category_patterns?.length||report.residuals?.persistent_category_patterns?.length)throw Error('v4 revalidation report is not publication-safe');
  if(report.issue_164_review?.historical_components_are_comparison_only!==true)throw Error('v4 report does not preserve the issue #164 validity boundary');
 } else if(!v5&&!v6&&(report.production_changed!==false||report.model_training_changed!==false))throw Error('Research report is not publication-safe');
 const passing=report.passing_sets||[],failing=report.failed_sets||report.failing_sets||[];
 if(phase2) {
  if(phase2V3&&(report.regression_ok!==true||report.automatic_expansion_supported!==true||report.persistent_category_patterns?.length))throw Error('Phase 2 expansion evidence is incomplete or blocked');
  if(!sameSet([...passing,...failing],expectedSets)||new Set([...passing,...failing]).size!==expectedSets.length)throw Error('Incorrect Phase 2 environment scope');
 } else if(!v6&&!sameSet(Object.keys(report.sets||{}),expectedSets))throw Error('Incorrect research report');
 const prepared=[],seen=new Set();
 for(const file of all.filter(f=>path.basename(f)==='manifest.json')) {
  const manifest=JSON.parse(fs.readFileSync(file)),sid=manifest.id,dir=path.dirname(file),reportSet=report.sets[sid];
  if(seen.has(sid)||!expectedSets.includes(sid))throw Error('Unexpected or duplicate component artifact');
  seen.add(sid);
  if(phase2&&sid==='powered-cube'){if(passing.includes(sid))throw Error('Full-window Cube is not approved');continue;}
  const summaryFile=path.join(dir,'summary.json'),summary=fs.existsSync(summaryFile)?JSON.parse(fs.readFileSync(summaryFile)):null;
  const cube=v5||v6?sid==='powered-cube':cubeReport;
  const window=v6?V6_WINDOWS[report.admitted[sid]]:null;
  const component=v6?window.component:v5?(cube?CUBE_TRADITIONAL_V5_COMPONENT_VERSION:TRADITIONAL_V5_PHASE2_COMPONENT_VERSION):defaultComponent;
  const expectedModel=modelVersionForComponent(component);
  const s=phase2V4?summary:reportSet;
  if(v5){
   const pin=pinnedV5.find(p=>p.set_id===sid);
   if(!pin||!s||hashObject(manifest.source_archive)!==hashObject(pin.manifest.source_archive)||s.source_membership_preserved!==true||s.traditional_used_for_training!==false||s.model_version!==expectedModel||s.parent_corpus_version!==parent||s.training_mode!=='all-qualified'||s.training_cap!==null||!Number.isInteger(s.training_drafts)||s.training_drafts!==s.qualified_training_drafts||!Array.isArray(s.fold_training_ids_sha256)||s.fold_training_ids_sha256.length!==5||s.fold_training_ids_sha256.some(h=>!/^[a-f0-9]{64}$/.test(h))||s.historical_puzzle_file_sha256!==pin.manifest.puzzle_file_sha256||manifest.ledger_file_sha256!==pin.manifest.ledger_file_sha256||manifest.puzzles!==pin.manifest.puzzles)throw Error('v5 source membership or isolated training evidence changed');
   if(manifest.parent_corpus_version!==parent||manifest.source_status!==pin.status)throw Error('Invalid v5 parent/status');
  }
  if(v6){
   const pin=pinnedV6.find(p=>p.set_id===sid);
   if(!pin||!s||hashObject(manifest.source_archive)!==hashObject(pin.source_archive)||s.source_membership_preserved!==true||s.membership_origin!==pin.origin||s.traditional_used_for_training!==false||s.model_version!==expectedModel||s.parent_corpus_version!==parent||s.training_mode!=='all-qualified'||s.training_cap!==null||!Number.isInteger(s.training_drafts)||s.training_drafts!==s.qualified_training_drafts||!Array.isArray(s.fold_training_ids_sha256)||s.fold_training_ids_sha256.length!==5||s.fold_training_ids_sha256.some(h=>!/^[a-f0-9]{64}$/.test(h))||(pin.artifact&&s.historical_puzzle_file_sha256!==pin.artifact.puzzle_file_sha256))throw Error('v6 source membership or isolated training evidence changed');
   if(manifest.parent_corpus_version!==parent||manifest.admission_policy!==`${report.admitted[sid]}-v6-admission-v1`||manifest.serving_window?.first_pick!==window.first||manifest.serving_window?.last_pick!==window.last)throw Error('Unapproved v6 Traditional window');
  }
  if(!s)throw Error('Missing per-set evidence');
  if(p1p6&&(manifest.parent_corpus_version!==parent||manifest.admission_policy!==P1P6_POLICY||manifest.serving_window?.first_pick!==1||manifest.serving_window?.last_pick!==6||
   s.model_version!==expectedModel||s.parent_corpus_version!==parent||s.traditional_used_for_training!==false||s.training_mode!=='all-qualified'||s.training_cap!==null||
   !Number.isInteger(s.training_drafts)||s.training_drafts!==s.qualified_training_drafts||!Array.isArray(s.fold_training_ids_sha256)||s.fold_training_ids_sha256.length!==5||s.fold_training_ids_sha256.some(h=>!/^[a-f0-9]{64}$/.test(h))))throw Error('Unapproved restricted P1P1-P1P6 component');
  if(phase2V4) {
   if(!reportSet||summary.set!==sid||summary.model_version!==V4_CONTEXT_MODEL_VERSION||summary.parent_corpus_version!==modelVersions.v4.corpus_version||summary.traditional_used_for_training!==false)throw Error('Invalid v4 per-set evidence');
   if(summary.production_input_signature!==reportSet.production_input_signature||Number(summary.v8_parity_picks)!==Number(reportSet.v8_parity_picks)||Boolean(summary.pass)!==(reportSet.new_v4_result==='PASS'))throw Error('v4 summary differs from consolidated report');
  }
  const signature=summary?.frozen_input_signature||summary?.production_input_signature||s?.frozen_input_signature||s?.production_input_signature;
  const manifestSignature=manifest.frozen_input_signature||manifest.model_input_signature;
  if(manifest.component_version!==component||manifest.model_version!==expectedModel||manifest.model_source_event!=='PremierDraft'||manifest.source_event_type!=='TradDraft'||manifest.publication_authorized!==false||!/^[a-f0-9]{64}$/.test(signature||'')||manifestSignature!==signature)throw Error('Invalid component identity');
  if(expectedModel===V4_CONTEXT_MODEL_VERSION&&manifest.parent_corpus_version!==modelVersions.v4.corpus_version)throw Error('v4 component is not pinned to the v8 parent');
  if(summary&&!phase2V4&&!v5&&!v6&&(summary.set!==sid||summary.model_version!==expectedModel||summary.model_training_changed!==false||summary.frozen_input_signature!==manifest.frozen_input_signature))throw Error('Invalid per-set Phase 2 evidence');
  if(!manifest.source_archive?.url?.endsWith(`/draft_data_public.${cube?'Cube_-_Powered':sid.toUpperCase()}.TradDraft.csv.gz`)||!manifest.source_archive.url.startsWith('https://17lands-public.s3.amazonaws.com/analysis_data/draft_data/'))throw Error('Invalid source archive');
  for(const name of ['puzzles','trophies'])if(hash(path.join(dir,name+'.jsonl.gz'))!==manifest[name==='puzzles'?'puzzle_file_sha256':'ledger_file_sha256'])throw Error('Component checksum mismatch');
  const expectedPolicy=v5?'cube-p2p7-v5-admission-v1':cubeV4?'cube-p2p7-v4-admission-v1':'cube-p2p7-admission-v1';
  if(cube&&!v6&&(manifest.admission_policy!==expectedPolicy||manifest.serving_window?.first_pick!==2||manifest.serving_window?.last_pick!==7||!manifest.cube_snapshot?.pass))throw Error('Unapproved Cube window');
  if(cube&&v6&&!manifest.cube_snapshot?.pass)throw Error('Unapproved Cube window');
  const width=v6?window.last-window.first+1:cube||p1p6?6:8;
  const ledger=new Map();let qualified=0,included=0;
  for await(const d of records(path.join(dir,'trophies.jsonl.gz'))) {
   if(!/^[a-f0-9]{32}$/.test(d.source_draft_hash)||ledger.has(d.source_draft_hash)||d.event_type!=='TradDraft'||d.wins!==3||d.losses!==0||!['included','excluded'].includes(d.status))throw Error('Invalid Traditional source ledger');
   const q=d.qualified??true;qualified+=Number(q);included+=Number(d.status==='included');ledger.set(d.source_draft_hash,{...d,qualified:q});
  }
  if(!s.traditional_cohort||ledger.size!==s.traditional_cohort.trophy_outcomes['3-0']||qualified!==s.traditional_cohort.qualified_trophies||included*width!==manifest.puzzles)throw Error('Traditional trophy accounting mismatch');
  const groups=new Map(),ids=new Set(),deckSources=new Map();let puzzles=0,usable=0,metadataComplete=0,storedMetadataComplete=0,imagesComplete=0;
  for await(const p of records(path.join(dir,'puzzles.jsonl.gz'))) {
   const source=ledger.get(p.source_draft_hash);
   if(!validateDraftRunPuzzle(p,component)||p.set_id!==sid||ids.has(p.puzzle_id)||source?.status!=='included'||source.source_fingerprint!==p.source_fingerprint||p.player_win_rate_bucket<s.traditional_cohort.cutoff||Math.abs(p.candidates.reduce((n,c)=>n+c.model_probability,0)-1)>.00005)throw Error('Invalid component puzzle or support evidence');
   ids.add(p.puzzle_id);const prior=groups.get(p.source_draft_hash)||(cube?p.prior_picks.slice(0,1).map(c=>c.name):[]);
   if(p.pick_number!==prior.length+1||JSON.stringify(p.prior_picks.map(c=>c.name))!==JSON.stringify(prior))throw Error('Broken Traditional trajectory');
   prior.push(p.candidates.find(c=>c.id===p.historical_pick_id).name);groups.set(p.source_draft_hash,prior);
   puzzles++;usable+=Number(interestingDraftRunPuzzle(p));deckSources.set(p.source_draft_hash,(deckSources.get(p.source_draft_hash)||0)+1);
   const cards=[...p.candidates,...p.prior_picks];storedMetadataComplete+=Number(cards.every(c=>c.name&&c.rarity&&c.type_line));metadataComplete+=Number(cards.map(effectiveCardMetadata).every(c=>c.name&&c.rarity&&c.type_line));imagesComplete+=Number(cards.every(c=>c.image_url?.startsWith('https://')));
  }
  if(puzzles!==manifest.puzzles||groups.size!==included||[...groups.values()].some(p=>p.length!==width+(cube?1:0)))throw Error('Incomplete first-eight source accounting');
  const trophyDecks=await checkTrophyDecks(sid,deckSources,component);
  const health=sourceQuality(report,sid,{puzzles,usable,metadataComplete,storedMetadataComplete,imagesComplete},s);
  if(phase2&&health.ready!==passing.includes(sid))throw Error('Phase 2 pass status differs from reconstructed component health');
  prepared.push({sid,dir,ledger,health,trophyDecks,manifest:{...manifest,model_source_corpus:expectedModel===V4_CONTEXT_MODEL_VERSION?modelVersions.v4.corpus_version:parent,research_report_sha256:hash(reports[0]),qualified_trophies:qualified,included_trophies:included,excluded_trophies:ledger.size-included,source_trophies:ledger.size}});
 }
 if(!sameSet(seen,expectedSets)||!sameSet(prepared.map(s=>s.sid),preparedSets))throw Error('Complete reviewed component artifact set required');
 return prepared;
}

async function validateV7Additions(manifests,reports) {
 if(parent!==modelVersions.v7.corpus_version||reports.length||!sameSet(manifests.map(({value})=>value.id),v7AdditionSets))throw Error('Incorrect v7 addition artifact scope');
 const prepared=[];
 for(const {file,value} of manifests) {
  const sid=value.id,dir=path.dirname(file);
  const {manifest,puzzles,sources,summary}=readVerifiedAddition(dir,sid);
  const trophyDecks=await checkTrophyDecks(sid,new Map([...sources].filter(([,s])=>s.status==='included').map(([id,s])=>[id,s.puzzles])));
  prepared.push({sid,dir,manifest,ledger:sources,trophyDecks,puzzles,
   health:{ready:true,gates:{verified_candidate:true,approved_window:true},
    puzzles:summary.puzzles,usable_puzzles:puzzles.filter(interestingDraftRunPuzzle).length,eligible_by_pick:summary.eligible_by_pick}});
 }
 return prepared;
}

export async function verifyV7AdditionParentProvenance(query,s) {
 const old=modelVersions.v6;
 const result=(await query(`SELECT legacy.manifest->'full_import' AS m
  FROM corpus_set_versions target
  JOIN corpus_source_snapshots next ON next.set_id=target.set_id AND next.corpus_version=target.corpus_version
  JOIN corpus_source_snapshots previous ON previous.source_snapshot_id=next.manifest->>'v7_parent_snapshot_id'
    AND previous.set_id=next.set_id AND previous.event_type='PremierDraft'
  JOIN corpus_set_versions legacy ON legacy.set_id=previous.set_id AND legacy.corpus_version=previous.corpus_version
  JOIN draft_run_v7_difficulty_cuts cuts ON cuts.set_id=target.set_id
  WHERE target.set_id=$1 AND target.corpus_version=$2 AND next.event_type='PremierDraft'
    AND previous.corpus_version=$3 AND next.model_identity=$4 AND next.lifecycle_status IN ('Candidate','Approved')
  ORDER BY next.status_changed_at DESC LIMIT 1`,[s.sid,parent,old.corpus_version,modelVersions.v7.model_version])).rows[0];
 const base=parse(result?.m);
 if(base?.model_version!==old.model_version||base.input_signature!==s.manifest.model_input_signature)throw Error(s.sid+': staged v7 Premier parent provenance or difficulty is missing');
}

export async function verifyV7AdditionParent(query,s,artOptions) {
 await verifyV7AdditionParentProvenance(query,s);
 await checkCandidateTraditionalArt(query,s.sid,parent,s.puzzles,artOptions);
}

export async function importComponents(query,prepared) {
 const alreadyLive=new Set();
 for(const s of prepared.filter(s=>s.health.ready)) {
  const component=s.manifest.component_version,expectedModel=modelVersionForComponent(component);
  const signature=s.manifest.frozen_input_signature||s.manifest.model_input_signature;
  if(s.manifest.schema==='v7-traditional-addition-v1')await verifyV7AdditionParent(query,s);
  else {
   const base=parse((await query("SELECT manifest->'full_import' AS m FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2",[s.sid,parent])).rows[0]?.m);
   if(!expectedModel||base?.model_version!==expectedModel||base.input_signature!==signature)throw Error('Parent model evidence differs from the validated artifact');
  }
  const current=(await query('SELECT v.manifest,c.status FROM corpus_set_versions v LEFT JOIN corpus_components c ON c.set_id=v.set_id AND c.component_version=v.corpus_version WHERE v.set_id=$1 AND v.corpus_version=$2',[s.sid,component])).rows[0];
  if(current) {
   if(hashObject(parse(current.manifest))!==hashObject(s.manifest))throw Error('Existing component revision is immutable');
   if(current.status==='Live'&&s.manifest.schema==='v7-traditional-addition-v1')alreadyLive.add(s.sid);
   else if(current.status!=='Candidate')throw Error('Existing component is outside the staging lifecycle');
  }
 }
 for(const s of prepared) {
  if(alreadyLive.has(s.sid))continue;
  const component=s.manifest.component_version,expectedModel=modelVersionForComponent(component);
  if(!expectedModel)throw Error('Unsupported component identity');
  if(!s.health.ready) {
   await query("INSERT INTO corpus_sources(set_id,event_type,archive_url,archive_available,import_status,last_error) VALUES($1,'TradDraft',$2,true,'failed',$3) ON CONFLICT(set_id,event_type) DO UPDATE SET import_status='failed',last_error=EXCLUDED.last_error",[s.sid,s.manifest.source_archive.url,'Research quality gate blocked: '+Object.entries(s.health.gates).filter(([,v])=>!v).map(([k])=>k).join(', ')]);
   console.log(JSON.stringify({set:s.sid,status:'blocked before Candidate',gates:s.health.gates}));
   continue;
  }
  await query('INSERT INTO corpus_set_versions(set_id,corpus_version,manifest,last_successful_import) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT DO NOTHING',[s.sid,component,JSON.stringify(s.manifest)]);
  await query("INSERT INTO corpus_components(set_id,parent_version,component_version,event_type,model_version) VALUES($1,$2,$3,'TradDraft',$4) ON CONFLICT DO NOTHING",[s.sid,parent,component,expectedModel]);
  const insert=async batch=>{await insertTrophyBatch(query,batch,{componentVersion:component});await scoreImportedPuzzles(query,batch);};
  let batch=[];for await(const p of records(path.join(s.dir,'puzzles.jsonl.gz'))){batch.push(p);if(batch.length===250){await insert(batch);batch=[];}}if(batch.length)await insert(batch);
  const ledger=[...s.ledger.values()].map(d=>({source_draft_hash:d.source_draft_hash,event_type:'TradDraft',wins:3,losses:0,qualified:d.qualified,included:d.status==='included',puzzle_count:d.puzzles||0,exclusion_reason:d.reason||null}));
  for(let i=0;i<ledger.length;i+=1000)await query(`INSERT INTO corpus_trophy_trajectories(set_id,corpus_version,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason)
   SELECT $1,$2,x.* FROM jsonb_to_recordset($3::jsonb) x(source_draft_hash text,event_type text,wins smallint,losses smallint,qualified boolean,included boolean,puzzle_count integer,exclusion_reason text) ON CONFLICT DO NOTHING`,[s.sid,component,JSON.stringify(ledger.slice(i,i+1000))]);
  const counts=(await query(`SELECT count(*)::int n,count(*) FILTER(WHERE interesting)::int usable,count(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM draft_run_puzzle_ratings r WHERE r.puzzle_id=p.puzzle_id AND r.difficulty_version='${difficultyVersionForCorpus(component)}'))::int unrated FROM draft_run_verified_puzzles p WHERE set_id=$1 AND corpus_version=$2`,[s.sid,component])).rows[0];
  if(Number(counts.n)!==s.manifest.puzzles||Number(counts.usable)!==s.health.usable_puzzles||Number(counts.unrated))throw Error('Stored Candidate health differs from verified files');
  await query(`INSERT INTO corpus_health_checks(set_id,corpus_version,manifest_hash,gate_version,ready,report)
   SELECT set_id,corpus_version,md5(manifest::text),$3,$4::boolean,$5::jsonb FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2`,[s.sid,component,gate,s.health.ready,JSON.stringify(s.health)]);
  const a=s.manifest.source_archive;
  await query("INSERT INTO corpus_sources(set_id,event_type,archive_url,archive_available,archive_etag,archive_last_modified,import_status) VALUES($1,'TradDraft',$2,true,$3,$4,'complete') ON CONFLICT(set_id,event_type) DO UPDATE SET import_status='complete',archive_url=EXCLUDED.archive_url,archive_etag=EXCLUDED.archive_etag,archive_last_modified=EXCLUDED.archive_last_modified",[s.sid,a.url,a.etag,a.last_modified]);
  console.log(JSON.stringify({set:s.sid,status:'Candidate',ready:s.health.ready,puzzles:s.manifest.puzzles,usable:s.health.usable_puzzles,trophy_decks:s.trophyDecks}));
 }
 await refreshServingStatistics(query);
}
const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sorted(value[k])])):value;
const hashObject=value=>createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
if(process.argv[1]?.endsWith('/load-traditional-components.mjs')) {
 const prepared=await validateComponents(process.argv[3]);
 if(process.argv.includes('--validate-only'))console.log(JSON.stringify(prepared.map(s=>({set:s.sid,...s.health,trophy_decks:s.trophyDecks}))));
 else if(process.argv.includes('--preflight-v7')) {
  if(prepared.some(s=>s.manifest.schema!=='v7-traditional-addition-v1'))throw Error('Expected only v7 additions for preflight');
  const query=corpusDatabase(process.argv[2]);
  for(const s of prepared) {
   await verifyV7AdditionParent(query,s,{requireMatch:process.argv.includes('--require-all-art')});
   const row=(await query(`SELECT p.status,a.corpus_version,a.lifecycle_status FROM draft_run_environment_policy p
    LEFT JOIN corpus_source_snapshots a ON a.source_snapshot_id=p.active_snapshot_id WHERE p.set_id=$1`,[s.sid])).rows[0];
   const serving=row?.status==='Live'&&row.corpus_version===parent&&row.lifecycle_status==='Approved';
   console.log(JSON.stringify({set:s.sid,parent_staged:true,parent_serving:serving}));
   if(process.argv.includes('--require-serving')&&!serving)throw Error(s.sid+': v7 Premier is not serving');
  }
 }
 else await importComponents(corpusDatabase(process.argv[2]),prepared);
}
