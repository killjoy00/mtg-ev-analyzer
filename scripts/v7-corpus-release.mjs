// Issue #1863, v7 release step 6: stage, activate, roll back and verify the
// v7 corpus: the v7 parent (Premier) and the v7 Traditional components carried
// from every Live v6 component. Modelled on the v6 release
// (v6-corpus-cutover.mjs, v6-carry-database-environments.mjs,
// load_all_trophies.mjs, load-traditional-components.mjs,
// publish-puzzle-components.mjs) and run only by release-v7-corpus.yml after
// the owner's request file is on main.
//
//   node scripts/v7-corpus-release.mjs CONNECTION policy
//   node scripts/v7-corpus-release.mjs CONNECTION capture|stage|prepare-difficulty|verify-staged|verify-difficulty-supply CANDIDATE_DIR STATE.json
//   node scripts/v7-corpus-release.mjs CONNECTION activate|rollback|verify-active CANDIDATE_DIR STATE.json
//
// The candidate directory holds the opened candidate (catalog.json and one
// <set>.<corpus version>.jsonl per part; private, never committed or uploaded
// in clear). The state file records each set's active v10 snapshot and Live
// v6 components before staging; it is the rollback target and is sealed
// before it leaves the job. Must run from the generated rollout commit: the
// v7 corpus, scoring v4, the Map B list and the findability serving policy
// are all current there.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {difficultyVersionForCorpus,V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import difficultyPolicy from '../data/v7-difficulty-policy.json' with {type:'json'};
import {refreshServingStatistics} from '../worker/serving-statistics.mjs';
import {runPickWindows} from '../draft-run.mjs';

// Activation and rollback are the reviewed v6 statements, unchanged
// (tests/v7-release-workflows.test.mjs). Rollback also returns every Live
// component under the v7 parent to Candidate.
export const ACTIVATE_SQL=`WITH requested AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($1::jsonb)
        AS x(set_id text,target_snapshot_id text,previous_snapshot_id text)
    ), eligible AS MATERIALIZED (
      SELECT r.set_id,r.target_snapshot_id,r.previous_snapshot_id,e.status
      FROM requested r
      JOIN draft_run_environment_policy e ON e.set_id=r.set_id AND e.active_snapshot_id=r.previous_snapshot_id
      JOIN corpus_source_snapshots old ON old.source_snapshot_id=r.previous_snapshot_id
        AND old.set_id=r.set_id AND old.corpus_version=$2 AND old.lifecycle_status IN ('Approved','Candidate')
      JOIN corpus_source_snapshots target ON target.source_snapshot_id=r.target_snapshot_id
        AND target.set_id=r.set_id AND target.corpus_version=$3 AND target.lifecycle_status='Candidate'
      JOIN LATERAL (
        SELECT h.ready,h.gate_version,h.manifest_hash,h.checked_at
        FROM corpus_health_checks h WHERE h.source_snapshot_id=target.source_snapshot_id
        ORDER BY h.checked_at DESC,h.id DESC LIMIT 1
      ) h ON h.ready AND h.gate_version=$4 AND h.manifest_hash=md5(target.manifest::text)
        AND h.checked_at>now()-interval '7 days'
      WHERE e.status IN ('Live','Candidate')
    ), guard AS (
      SELECT count(*)::int n FROM eligible
      HAVING count(*)=(SELECT count(*) FROM requested) AND count(*)=$5
    ), changed AS (
      UPDATE draft_run_environment_policy e
      SET active_snapshot_id=x.target_snapshot_id,status_changed_at=now()
      FROM eligible x,guard g WHERE e.set_id=x.set_id
      RETURNING e.set_id,e.status,e.active_snapshot_id
    ), promoted AS (
      UPDATE corpus_source_snapshots s
      SET lifecycle_status='Approved',status_changed_at=now(),superseded_by=NULL
      FROM changed c WHERE c.status='Live' AND s.source_snapshot_id=c.active_snapshot_id
        AND s.lifecycle_status='Candidate'
      RETURNING s.source_snapshot_id
    ), superseded AS (
      UPDATE corpus_source_snapshots s
      SET lifecycle_status='Superseded',status_changed_at=now(),superseded_by=r.target_snapshot_id
      FROM requested r JOIN changed c ON c.set_id=r.set_id
      WHERE s.source_snapshot_id=r.previous_snapshot_id AND s.lifecycle_status IN ('Approved','Candidate')
      RETURNING s.source_snapshot_id
    ), audit AS (
      INSERT INTO corpus_status_events(set_id,auth_user_id,old_status,new_status,reason,admin_identity,source_snapshot_id,previous_source_snapshot_id)
      SELECT c.set_id,NULL,c.status,c.status,$6,$7::jsonb,c.active_snapshot_id,r.previous_snapshot_id
      FROM changed c JOIN requested r USING(set_id) RETURNING id
    )
    SELECT (SELECT count(*) FROM requested)::int requested,
      (SELECT count(*) FROM changed)::int changed,
      (SELECT count(*) FROM promoted)::int promoted,
      (SELECT count(*) FROM superseded)::int superseded,
      (SELECT count(*) FROM audit)::int audited`;

