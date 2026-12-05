// Execute only through the isolated database gate, never against production.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {verifyRerollIndexSchema,REROLL_INDEX_SCHEMA_SQL} from '../scripts/reroll-index-schema.mjs';
import {meetsServingQuality,SERVING_QUALITY_SQL} from '../serving-quality.mjs';
import {difficultyVersionForCorpus,recordedRatingVersion,slotSql,DRAFT_RUN_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {DRAFT_RUN_SELECTION_VERSION} from '../draft-run-policy.mjs';
import {selectDraftRun,selectDraftRunReroll} from '../draft-run.mjs';
import {loadLiveSetMetadata,decodePuzzleMetadata,decisionKey,selectDatabaseRun,selectDatabaseReroll} from '../worker/draft-run-selection.mjs';
import {corpusMembership} from '../worker/corpus-components.mjs';
if(!process.argv.includes('--dev-fixtures'))throw Error('An isolated development branch is required.');
process.env.DATABASE_URL=fs.readFileSync(process.argv[2],'utf8').trim();
const {query}=await import('../worker/growth-function.js');
await verifyRerollIndexSchema(query);
const connection=process.env.DATABASE_URL;
function pg(sql) {
  const result=spawnSync('psql',[connection,'-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
// Puzzle IDs stay inside the job: a parity failure reports only how many
// positions differ, never the IDs themselves (CI logs are public).
function sameIds(actual,expected,label) {
  const a=actual.map(p=>p?.puzzle_id??null),b=expected.map(p=>p?.puzzle_id??null);
  const differ=Array.from({length:Math.max(a.length,b.length)},(_,i)=>a[i]!==b[i]).filter(Boolean).length;
  assert.ok(differ===0,`${label}: ${differ} of ${Math.max(a.length,b.length)} positions differ`);
}
const literal=value=>value==null?'NULL':typeof value==='number'?String(value):typeof value==='boolean'?String(value):"'"+String(value).replaceAll("'","''")+"'";
const containsCoveringScan=plan=>plan['Node Type']==='Index Only Scan'&&plan['Index Name']==='draft_run_reroll_covering_idx'||(plan.Plans||[]).some(containsCoveringScan);
// Planner settings are local to these diagnostic transactions. They prove
// index-only eligibility and exact rows/order versus heap access, not a latency
// guarantee or a forced planner setting in production.
async function checkRerollPlan(source,options) {
  let statement;
  await selectDatabaseReroll(async(sql,params)=>{statement=sql.replace(/\$(\d+)\b/g,(_,n)=>literal(params[Number(n)-1]));return {rows:[]};},version,source,options);
  assert.ok(statement);
  const baseline=JSON.parse(pg(`BEGIN; SET LOCAL enable_indexonlyscan=off;
    SELECT coalesce(jsonb_agg(candidate),'[]'::jsonb) FROM (${statement}) candidate; ROLLBACK;`));
  const output=pg(`BEGIN; SET LOCAL enable_indexonlyscan=on; SET LOCAL enable_bitmapscan=off; SET LOCAL enable_seqscan=off;
    SELECT coalesce(jsonb_agg(candidate),'[]'::jsonb) FROM (${statement}) candidate;
    EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${statement}; ROLLBACK;`);
  const boundary=output.indexOf('\n'),covered=JSON.parse(output.slice(0,boundary)),plan=JSON.parse(output.slice(boundary+1));
  assert.ok(baseline.length,'real serving pool supplies reroll candidates');
  assert.deepEqual(covered,baseline,'covering access preserves all 20 candidate rows and their exact order');
  assert.ok(containsCoveringScan(plan[0].Plan),'unchanged production SQL admits snapshot-aware index-only access');
  console.log(JSON.stringify({check:'reroll-covering-index',environment:options.environment,set:source.set_id,rows:covered.length,execution_ms:plan[0]['Execution Time']}));
}
const tag=crypto.randomUUID().replaceAll('-',''),pTable=`qa_selection_p_${tag}`,rTable=`qa_selection_r_${tag}`;
const {DRAFT_RUN_CORPUS_VERSION:version}=await import('../draft-run.mjs');
// The fixture uses the ratings and difficulty slots of the corpus under test
// (gameplay-risk-v1 for v7), with the findability its serving policy needs.
const difficultyVersion=difficultyVersionForCorpus(version),ratingVersion=recordedRatingVersion(difficultyVersion);
try {
  // This intentionally tiny, metadata-only fixture exercises ungated reference
  // parity. Full grade-gated Daily selection is covered by the real PostgreSQL
  // latest-daily-selection contract and release smoke on the actual inventory.
  // Stratify the actual serving pool across every available set, pick and band.
  // Staged and retained snapshots can share a version with the active snapshot;
  // their puzzles must not enter the exhaustive reference or displace its rows.
  // SQL retains each stored real's text representation, matching the API loader.
  await query(`CREATE TABLE ${pTable} AS SELECT * FROM (
    SELECT p.puzzle_id,p.corpus_version,p.source_snapshot_id,p.interesting,p.set_id,p.source_draft_hash,p.pack_number,p.pick_number,p.candidate_count,p.consensus_top_gap,p.support_entropy,
      row_number() OVER(PARTITION BY p.set_id,p.pick_number,${slotSql(difficultyVersion)} ORDER BY p.puzzle_id) fixture_row
    FROM draft_run_verified_puzzles p JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=$2
    WHERE (${corpusMembership({serving:true})}) AND p.interesting AND ${SERVING_QUALITY_SQL} AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
  ) p WHERE fixture_row<=8`,[version,ratingVersion]);
  await query(`CREATE TABLE ${rTable} AS SELECT r.* FROM draft_run_puzzle_ratings r JOIN ${pTable} p USING(puzzle_id)`);
  const fixtureQuery=(sql,params)=>query(sql.replaceAll('draft_run_verified_puzzles',pTable).replaceAll('draft_run_puzzle_ratings',rTable),params);
  const pool=(await query(`SELECT p.*,r.difficulty_version,r.rating,r.top_two_ratio,r.target_support_ratio,r.findability FROM ${pTable} p JOIN ${rTable} r USING(puzzle_id) WHERE r.difficulty_version=$1`,[ratingVersion])).rows.map(decodePuzzleMetadata);
  const metadata=await loadLiveSetMetadata(query,version);
  // Earlier selection versions never draw from a v7 corpus: new runs use the
  // current selector, and older sessions and Daily schedules stay pinned to
  // the corpus they were created with (rerolls follow the session's corpus).
  // Their fixed bands use the stored Medium, which v7 splits into two kinds.
  const selectionVersions=difficultyVersion===V7_DIFFICULTY_VERSION?[DRAFT_RUN_SELECTION_VERSION]:['eight-pick-v4','eight-pick-v3','first-pack-v2'];
  for(const selectionVersion of selectionVersions)for(const environment of ['mixed','powered-cube'])for(const daily of [false,true])for(const seed of ['selection-check-a','selection-check-b']) {
    // v7 Practice is a free-for-all: each round's band follows the eligible
    // inventory (practiceBands), which the fixed-mix JavaScript reference does
    // not model, so that reference is not computed for it. serving-cache-
    // backend-smoke holds its exact parity against the cached selector; here,
    // check the run's shape and reroll from the run it drew.
    const freeForAll=!daily&&selectionVersion===DRAFT_RUN_SELECTION_VERSION&&DRAFT_RUN_DIFFICULTY_VERSION===V7_DIFFICULTY_VERSION;
    const label=`${selectionVersion}/${environment}/${daily}/${seed}`;
    const named=async run=>{try{return await run();}catch(error){error.message=`${label}: ${error.message}`;throw error;}};
    const actual=await named(()=>selectDatabaseRun(fixtureQuery,version,seed,environment,{daily,selectionVersion,metadata:selectionVersion==='eight-pick-v4'?metadata:null,dailyGradeGatesEnabled:false}));
    const expected=freeForAll?actual:await named(()=>selectDraftRun(pool,seed,environment,{daily,selectionVersion,metadata:selectionVersion==='eight-pick-v4'?metadata:null,dailyGradeGatesEnabled:false}));
    assert.ok(actual.every(p=>meetsServingQuality(p)),'New selections meet the current serving policy');
    if(selectionVersion==='eight-pick-v4'&&environment==='mixed'&&daily) {
      // Main Daily intentionally switches its puzzle draw while retaining
      // the established per-round set plan. Other selectors retain exact parity.
      assert.deepEqual(actual.map(p=>p.set_id),expected.map(p=>p.set_id),
        `${selectionVersion}/${environment}/${daily}/${seed}: identical Main Daily set mix`);
    } else if(freeForAll) {
      const label=`${selectionVersion}/${environment}/${seed}: free-for-all Practice`;
      assert.equal(actual.length,8,label+' length');
      assert.equal(new Set(actual.map(p=>p.source_draft_hash)).size,actual.length,label+' uses distinct source drafts');
      assert.ok(actual.every(p=>(p.set_id==='powered-cube')===(environment==='powered-cube')),label+' stays in its environment');
    } else sameIds(actual,expected,`${selectionVersion}/${environment}/${daily}/${seed}: exact selector parity`);
    if(selectionVersion==='eight-pick-v4'&&!daily&&seed==='selection-check-a')
      await checkRerollPlan(expected[0],{type:'pack',round:0,seed,environment,selectionVersion,excludedSources:expected.map(p=>p.source_draft_hash)});
    for(const type of environment==='powered-cube'?['pack']:['pack','set'])for(const round of (selectionVersion.startsWith('eight-pick')?[0,4,7]:[0,5,9])) {
      const options={type,round,seed,environment,daily,selectionVersion,excludedSources:expected.map(p=>p.source_draft_hash)};
      sameIds([await selectDatabaseReroll(fixtureQuery,version,expected[round],options)],
        [selectDraftRunReroll(pool,expected[round],options)],`reroll parity: ${environment}/${type}/${round}`);
    }
  }
  // Daily repeat exclusion: an excluded source draft and an excluded exact
  // decision never return, and the run still fills every round.
  {
    const first=await selectDatabaseRun(fixtureQuery,version,'repeat-window','mixed',{daily:true,dailyGradeGatesEnabled:false});
    const exclude={sources:[first[0].source_draft_hash],decisions:[decisionKey(first[1])]};
    const next=await selectDatabaseRun(fixtureQuery,version,'repeat-window','mixed',{daily:true,exclude,dailyGradeGatesEnabled:false});
    assert.equal(next.length,first.length);
    assert.ok(next.every(p=>p.source_draft_hash!==first[0].source_draft_hash),'excluded source draft is not reused');
    assert.ok(next.every(p=>!exclude.decisions.includes(decisionKey(p))),'excluded exact decision is not repeated');
  }
  // One corrupt/unrated entry cannot take otherwise eligible rounds offline.
  await query(`DELETE FROM ${rTable} WHERE puzzle_id=(SELECT puzzle_id FROM ${rTable} LIMIT 1)`);
  assert.equal((await selectDatabaseRun(fixtureQuery,version,'missing-rating','mixed')).length,8);
  // A valid index with the right name and columns can still be useless when
  // its predicate excludes all rows. Release verification must reject it.
  const weakened=pg(`BEGIN; ALTER INDEX draft_run_reroll_covering_idx RENAME TO qa_original_reroll_${tag};
    CREATE INDEX draft_run_reroll_covering_idx ON draft_run_verified_puzzles(set_id,pick_number,corpus_version,puzzle_id)
    INCLUDE(source_draft_hash,candidate_count,consensus_top_gap,support_entropy,pack_number,source_snapshot_id) WHERE false;
    ${REROLL_INDEX_SCHEMA_SQL}; ROLLBACK;`);
  assert.equal(weakened,'f','incorrect partial predicate fails release verification');
  await verifyRerollIndexSchema(query);
  console.log('Database selection preserves Main Daily set mix, exact parity for other modes, reroll parity and missing-rating isolation.');
} finally {
  await query(`DROP TABLE IF EXISTS ${rTable}`);
  await query(`DROP TABLE IF EXISTS ${pTable}`);
}
