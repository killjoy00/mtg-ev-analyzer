// Issue #1863, v7 release step 6: stage, activate, roll back and verify the
// v7 corpus. Modelled on the v6 release (v6-corpus-cutover.mjs,
// v6-carry-database-environments.mjs, load_all_trophies.mjs) and run only by
// release-v7-corpus.yml after the owner's request file is merged to main.
//
//   node scripts/v7-corpus-release.mjs CONNECTION policy
//   node scripts/v7-corpus-release.mjs CONNECTION capture CANDIDATE_DIR STATE.json
//   node scripts/v7-corpus-release.mjs CONNECTION stage CANDIDATE_DIR STATE.json
//   node scripts/v7-corpus-release.mjs CONNECTION verify-staged CANDIDATE_DIR STATE.json
//   node scripts/v7-corpus-release.mjs CONNECTION activate|rollback|verify-active CANDIDATE_DIR STATE.json
//
// The candidate directory holds the opened candidate (catalog.json and one
// <set>.jsonl per set; private, never committed or uploaded in clear). The
// state file records each set's active v10 snapshot before staging; it is
// the rollback target and is sealed before it leaves the job.
// Must run from the generated rollout commit: the v7 corpus, scoring v4, the
// Map B list and the findability serving policy are all current there.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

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
    ), audit AS (
      INSERT INTO corpus_status_events(set_id,auth_user_id,old_status,new_status,reason,admin_identity,source_snapshot_id,previous_source_snapshot_id)
      SELECT c.set_id,NULL,c.status,c.status,$5,$6::jsonb,c.active_snapshot_id,r.target_snapshot_id
      FROM changed c JOIN requested r USING(set_id) RETURNING id
    )
    SELECT (SELECT count(*) FROM requested)::int requested,
      (SELECT count(*) FROM changed)::int changed,
      (SELECT count(*) FROM restored)::int restored,
      (SELECT count(*) FROM staged)::int staged,
      (SELECT count(*) FROM audit)::int audited`;

const sha256=value=>createHash('sha256').update(value).digest('hex');
const parse=value=>typeof value==='string'?JSON.parse(value):value;
const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?
  Object.fromEntries(Object.keys(value).sort().map(key=>[key,sorted(value[key])])):value;

// Pure checks, unit-tested in tests/v7-release-workflows.test.mjs.
export function validateCandidate(catalog,{corpusVersion,parentVersion,mapBCorpora,servingPolicyVersion,findabilityPolicy}) {
  if(catalog?.format_version!=='v7-corpus-candidate-1')throw Error('Unknown v7 candidate format.');
  if(catalog.corpus_version!==corpusVersion)throw Error('The release commit does not declare this candidate as the current corpus.');
  if(!mapBCorpora.includes(corpusVersion))throw Error('The release commit does not list the candidate for Map B.');
  if(servingPolicyVersion!==findabilityPolicy)throw Error('The release commit does not pin the findability serving policy.');
  if(catalog.parent_corpus_version!==parentVersion)throw Error('Candidate parent is not the current release parent.');
  if(!Array.isArray(catalog.sets)||!catalog.sets.length||new Set(catalog.sets.map(s=>s.id)).size!==catalog.sets.length)throw Error('Candidate sets are invalid.');
  for(const set of catalog.sets) {
    if(!/^[a-z0-9-]+$/.test(set.id)||set.file!==set.id+'.jsonl'||!/^[a-f0-9]{64}$/.test(set.sha256||''))throw Error('Unsafe candidate entry.');
    if(set.unscored||set.grade_mismatches||!(set.built>0)||set.built!==set.parents)throw Error(set.id+': candidate is incomplete.');
  }
  return catalog;
}
export function cutoverMapping(catalog,state,targetSnapshot) {
  const before=new Map((state?.environment||[]).map(e=>[e.set_id,e]));
  const mapping=catalog.sets.map(set=>{
    const previous=before.get(set.id);
    if(!previous?.active_snapshot_id)throw Error('No captured v10 snapshot for '+set.id);
    return {set_id:set.id,previous_snapshot_id:previous.active_snapshot_id,target_snapshot_id:targetSnapshot(previous.active_snapshot_id)};
  }).sort((a,b)=>a.set_id.localeCompare(b.set_id));
  if(new Set(mapping.map(x=>x.target_snapshot_id)).size!==mapping.length)throw Error('Duplicate v7 snapshot identity.');
  return mapping;
}

async function* jsonLines(file) {
  const lines=readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity});
  for await(const line of lines)if(line.trim())yield JSON.parse(line);
}

async function main() {
  const [connection,action,candidateRoot,stateFile]=process.argv.slice(2);
  const actions=['policy','capture','stage','verify-staged','activate','rollback','verify-active'];
  if(!connection||!actions.includes(action))throw Error('Usage: node scripts/v7-corpus-release.mjs CONNECTION '+actions.join('|')+' [CANDIDATE_DIR STATE.json]');
  const draftRun=await import('../draft-run.mjs');
  const serving=await import('../serving-quality.mjs');
  const {v7SnapshotId}=await import('./v7-corpus.mjs');
  const {corpusDatabase}=await import('./neon-corpus-db.mjs');
  const query=corpusDatabase(connection);
  const PARENT=draftRun.V6_CORPUS_VERSION,TARGET=draftRun.DRAFT_RUN_CORPUS_VERSION;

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
    corpusVersion:TARGET,parentVersion:PARENT,mapBCorpora:draftRun.DRAFT_RUN_MAP_B_CORPORA,
    servingPolicyVersion:serving.SERVING_POLICY_VERSION,findabilityPolicy:serving.FINDABILITY_SERVING_POLICY_VERSION});
  for(const set of catalog.sets)
    if(sha256(fs.readFileSync(path.join(candidateRoot,set.file)))!==set.sha256)throw Error('Candidate checksum mismatch: '+set.id);
  const ids=catalog.sets.map(s=>s.id);
  const environment=async()=>(await query(`SELECT p.set_id,p.status,p.active_snapshot_id,s.corpus_version,s.lifecycle_status,s.schema_version
    FROM draft_run_environment_policy p JOIN corpus_source_snapshots s ON s.source_snapshot_id=p.active_snapshot_id
    WHERE p.set_id=ANY($1::text[]) ORDER BY p.set_id`,['{'+ids.map(id=>'"'+id+'"').join(',')+'}'])).rows;

  if(action==='capture') {
    const rows=await environment();
    if(rows.length!==ids.length||rows.some(r=>r.corpus_version!==PARENT||r.schema_version==='historical-frozen'))
      throw Error('Every candidate set must be active on a first-class v10 snapshot before staging.');
    fs.writeFileSync(stateFile,JSON.stringify({parent_corpus_version:PARENT,corpus_version:TARGET,captured_at:new Date().toISOString(),
      environment:rows.map(({set_id,status,active_snapshot_id})=>({set_id,status,active_snapshot_id}))},null,2)+'\n',{mode:0o600});
    console.log(JSON.stringify({captured:rows.length}));
    return;
  }
  const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  if(state.parent_corpus_version!==PARENT||state.corpus_version!==TARGET)throw Error('State file is for another release.');
  const mapping=cutoverMapping(catalog,state,parent=>v7SnapshotId(TARGET,parent));

  if(action==='stage') {
    await recordPolicy();
    const {insertTrophyBatch}=await import('../worker/trophy-import.mjs');
    const {scoreImportedPuzzles}=await import('./score-puzzle-selection.mjs');
    const {refreshServingStatistics}=await import('../worker/serving-statistics.mjs');
    const {checkTrophyDecks,sourcePuzzleCounts}=await import('./trophy-deck-coverage.mjs');
    // Every file is checked, decklists included, before any write.
    for(const set of catalog.sets) {
      const puzzles=[];
      for await(const puzzle of jsonLines(path.join(candidateRoot,set.file))) {
        if(puzzle.set_id!==set.id||puzzle.corpus_version!==TARGET)throw Error(set.id+': candidate puzzle identity mismatch');
        puzzles.push(puzzle);
      }
      if(puzzles.length!==set.built)throw Error(set.id+': candidate count mismatch');
      await checkTrophyDecks(set.id,sourcePuzzleCounts(puzzles),`${TARGET} ${set.id}`);
    }
    for(const item of mapping) {
      const set=catalog.sets.find(s=>s.id===item.set_id);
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
        [item.target_snapshot_id,item.previous_snapshot_id,TARGET,catalog.model_version,set.sha256,item.set_id,PARENT]);
      const snapshot=(await query('SELECT lifecycle_status,manifest FROM corpus_source_snapshots WHERE source_snapshot_id=$1 AND set_id=$2 AND corpus_version=$3',
        [item.target_snapshot_id,item.set_id,TARGET])).rows[0];
      if(!snapshot)throw Error(item.set_id+': v7 snapshot was not created');
      if(parse(snapshot.manifest).v7_candidate_sha256!==set.sha256)throw Error(item.set_id+': an existing v7 snapshot holds another candidate');
      if(snapshot.lifecycle_status==='Blocked') {
        let batch=[];
        const flush=async()=>{if(!batch.length)return;await insertTrophyBatch(query,batch,{sourceSnapshotId:item.target_snapshot_id});await scoreImportedPuzzles(query,batch);batch=[];};
        for await(const puzzle of jsonLines(path.join(candidateRoot,set.file))){batch.push(puzzle);if(batch.length===250)await flush();}
        await flush();
        await query(`INSERT INTO corpus_source_snapshot_trajectories(source_snapshot_id,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason)
          SELECT $1,source_draft_hash,event_type,wins,losses,qualified,included,puzzle_count,exclusion_reason
          FROM corpus_source_snapshot_trajectories WHERE source_snapshot_id=$2 ON CONFLICT DO NOTHING`,[item.target_snapshot_id,item.previous_snapshot_id]);
        await query(`INSERT INTO corpus_source_exclusions(set_id,corpus_version,source_draft_hash,reason,evidence)
          SELECT set_id,$2,source_draft_hash,reason,evidence FROM corpus_source_exclusions WHERE set_id=$1 AND corpus_version=$3
          ON CONFLICT DO NOTHING`,[item.set_id,TARGET,PARENT]);
      }
      const count=Number((await query('SELECT count(*)::int n FROM draft_run_verified_puzzles WHERE set_id=$1 AND corpus_version=$2 AND source_snapshot_id=$3',
        [item.set_id,TARGET,item.target_snapshot_id])).rows[0].n);
      if(count!==set.built)throw Error(item.set_id+': staged count does not match the candidate');
      console.log(JSON.stringify({set:item.set_id,staged:count,lifecycle:snapshot.lifecycle_status}));
    }
    await refreshServingStatistics(query);
    return;
  }

  async function verifyStaged(lifecycles) {
    for(const item of mapping) {
      const set=catalog.sets.find(s=>s.id===item.set_id);
      const snapshot=(await query('SELECT lifecycle_status FROM corpus_source_snapshots WHERE source_snapshot_id=$1',[item.target_snapshot_id])).rows[0];
      if(!lifecycles.includes(snapshot?.lifecycle_status))throw Error(`${item.set_id}: v7 snapshot is ${snapshot?.lifecycle_status||'missing'}, expected ${lifecycles.join(' or ')}`);
      // Every staged byte equals the candidate, and findability is stored for every rating.
      const expected=new Map();
      for await(const puzzle of jsonLines(path.join(candidateRoot,set.file)))expected.set(puzzle.puzzle_id,sha256(JSON.stringify(sorted(puzzle))));
      let after='',seen=0;
      for(;;) {
        const rows=(await query(`SELECT p.puzzle_id,p.payload,r.findability,pack1_trophy_findability(p.payload) expected_findability
          FROM draft_run_verified_puzzles p LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='support-ratio-v1'
          WHERE p.source_snapshot_id=$1 AND p.puzzle_id>$2 ORDER BY p.puzzle_id LIMIT 2000`,[item.target_snapshot_id,after])).rows;
        if(!rows.length)break;
        for(const row of rows) {
          if(expected.get(row.puzzle_id)!==sha256(JSON.stringify(sorted(parse(row.payload)))))throw Error(item.set_id+': a staged payload differs from the candidate');
          if(row.findability==null||Number(row.findability)!==Number(row.expected_findability))throw Error(item.set_id+': findability is missing or differs from the payload');
          seen++;
        }
        after=rows.at(-1).puzzle_id;
      }
      if(seen!==expected.size)throw Error(item.set_id+': staged puzzle count differs from the candidate');
    }
    return {verified:true,sets:mapping.length};
  }
  if(action==='verify-staged'){console.log(JSON.stringify(await verifyStaged(['Candidate'])));return;}

  const {DRAFT_RUN_DIFFICULTY_VERSION}=await import('../draft-run-difficulty.mjs');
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
      WHERE rv.singleton`,[parent,DRAFT_RUN_DIFFICULTY_VERSION,policy,readiness.READINESS_CACHE_SCHEMA])).rows[0];
    return {...row,ready:row?.ready===true||row?.ready==='t'};
  }
  async function verifyPointers(expected) {
    const rows=await environment();
    if(rows.length!==mapping.length)throw Error('Cutover environments are missing.');
    for(const row of rows) {
      const item=mapping.find(x=>x.set_id===row.set_id);
      const wanted=expected==='target'?item.target_snapshot_id:item.previous_snapshot_id;
      if(row.active_snapshot_id!==wanted||row.corpus_version!==(expected==='target'?TARGET:PARENT))throw Error(`${row.set_id}: active pointer is not the expected ${expected} snapshot`);
      if(row.status==='Live'&&row.lifecycle_status!=='Approved')throw Error(row.set_id+': Live environment snapshot is not Approved');
    }
  }
  // The v10 runtime (bridge) keeps serving under the v6 policy until replaced.
  const bridge=()=>parentReady(PARENT,serving.IMPLIED_SCORE_SERVING_POLICY_VERSION);
  if(action==='verify-active') {
    await verifyStaged(['Approved','Candidate']);
    await verifyPointers('target');
    const [v10,v7]=await Promise.all([bridge(),parentReady(TARGET,serving.SERVING_POLICY_VERSION)]);
    if(!v7.ready)throw Error('v7 readiness is not ready after activation.');
    console.log(JSON.stringify({verified:true,v10_bridge_ready:v10.ready,v7_ready:v7.ready,sets:mapping.length}));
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
    await verifyStaged(['Candidate']);
    const result=(await query(ACTIVATE_SQL,[mapJson,PARENT,TARGET,CORPUS_GATE_VERSION,mapping.length,reason,JSON.stringify(identity)])).rows[0];
    if(Number(result?.changed)!==mapping.length||Number(result?.superseded)!==mapping.length||Number(result?.audited)!==mapping.length)
      throw Error('Cross-version activation compare-and-swap failed: '+JSON.stringify(result));
    await readiness.registerServingReadiness(query);
    const ready=await readiness.awaitServingReadiness(query);
    if(!ready.ready)throw Error('v7 activation committed but readiness is not ready: '+JSON.stringify({state:ready.state}));
    await verifyPointers('target');
    console.log(JSON.stringify({activated:true,...result,v10_bridge:await bridge()}));
  } else {
    const result=(await query(ROLLBACK_SQL,[mapJson,PARENT,TARGET,mapping.length,reason,JSON.stringify(identity)])).rows[0];
    if(Number(result?.changed)!==mapping.length||Number(result?.audited)!==mapping.length)throw Error('Cross-version rollback compare-and-swap failed: '+JSON.stringify(result));
    const v10=await bridge();
    if(!v10.ready)throw Error('Restored v10 revision is not ready after rollback.');
    await verifyPointers('previous');
    console.log(JSON.stringify({rolled_back:true,...result,v10}));
  }
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await main();