export const ROLLBACK_SQL=`WITH requested AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($1::jsonb)
        AS x(set_id text,target_snapshot_id text,previous_snapshot_id text)
    ), eligible AS MATERIALIZED (
      SELECT r.set_id,r.target_snapshot_id,r.previous_snapshot_id,e.status
      FROM requested r
      JOIN draft_run_environment_policy e ON e.set_id=r.set_id AND e.active_snapshot_id=r.target_snapshot_id
      JOIN corpus_source_snapshots target ON target.source_snapshot_id=r.target_snapshot_id
        AND target.set_id=r.set_id AND target.corpus_version=$3
      JOIN corpus_source_snapshots old ON old.source_snapshot_id=r.previous_snapshot_id
        AND old.set_id=r.set_id AND old.corpus_version=$2 AND old.lifecycle_status='Superseded'
      WHERE e.status IN ('Live','Candidate') AND target.lifecycle_status IN ('Approved','Candidate')
    ), guard AS (
      SELECT count(*)::int n FROM eligible
      HAVING count(*)=(SELECT count(*) FROM requested) AND count(*)=$4
    ), changed AS (
      UPDATE draft_run_environment_policy e
      SET active_snapshot_id=x.previous_snapshot_id,status_changed_at=now()
      FROM eligible x,guard g WHERE e.set_id=x.set_id
      RETURNING e.set_id,e.status,e.active_snapshot_id
    ), restored AS (
      UPDATE corpus_source_snapshots s
      SET lifecycle_status=CASE WHEN c.status='Live' THEN 'Approved' ELSE 'Candidate' END,
        status_changed_at=now(),superseded_by=NULL
      FROM changed c WHERE s.source_snapshot_id=c.active_snapshot_id
      RETURNING s.source_snapshot_id
    ), staged AS (
      UPDATE corpus_source_snapshots s SET lifecycle_status='Candidate',status_changed_at=now(),superseded_by=NULL
      FROM requested r JOIN changed c ON c.set_id=r.set_id
      WHERE s.source_snapshot_id=r.target_snapshot_id
      RETURNING s.source_snapshot_id
    ), components AS (
      UPDATE corpus_components SET status='Candidate',status_changed_at=now()
      WHERE parent_version=$3 AND status='Live' RETURNING component_version
    ), audit AS (
      INSERT INTO corpus_status_events(set_id,auth_user_id,old_status,new_status,reason,admin_identity,source_snapshot_id,previous_source_snapshot_id)
      SELECT c.set_id,NULL,c.status,c.status,$5,$6::jsonb,c.active_snapshot_id,r.target_snapshot_id
      FROM changed c JOIN requested r USING(set_id) RETURNING id
    )
    SELECT (SELECT count(*) FROM requested)::int requested,
      (SELECT count(*) FROM changed)::int changed,
      (SELECT count(*) FROM restored)::int restored,
      (SELECT count(*) FROM staged)::int staged,
      (SELECT count(*) FROM components)::int components_paused,
      (SELECT count(*) FROM audit)::int audited`;

const sha256=value=>createHash('sha256').update(value).digest('hex');
const parse=value=>typeof value==='string'?JSON.parse(value):value;
const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;

// Pure checks, unit-tested in tests/v7-release-workflows.test.mjs.
export function validateCandidate(catalog,{corpusVersion,parentVersion,modelVersion,components,mapBCorpora,servingPolicyVersion,findabilityPolicy}) {
  if(catalog?.format_version!=='v7-corpus-candidate-2')throw Error('Unknown v7 candidate format.');
  if(catalog.corpus_version!==corpusVersion||catalog.model_version!==modelVersion)throw Error('The release commit does not declare this candidate as the current corpus.');
  if(catalog.parent_corpus_version!==parentVersion)throw Error('Candidate parent is not the current release parent.');
  if(JSON.stringify(catalog.components)!==JSON.stringify(components))throw Error('Candidate components differ from the release commit.');
  const listed=[corpusVersion,...Object.values(components)];
  if(listed.some(v=>!mapBCorpora.includes(v)))throw Error('The release commit does not list every v7 version for Map B.');
  if(servingPolicyVersion!==findabilityPolicy)throw Error('The release commit does not pin the findability serving policy.');
  if(catalog.score_records_not_carried!==0)throw Error('Score records were left out of the candidate.');
  const parts=catalog.parts;
  if(!Array.isArray(parts)||!parts.length)throw Error('Candidate parts are missing.');
  const keys=new Set();
  for(const part of parts) {
    const key=part.set_id+'|'+part.corpus_version;
    if(keys.has(key))throw Error('Duplicate candidate part.');
    keys.add(key);
    if(!/^[a-z0-9-]+$/.test(part.set_id||'')||part.file!==`${part.set_id}.${part.corpus_version}.jsonl`||!/^[a-f0-9]{64}$/.test(part.sha256||''))throw Error('Unsafe candidate entry.');
    if(part.kind==='parent'?part.corpus_version!==corpusVersion||part.source_corpus_version!==parentVersion
      :part.kind!=='component'||components[part.source_corpus_version]!==part.corpus_version)throw Error('Candidate part identity is invalid.');
    if(part.unscored||part.grade_mismatches||!(part.built>0)||part.built!==part.parents)throw Error(`${part.set_id} ${part.corpus_version}: candidate is incomplete.`);
  }
  for(const part of parts.filter(p=>p.kind==='component'))
    if(!keys.has(part.set_id+'|'+corpusVersion))throw Error(part.set_id+': a component needs its parent part.');
  return catalog;
}
export function cutoverMapping(catalog,state,targetSnapshot) {
  const before=new Map((state?.environment||[]).map(e=>[e.set_id,e]));
  const mapping=catalog.parts.filter(part=>part.kind==='parent').map(part=>{
    const previous=before.get(part.set_id);
    if(!previous?.active_snapshot_id)throw Error('No captured v10 snapshot for '+part.set_id);
    return {set_id:part.set_id,previous_snapshot_id:previous.active_snapshot_id,target_snapshot_id:targetSnapshot(previous.active_snapshot_id)};
  }).sort((a,b)=>a.set_id.localeCompare(b.set_id));
  if(new Set(mapping.map(x=>x.target_snapshot_id)).size!==mapping.length)throw Error('Duplicate v7 snapshot identity.');
  return mapping;
}
// Every Live v6 component captured before staging must be carried, and only those.
export function componentPlan(catalog,state) {
  const parts=catalog.parts.filter(part=>part.kind==='component');
  const live=(state?.components||[]).map(c=>`${c.set_id}|${c.component_version}`).sort();
  const carried=parts.map(part=>`${part.set_id}|${part.source_corpus_version}`).sort();
  if(JSON.stringify(live)!==JSON.stringify(carried))throw Error('The candidate does not carry exactly the Live v6 Traditional components.');
  return parts;
}
export function carriedComponentManifest(source,{component,parentVersion,modelVersion,sourceComponent,sha256}) {
  const {full_import,...manifest}=source||{};
  return {...manifest,component_version:component,model_version:modelVersion,parent_corpus_version:parentVersion,
    v7_source_component:sourceComponent,v7_candidate_sha256:sha256};
}

async function* jsonLines(file) {
  const lines=readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity});
  for await(const line of lines)if(line.trim())yield JSON.parse(line);
}

// At most seven sources have been used when the last pick is drawn. The
// custom selector additionally requires 16 distinct medium and hard sources
// from P1P2 to P1P8, and uses P1P2 twice if P1P1 has insufficient coverage.
export function difficultySupply(live,rows) {
  const groups=new Map(rows.map(r=>[`${r.set_id}:${r.pick_number}:${r.band}`,r]));
  return live.map(setId=>{
    const cube=setId==='powered-cube';
    const available=(pick,band)=>Number(groups.get(`${setId}:${pick}:${band}`)?.sources||0);
    const opensAtTwo=!cube&&['medium','hard'].some(b=>available(1,b)<16);
    const windows=runPickWindows(cube?'powered-cube':'mixed',undefined,opensAtTwo?2:1);
    const missing=[],counts=[];
    for(const [round,[pick]] of windows.entries()) {
      const bands=new Set(round<difficultyPolicy.early_bands.length?difficultyPolicy.early_bands:difficultyPolicy.late_bands);
      for(const band of bands) {
        const sources=available(pick,band);
        if(sources<8)missing.push({round:round+1,pick,band,sources,required:8});
      }
      if(!cube)for(const band of ['medium','hard']) {
        const sources=available(pick,band);
        if(sources<16)missing.push({round:round+1,pick,band,sources,required:16});
      }
      counts.push({pick,bands:Object.fromEntries(['easy','medium','hard'].map(b=>{
        const row=groups.get(`${setId}:${pick}:${b}`);
        return [b,{sources:Number(row?.sources||0),puzzles:Number(row?.puzzles||0),traditional:Number(row?.traditional||0)}];
      }))});
    }
    return {set_id:setId,opening_pick:windows[0][0],counts,missing};
  });
}

async function main() {
  const [connection,action,candidateRoot,stateFile]=process.argv.slice(2);
  const actions=['policy','capture','stage','prepare-difficulty','verify-staged','verify-difficulty-supply','activate','rollback','verify-active'];
  if(!connection||!actions.includes(action))throw Error('Usage: node scripts/v7-corpus-release.mjs CONNECTION '+actions.join('|')+' [CANDIDATE_DIR STATE.json]');
  const draftRun=await import('../draft-run.mjs');
  const serving=await import('../serving-quality.mjs');
  const {v7SnapshotId,V7_RELEASE}=await import('./v7-corpus.mjs');
  const {TRADITIONAL_GATE_VERSION}=await import('../corpus-components.mjs');
  const {corpusDatabase}=await import('./neon-corpus-db.mjs');
  const query=corpusDatabase(connection);
  const PARENT=V7_RELEASE.parentVersion,TARGET=draftRun.DRAFT_RUN_CORPUS_VERSION,MODEL=V7_RELEASE.modelVersion;
  if(TARGET!==V7_RELEASE.version||draftRun.V6_CORPUS_VERSION!==PARENT)throw Error('Run from the generated v7 rollout commit.');

  // The v7 serving policy row: written once from serving-quality.mjs, then
  // verified equal. A differing recorded row is never overwritten.
  async function recordPolicy() {
    const row=serving.servingPolicyRow(serving.FINDABILITY_SERVING_POLICY_VERSION);
    await query(`INSERT INTO draft_run_serving_policies(policy_version,minimum_target_support_ratio,minimum_findability,minimum_candidates)
      VALUES($1,$2,$3,$4) ON CONFLICT(policy_version) DO NOTHING`,
      [row.policy_version,row.minimum_target_support_ratio,row.minimum_findability,row.minimum_candidates]);
    const stored=(await query('SELECT policy_version,minimum_target_support_ratio,minimum_findability,minimum_candidates FROM draft_run_serving_policies WHERE policy_version=$1',[row.policy_version])).rows[0];
    const normal=r=>({policy_version:r.policy_version,minimum_target_support_ratio:r.minimum_target_support_ratio==null?null:Number(r.minimum_target_support_ratio),
      minimum_findability:r.minimum_findability==null?null:Number(r.minimum_findability),minimum_candidates:r.minimum_candidates==null?null:Number(r.minimum_candidates)});
    if(JSON.stringify(normal(stored||{}))!==JSON.stringify(row))throw Error('The recorded v7 serving policy differs from serving-quality.mjs; record a new version instead.');
    return row;
  }
  if(action==='policy'){console.log(JSON.stringify({serving_policy:await recordPolicy()}));return;}

  if(!candidateRoot||!stateFile)throw Error('CANDIDATE_DIR and STATE.json are required.');
  const catalog=validateCandidate(JSON.parse(fs.readFileSync(path.join(candidateRoot,'catalog.json'),'utf8')),{
    corpusVersion:TARGET,parentVersion:PARENT,modelVersion:MODEL,components:V7_RELEASE.components,mapBCorpora:draftRun.DRAFT_RUN_MAP_B_CORPORA,
    servingPolicyVersion:serving.SERVING_POLICY_VERSION,findabilityPolicy:serving.FINDABILITY_SERVING_POLICY_VERSION});
  for(const part of catalog.parts)
    if(sha256(fs.readFileSync(path.join(candidateRoot,part.file)))!==part.sha256)throw Error(`Candidate checksum mismatch: ${part.set_id} ${part.corpus_version}`);
  const parentParts=catalog.parts.filter(part=>part.kind==='parent');
  const ids=parentParts.map(part=>part.set_id);
  const pgArray=values=>'{'+values.map(v=>'"'+v+'"').join(',')+'}';
  const environment=async()=>(await query(`SELECT p.set_id,p.status,p.active_snapshot_id,s.corpus_version,s.lifecycle_status,s.schema_version
    FROM draft_run_environment_policy p JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id
    WHERE p.set_id=ANY($1::text[]) ORDER BY p.set_id`,[pgArray(ids)])).rows;
  const liveComponents=async parent=>(await query(`SELECT set_id,component_version,status FROM corpus_components
    WHERE parent_version=$1 AND status='Live' ORDER BY set_id,component_version`,[parent])).rows;

  if(action==='capture') {
    const rows=await environment();
    if(rows.length!==ids.length||rows.some(r=>r.corpus_version!==PARENT||r.schema_version==='historical-frozen'))
      throw Error('Every candidate set must be active on a first-class v10 snapshot before staging.');
    const components=(await liveComponents(PARENT)).map(({set_id,component_version})=>({set_id,component_version}));
    const state={parent_corpus_version:PARENT,corpus_version:TARGET,captured_at:new Date().toISOString(),
      environment:rows.map(({set_id,status,active_snapshot_id})=>({set_id,status,active_snapshot_id})),components};
    componentPlan(catalog,state);
    fs.writeFileSync(stateFile,JSON.stringify(state,null,2)+'\n',{mode:0o600});
    console.log(JSON.stringify({captured_sets:rows.length,captured_components:components.length}));
    return;
  }
  const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  if(state.parent_corpus_version!==PARENT||state.corpus_version!==TARGET)throw Error('State file is for another release.');
  const mapping=cutoverMapping(catalog,state,parent=>v7SnapshotId(TARGET,parent));
  const componentParts=componentPlan(catalog,state);
  const partFor=setId=>parentParts.find(part=>part.set_id===setId);

  if(action==='stage') {
    await recordPolicy();
    const {insertTrophyBatch}=await import('../worker/trophy-import.mjs');
    const {scoreImportedPuzzles}=await import('./score-puzzle-selection.mjs');
    const {checkTrophyDecks,sourcePuzzleCounts}=await import('./trophy-deck-coverage.mjs');
    const {registerHealthyCandidate}=await import('./corpus-candidate.mjs');
    const {CORPUS_GATE_VERSION}=await import('../corpus-quality.mjs');
    // Every file is checked, decklists included, before any write.
    for(const part of catalog.parts) {
      const puzzles=[];
      for await(const puzzle of jsonLines(path.join(candidateRoot,part.file))) {
        if(puzzle.set_id!==part.set_id||puzzle.corpus_version!==part.corpus_version||puzzle.model_version!==MODEL
          ||(part.kind==='component'&&puzzle.parent_corpus_version!==TARGET))throw Error(`${part.set_id} ${part.corpus_version}: candidate puzzle identity mismatch`);
        puzzles.push(puzzle);
      }
      if(puzzles.length!==part.built)throw Error(`${part.set_id} ${part.corpus_version}: candidate count mismatch`);
      await checkTrophyDecks(part.set_id,sourcePuzzleCounts(puzzles),`${part.corpus_version} ${part.set_id}`);
    }
    for(const item of mapping) {
      const part=partFor(item.set_id);
      // Baseline row: the v10 manifest, carried (v6-carry-database-environments.mjs).
      const parentRow=(await query('SELECT manifest FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2',[item.set_id,PARENT])).rows[0];
      if(!parentRow)throw Error(item.set_id+': no v10 baseline row');
      const {full_import,...manifest}=parse(parentRow.manifest);
      await query(`INSERT INTO corpus_set_versions(set_id,corpus_version,manifest) VALUES($1,$2,$3::jsonb) ON CONFLICT(set_id,corpus_version) DO NOTHING`,
        [item.set_id,TARGET,JSON.stringify(manifest)]);
      const stored=(await query('SELECT manifest FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2',[item.set_id,TARGET])).rows[0];
      const {full_import:ignored,...storedManifest}=parse(stored.manifest);
      if(JSON.stringify(sorted(storedManifest))!==JSON.stringify(sorted(manifest)))throw Error(item.set_id+': existing v7 baseline differs from the carried v10 baseline');
      // Derived snapshot: the parent's source identity under the v7 corpus and model.
      await query(`INSERT INTO corpus_source_snapshots(source_snapshot_id,set_id,event_type,corpus_version,schema_version,draft_sha256,game_sha256,
          draft_etag,game_etag,draft_last_modified,game_last_modified,importer_identity,model_identity,manifest,lifecycle_status)
        SELECT $1,set_id,event_type,$3,schema_version,draft_sha256,game_sha256,draft_etag,game_etag,draft_last_modified,game_last_modified,
          importer_identity,$4,manifest||jsonb_build_object('v7_parent_snapshot_id',source_snapshot_id,'v7_candidate_sha256',$5::text),'Blocked'
        FROM corpus_source_snapshots WHERE source_snapshot_id=$2 AND set_id=$6 AND corpus_version=$7
        ON CONFLICT(source_snapshot_id) DO NOTHING`,
        [item.target_snapshot_id,item.previous_snapshot_id,TARGET,MODEL,part.sha256,item.set_id,PARENT]);
      const snapshot=(await query('SELECT lifecycle_status,manifest FROM corpus_source_snapshots WHERE source_snapshot_id=$1 AND set_id=$2 AND corpus_version=$3',
        [item.target_snapshot_id,item.set_id,TARGET])).rows[0];
      if(!snapshot)throw Error(item.set_id+': v7 snapshot was not created');
      if(parse(snapshot.manifest).v7_candidate_sha256!==part.sha256)throw Error(item.set_id+': an existing v7 snapshot holds another candidate');
      if(snapshot.lifecycle_status==='Blocked') {
        let batch=[];
        const flush=async()=>{if(!batch.length)return;await insertTrophyBatch(query,batch,{sourceSnapshotId:item.target_snapshot_id});await scoreImportedPuzzles(query,batch);batch=[];};
        for await(const puzzle of jsonLines(path.join(candidateRoot,part.file))){batch.push(puzzle);if(batch.length===250)await flush();}
        await flush();
        await query(`INSERT INTO corpus_source_snapshot_trajectories(source_snapshot_id,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason)
          SELECT $1,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason
          FROM corpus_source_snapshot_trajectories WHERE source_snapshot_id=$2 ON CONFLICT DO NOTHING`,[item.target_snapshot_id,item.previous_snapshot_id]);
        await query(`INSERT INTO corpus_source_exclusions(set_id,corpus_version,source_draft_hash,reason,evidence)
          SELECT set_id,$2,source_draft_hash,reason,evidence FROM corpus_source_exclusions WHERE set_id=$1 AND corpus_version=$3
          ON CONFLICT DO NOTHING`,[item.set_id,TARGET,PARENT]);
      }
      // Health: the v10 snapshot's latest ready corpus health, carried after
      // exact checks of the staged rows (check-corpus-health.mjs scans direct
      // imports and skips derived v7 snapshots). Promotion to Candidate uses
      // the same rule as every health check (corpus-candidate.mjs).
      const n=(await query(`SELECT count(*)::int n,count(*) FILTER(WHERE interesting)::int usable,
          count(*) FILTER(WHERE r.puzzle_id IS NULL)::int unrated,count(*) FILTER(WHERE r.puzzle_id IS NOT NULL AND r.findability IS NULL)::int no_findability
        FROM draft_run_verified_puzzles p LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='support-ratio-v1'
        WHERE p.set_id=$1 AND p.corpus_version=$2 AND p.source_snapshot_id=$3`,[item.set_id,TARGET,item.target_snapshot_id])).rows[0];
      if(Number(n.n)!==part.built)throw Error(item.set_id+': staged count does not match the candidate');
      const prior=(await query(`SELECT ready,gate_version,report FROM corpus_health_checks WHERE source_snapshot_id=$1
        ORDER BY checked_at DESC,id DESC LIMIT 1`,[item.previous_snapshot_id])).rows[0];
      if(!(prior?.ready===true||prior?.ready==='t')||prior.gate_version!==CORPUS_GATE_VERSION)throw Error(item.set_id+': the v10 snapshot has no ready corpus health check');
      const ready=Number(n.unrated)===0&&Number(n.no_findability)===0;
      await query(`INSERT INTO corpus_health_checks(set_id,corpus_version,source_snapshot_id,manifest_hash,gate_version,ready,report)
        SELECT set_id,corpus_version,source_snapshot_id,md5(manifest::text),$2,$3::boolean,$4::jsonb FROM corpus_source_snapshots WHERE source_snapshot_id=$1`,
        [item.target_snapshot_id,CORPUS_GATE_VERSION,ready,JSON.stringify({carried_from:item.previous_snapshot_id,source_report:parse(prior.report),
          v7:{puzzles:Number(n.n),usable_puzzles:Number(n.usable),unrated:Number(n.unrated),missing_findability:Number(n.no_findability)}})]);
      if(!ready)throw Error(item.set_id+': staged ratings or findability are incomplete');
      if(snapshot.lifecycle_status==='Blocked') {
        const hash=(await query('SELECT md5(manifest::text) h FROM corpus_source_snapshots WHERE source_snapshot_id=$1',[item.target_snapshot_id])).rows[0].h;
        await registerHealthyCandidate(query,item.set_id,hash,item.target_snapshot_id);
      }
      const lifecycle=(await query('SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$1',[item.target_snapshot_id])).rows[0]?.lifecycle_status;
      if(!['Candidate','Approved'].includes(lifecycle))throw Error(`${item.set_id}: v7 snapshot is ${lifecycle} after its health check`);
      console.log(JSON.stringify({set:item.set_id,staged:Number(n.n),lifecycle}));
    }
    // Traditional: each Live v6 component is carried as a Candidate v7
    // component under the v7 parent (load-traditional-components.mjs pattern).
    // Its gates are the v6 component's latest ready health check; the stored
    // counts must match the candidate exactly.
    for(const part of componentParts) {
      const source=(await query(`SELECT v.manifest,h.ready,h.report,h.gate_version FROM corpus_components c
        JOIN corpus_set_versions v ON v.set_id=c.set_id AND v.corpus_version=c.component_version
        LEFT JOIN LATERAL(SELECT * FROM corpus_health_checks q WHERE q.set_id=c.set_id AND q.corpus_version=c.component_version
          ORDER BY checked_at DESC,id DESC LIMIT 1) h ON true
        WHERE c.set_id=$1 AND c.component_version=$2 AND c.parent_version=$3 AND c.status='Live'`,[part.set_id,part.source_corpus_version,PARENT])).rows[0];
      if(!source)throw Error(`${part.set_id}: ${part.source_corpus_version} is not Live under the v10 parent`);
      if(!(source.ready===true||source.ready==='t')||source.gate_version!==TRADITIONAL_GATE_VERSION)throw Error(`${part.set_id}: ${part.source_corpus_version} has no ready Traditional health check`);
      const manifest=carriedComponentManifest(parse(source.manifest),{component:part.corpus_version,parentVersion:TARGET,modelVersion:MODEL,
        sourceComponent:part.source_corpus_version,sha256:part.sha256});
      await query('INSERT INTO corpus_set_versions(set_id,corpus_version,manifest,last_successful_import) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT DO NOTHING',
        [part.set_id,part.corpus_version,JSON.stringify(manifest)]);
      const stored=(await query('SELECT manifest FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2',[part.set_id,part.corpus_version])).rows[0];
      if(JSON.stringify(sorted(parse(stored.manifest)))!==JSON.stringify(sorted(manifest)))throw Error(`${part.set_id}: an existing ${part.corpus_version} manifest differs`);
      await query("INSERT INTO corpus_components(set_id,parent_version,component_version,event_type,model_version) VALUES($1,$2,$3,'TradDraft',$4) ON CONFLICT DO NOTHING",
        [part.set_id,TARGET,part.corpus_version,MODEL]);
      const row=(await query('SELECT status,parent_version FROM corpus_components WHERE set_id=$1 AND component_version=$2',[part.set_id,part.corpus_version])).rows[0];
      if(row?.parent_version!==TARGET)throw Error(`${part.set_id}: ${part.corpus_version} belongs to another parent`);
      if(row.status==='Candidate') {
        let batch=[];
        const flush=async()=>{if(!batch.length)return;await insertTrophyBatch(query,batch,{componentVersion:part.corpus_version});await scoreImportedPuzzles(query,batch);batch=[];};
        for await(const puzzle of jsonLines(path.join(candidateRoot,part.file))){batch.push(puzzle);if(batch.length===250)await flush();}
        await flush();
        await query(`INSERT INTO corpus_trophy_trajectories(set_id,corpus_version,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason)
          SELECT set_id,$2,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason
          FROM corpus_trophy_trajectories WHERE set_id=$1 AND corpus_version=$3 ON CONFLICT DO NOTHING`,[part.set_id,part.corpus_version,part.source_corpus_version]);
        await query(`INSERT INTO corpus_source_exclusions(set_id,corpus_version,source_draft_hash,reason,evidence)
          SELECT set_id,$2,source_draft_hash,reason,evidence FROM corpus_source_exclusions WHERE set_id=$1 AND corpus_version=$3
          ON CONFLICT DO NOTHING`,[part.set_id,part.corpus_version,part.source_corpus_version]);
      } else if(row.status!=='Live')throw Error(`${part.set_id}: ${part.corpus_version} is ${row.status}`);
      const n=(await query(`SELECT count(*)::int n,count(*) FILTER(WHERE interesting)::int usable,
          count(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM draft_run_puzzle_ratings r WHERE r.puzzle_id=p.puzzle_id AND r.difficulty_version='support-ratio-v1'))::int unrated
        FROM draft_run_verified_puzzles p WHERE set_id=$1 AND corpus_version=$2`,[part.set_id,part.corpus_version])).rows[0];
      const ready=Number(n.n)===part.built&&Number(n.unrated)===0;
      await query(`INSERT INTO corpus_health_checks(set_id,corpus_version,manifest_hash,gate_version,ready,report)
        SELECT set_id,corpus_version,md5(manifest::text),$3,$4::boolean,$5::jsonb FROM corpus_set_versions WHERE set_id=$1 AND corpus_version=$2`,
        [part.set_id,part.corpus_version,TRADITIONAL_GATE_VERSION,ready,JSON.stringify({carried_from:part.source_corpus_version,
          source_report:parse(source.report),v7:{puzzles:Number(n.n),usable_puzzles:Number(n.usable),unrated:Number(n.unrated)}})]);
      if(!ready)throw Error(`${part.set_id}: staged ${part.corpus_version} does not match the candidate`);
      console.log(JSON.stringify({set:part.set_id,component:part.corpus_version,staged:Number(n.n),status:row.status}));
    }
    await prepareDifficulty();
    return;
  }

  async function prepareDifficulty() {
    let inserted=0;
    for(const setId of ids) {
      const counts=(await query('SELECT pack1_prepare_v7_difficulty($1,$2::float8,$3::float8)::int inserted',
        [setId,difficultyPolicy.hard_quantile,difficultyPolicy.easy_quantile])).rows[0];
      inserted+=Number(counts.inserted);
    }
    await refreshServingStatistics(query);
    await query('ANALYZE public.draft_run_puzzle_ratings (findability)');
    console.log(JSON.stringify({difficulty_version:V7_DIFFICULTY_VERSION,ratings_inserted:inserted}));
  }

  // Every staged byte equals the candidate; the independent readback also
  // checks the new rating against its stored probability and pinned cuts.
  async function verifyPart(part,where,params) {
    const expected=new Map();
    for await(const puzzle of jsonLines(path.join(candidateRoot,part.file)))expected.set(puzzle.puzzle_id,sha256(JSON.stringify(sorted(puzzle))));
    let after='',seen=0;
    for(;;) {
      const rows=(await query(`SELECT p.puzzle_id,p.payload,r.findability,pack1_trophy_findability(p.payload) expected_findability,r.rating,
          pack1_v7_difficulty_rating(r.findability,c.hard_findability,c.easy_findability) expected_rating
        FROM draft_run_verified_puzzles p
        LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='${V7_DIFFICULTY_VERSION}'
        LEFT JOIN draft_run_v7_difficulty_cuts c ON c.set_id=p.set_id
        WHERE ${where} AND p.puzzle_id>$${params.length+1} ORDER BY p.puzzle_id LIMIT 2000`,[...params,after])).rows;
      if(!rows.length)break;
      for(const row of rows) {
        if(expected.get(row.puzzle_id)!==sha256(JSON.stringify(sorted(parse(row.payload)))))throw Error(`${part.set_id} ${part.corpus_version}: a staged payload differs from the candidate`);
        if(row.findability==null||Number(row.findability)!==Number(row.expected_findability))throw Error(`${part.set_id} ${part.corpus_version}: findability is missing or differs from the payload`);
        if(row.rating==null||row.expected_rating==null||Number(row.rating)!==Number(row.expected_rating))
          throw Error(`${part.set_id} ${part.corpus_version}: the difficulty rating is missing or incorrect`);
        seen++;
      }
      after=rows.at(-1).puzzle_id;
    }
    if(seen!==expected.size)throw Error(`${part.set_id} ${part.corpus_version}: staged puzzle count differs from the candidate`);
  }
  async function verifyStaged(lifecycles,componentStatus) {
    for(const item of mapping) {
      const snapshot=(await query('SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$1',[item.target_snapshot_id])).rows[0];
      if(!lifecycles.includes(snapshot?.lifecycle_status))throw Error(`${item.set_id}: v7 snapshot is ${snapshot?.lifecycle_status||'missing'}, expected ${lifecycles.join(' or ')}`);
      await verifyPart(partFor(item.set_id),'p.source_snapshot_id=$1',[item.target_snapshot_id]);
    }
    const env=new Map((await environment()).map(row=>[row.set_id,row.status]));
    for(const part of componentParts) {
      const row=(await query('SELECT status FROM corpus_components WHERE set_id=$1 AND component_version=$2 AND parent_version=$3',[part.set_id,part.corpus_version,TARGET])).rows[0];
      const wanted=componentStatus(env.get(part.set_id));
      if(!wanted.includes(row?.status))throw Error(`${part.set_id}: ${part.corpus_version} is ${row?.status||'missing'}, expected ${wanted.join(' or ')}`);
      await verifyPart(part,'p.set_id=$1 AND p.corpus_version=$2',[part.set_id,part.corpus_version]);
    }
    return {verified:true,sets:mapping.length,components:componentParts.length};
  }
  const staged=()=>['Candidate'];
  // After activation a component serves only where its environment is Live.
  const published=status=>status==='Live'?['Live']:['Candidate'];
  if(action==='verify-difficulty-supply') {
    const live=(await query("SELECT set_id FROM draft_run_environment_policy WHERE status='Live' AND (regular_run OR set_id='powered-cube') ORDER BY set_id")).rows.map(r=>r.set_id);
    const parts=[...mapping.map(m=>({set_id:m.set_id,corpus_version:TARGET,snapshot:m.target_snapshot_id})),
      ...componentParts.map(p=>({set_id:p.set_id,corpus_version:p.corpus_version,snapshot:null}))];
    const rows=(await query(`WITH parts AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb) AS t(set_id text,corpus_version text,snapshot text)
      )
      SELECT p.set_id,p.pick_number,r.band,count(*)::int puzzles,
        count(*) FILTER(WHERE p.corpus_version<>$2)::int traditional,
        count(DISTINCT p.source_draft_hash)::int sources
      FROM parts t JOIN draft_run_verified_puzzles p ON p.set_id=t.set_id AND p.corpus_version=t.corpus_version
        AND (t.snapshot IS NULL OR p.source_snapshot_id=t.snapshot)
      JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=$3
      WHERE p.set_id=ANY($4::text[]) AND p.interesting AND p.pack_number=1 AND p.candidate_count>=4 AND r.findability>=.12
        AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id
          AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
        AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
          WHERE m.puzzle_id=p.puzzle_id AND q.removed)
      GROUP BY p.set_id,p.pick_number,r.band ORDER BY p.set_id,p.pick_number,r.band`,
      [JSON.stringify(parts),TARGET,V7_DIFFICULTY_VERSION,pgArray(live)])).rows;
    const formats=difficultySupply(live,rows);
    const short=formats.filter(f=>f.missing.length).map(f=>f.set_id);
    console.log(JSON.stringify({difficulty_version:V7_DIFFICULTY_VERSION,formats,short}));
    if(short.length)throw Error('Difficulty inventory is incomplete for '+short.join(', '));
    return;
  }
  if(action==='prepare-difficulty') {
    const rows=await environment();
    if(rows.length!==mapping.length||rows.some(r=>r.corpus_version!==PARENT))
      throw Error('Difficulty preparation requires an inactive v7 candidate.');
    await prepareDifficulty();
    console.log(JSON.stringify(await verifyStaged(['Candidate'],staged)));
    return;
  }
  if(action==='verify-staged'){console.log(JSON.stringify(await verifyStaged(['Candidate'],staged)));return;}

  const {CORPUS_GATE_VERSION}=await import('../corpus-quality.mjs');
  const readiness=await import('../worker/corpus-readiness.mjs');
  async function parentReady(parent,policy) {
    const row=(await query(`SELECT rv.revision::text revision,j.state,
        (j.revision=rv.revision AND j.state='ready' AND s.id IS NOT NULL) ready
      FROM draft_run_serving_revision rv
      LEFT JOIN draft_run_readiness_keys k ON k.corpus_version=$1 AND k.difficulty_version=$2
        AND k.serving_policy_version=$3 AND k.cache_schema=$4
      LEFT JOIN draft_run_readiness_jobs j ON j.key_id=k.id AND j.revision=rv.revision
      LEFT JOIN draft_run_serving_snapshots s ON s.id=j.cache_snapshot_id AND s.revision=rv.revision
      WHERE rv.singleton`,[parent,difficultyVersionForCorpus(parent),policy,readiness.READINESS_CACHE_SCHEMA])).rows[0];
    return {...row,ready:row?.ready===true||row?.ready==='t'};
  }
  async function pointersAt(expected) {
    const rows=await environment();
    if(rows.length!==mapping.length)return false;
    return rows.every(row=>{
      const item=mapping.find(x=>x.set_id===row.set_id);
      const wanted=expected==='target'?item.target_snapshot_id:item.previous_snapshot_id;
      return row.active_snapshot_id===wanted&&row.corpus_version===(expected==='target'?TARGET:PARENT)
        &&(row.status!=='Live'||row.lifecycle_status==='Approved');
    });
  }
  async function verifyPointers(expected) {
    if(!await pointersAt(expected))throw Error(`Active pointers are not all at the expected ${expected} snapshots.`);
  }
  // The v10 runtime (bridge) keeps serving under the v6 policy until replaced.
  const bridge=()=>parentReady(PARENT,serving.IMPLIED_SCORE_SERVING_POLICY_VERSION);
  if(action==='verify-active') {
    await verifyStaged(['Approved','Candidate'],published);
    await verifyPointers('target');
    const [v10,v7]=await Promise.all([bridge(),parentReady(TARGET,serving.SERVING_POLICY_VERSION)]);
    if(!v7.ready)throw Error('v7 readiness is not ready after activation.');
    console.log(JSON.stringify({verified:true,v10_bridge_ready:v10.ready,v7_ready:v7.ready,sets:mapping.length,components:componentParts.length}));
    return;
  }
  const {verifyCorpusPublicationToken,CORPUS_PUBLICATION_AUDIENCE}=await import('../worker/trophy-import-auth.mjs');
  const endpoint=new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL||'');
  endpoint.searchParams.set('audience',CORPUS_PUBLICATION_AUDIENCE);
  const token=await fetch(endpoint,{headers:{authorization:`Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN||''}`},signal:AbortSignal.timeout(10000)});
  if(!token.ok)throw Error('Administrative workflow identity unavailable');
  const identity=await verifyCorpusPublicationToken((await token.json()).value);
  const reason=`Owner-approved v7 ${action}; candidate run ${process.env.V7_CANDIDATE_RUN_ID||'unknown'}, workflow run ${identity.run_id}`;
  const mapJson=JSON.stringify(mapping);
  if(action==='activate') {
    let result={resumed:true};
    if(await pointersAt('target')) {
      // A re-run after a committed swap publishes what is left; pointers stay.
      await verifyStaged(['Approved','Candidate'],status=>status==='Live'?['Candidate','Live']:['Candidate']);
    } else {
      await verifyStaged(['Candidate'],staged);
      result=(await query(ACTIVATE_SQL,[mapJson,PARENT,TARGET,CORPUS_GATE_VERSION,mapping.length,reason,JSON.stringify(identity)])).rows[0];
      if(Number(result?.changed)!==mapping.length||Number(result?.superseded)!==mapping.length||Number(result?.audited)!==mapping.length)
        throw Error('Cross-version activation compare-and-swap failed: '+JSON.stringify(result));
    }
    await readiness.registerServingReadiness(query);
    let ready=await readiness.awaitServingReadiness(query);
    if(!ready.ready)throw Error('v7 activation committed but readiness is not ready: '+JSON.stringify({state:ready.state}));
    await verifyPointers('target');
    // Publish each carried Traditional component under a Live environment,
    // through the reviewed admin transition (publish-puzzle-components.mjs).
    const {handleCorpusAdmin}=await import('../worker/corpus-admin.mjs');
    const env=new Map((await environment()).map(row=>[row.set_id,row.status]));
    const outcome={published:0,already_live:0,deferred:0};
    for(const part of componentParts) {
      const row=(await query('SELECT status FROM corpus_components WHERE set_id=$1 AND component_version=$2 AND parent_version=$3',[part.set_id,part.corpus_version,TARGET])).rows[0];
      if(row?.status==='Live'){outcome.already_live++;continue;}
      if(row?.status!=='Candidate')throw Error(`${part.set_id}: ${part.corpus_version} is ${row?.status||'missing'}`);
      if(env.get(part.set_id)!=='Live'){outcome.deferred++;continue;}
      const change=await handleCorpusAdmin(new Request(`https://packone.pro/v1/admin/corpus/${part.set_id}/components/${part.corpus_version}/status`,{method:'POST'}),
        query,async()=>({oldStatus:'Candidate',status:'Live',corpusVersion:TARGET,reason}),null,identity);
      if(!change?.ok)throw Error(`${part.set_id}: ${part.corpus_version} publication was refused`);
      outcome.published++;
    }
    ready=await readiness.awaitServingReadiness(query,{deadlineMs:15*60*1000});
    if(!ready.ready)throw Error('Components published but readiness is not ready: '+JSON.stringify({state:ready.state}));
    await verifyStaged(['Approved','Candidate'],published);
    console.log(JSON.stringify({activated:true,...result,components:outcome,v10_bridge:await bridge()}));
  } else {
    const result=(await query(ROLLBACK_SQL,[mapJson,PARENT,TARGET,mapping.length,reason,JSON.stringify(identity)])).rows[0];
    if(Number(result?.changed)!==mapping.length||Number(result?.audited)!==mapping.length)throw Error('Cross-version rollback compare-and-swap failed: '+JSON.stringify(result));
    const v10=await bridge();
    if(!v10.ready)throw Error('Restored v10 revision is not ready after rollback.');
    await verifyPointers('previous');
    // Rollback paused every v7 component; the v6 components under v10 never left Live.
    const v6=(await liveComponents(PARENT)).map(c=>`${c.set_id}|${c.component_version}`).sort();
    if(JSON.stringify(v6)!==JSON.stringify((state.components||[]).map(c=>`${c.set_id}|${c.component_version}`).sort()))
      throw Error('The v6 Traditional components are not all Live after rollback.');
    if((await liveComponents(TARGET)).length)throw Error('A v7 component is still Live after rollback.');
    console.log(JSON.stringify({rolled_back:true,...result,v10}));
  }
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await main();
