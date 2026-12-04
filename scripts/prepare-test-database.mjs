import fs from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fixturePool,textTypes} from '../tests/support/postgres-fixture.mjs';
import {migrationPlan} from './ci-migration-plan.mjs';
import {stageCorpusManifest} from './stage-corpus-manifest.mjs';
import {insertTrophyBatch} from '../worker/trophy-import.mjs';
import {registerServingReadiness,advanceServingReadiness} from '../worker/corpus-readiness.mjs';
import {refreshServingStatistics} from '../worker/serving-statistics.mjs';
import {scoreImportedPuzzles} from './score-puzzle-selection.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {servingPolicyRow,FINDABILITY_SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {V7_DECLARED,V7_FIXTURE_MODEL_VERSION,currentCorpusPuzzles} from '../tests/support/v7-rollout-fixture.mjs';
import difficultyPolicy from '../data/v7-difficulty-policy.json' with {type:'json'};
import {V7_MIGRATION,V7_DIFFICULTY_MIGRATION,recordV7Schema} from '../tests/support/v7-staged-schema.mjs';
const pool=fixturePool(),root='tests/fixtures/draft-run';
const catalog=JSON.parse(fs.readFileSync(root+'/catalog.json'));
// In the generated v7 rollout commit the current corpus is v7: its puzzles are
// built from the checked-in v10 parents (tests/support/v7-rollout-fixture.mjs),
// and the owner-gated v7 migration is applied, as production holds it once the
// v7 release has staged. In the committed state nothing changes.
const current=V7_DECLARED?{corpus_version:DRAFT_RUN_CORPUS_VERSION,model_version:V7_FIXTURE_MODEL_VERSION}
  :{corpus_version:catalog.corpus_version,model_version:catalog.model_version};
const query=async(sql,params=[])=>pool.query({text:sql,values:params,types:textTypes});
const apply=path=>execFileSync('psql',[process.env.PACK1_TEST_DATABASE_URL,'-X','-v','ON_ERROR_STOP=1','-f',path],{stdio:'inherit'});
try {
  // Refuse to reset an existing database, even at the permitted local address.
  if((await query("SELECT 1 FROM information_schema.tables WHERE table_schema IN ('public','neon_auth') LIMIT 1")).rows.length)throw Error('Fixture database must be empty');
  apply('tests/support/neon-auth-schema.sql');
  apply('worker/schema.sql');
  const manifest=JSON.parse(fs.readFileSync('migrations/manifest.json'));
  const plan=migrationPlan(manifest,'fresh',{fresh:true});
  if(V7_DECLARED) {
    if(plan.includes(V7_MIGRATION)||!manifest.owner_gated?.[V7_MIGRATION.replace('migrations/','')])throw Error('The v7 migration is expected to be owner-gated');
    plan.push(V7_MIGRATION,V7_DIFFICULTY_MIGRATION);
  }
  for(const path of plan) {
    // Record the schema around 0089 for the release-ledger suite (tests/support/v7-staged-schema.mjs).
    if(path===V7_MIGRATION)await recordV7Schema(query,'before');
    console.log('Applying '+path);apply(path);
    if(path===V7_DIFFICULTY_MIGRATION)await recordV7Schema(query,'after');
    if(path==='migrations/0004_draft_run_product.sql') {
      apply('tests/support/legacy-retirement-schema.sql');
      // Historical migrations ran after these environments had been imported.
      // Reproduce that prerequisite, including the four later-retired sets.
      for(const id of new Set([...catalog.sets.map(set=>set.id),'stx','mid','vow','snc'])) {
        const set=catalog.sets.find(set=>set.id===id)||{id,name:id.toUpperCase(),first_pick:1,last_pick:11};
        await query('INSERT INTO draft_run_verified_sets(set_id,corpus_version,manifest) VALUES($1,$2,$3::jsonb)',[id,catalog.corpus_version,JSON.stringify({...set,model_version:catalog.model_version})]);
      }
    }
  }
  if(V7_DECLARED) {
    // The v7 serving-policy row, recorded as the v7 release stage records it.
    const row=servingPolicyRow(FINDABILITY_SERVING_POLICY_VERSION);
    await query(`INSERT INTO draft_run_serving_policies(policy_version,minimum_target_support_ratio,minimum_findability,minimum_candidates)
      VALUES($1,$2,$3,$4)`,[row.policy_version,row.minimum_target_support_ratio,row.minimum_findability,row.minimum_candidates]);
  }
  for(const set of catalog.sets) {
    const bytes=fs.readFileSync(`${root}/${set.id}.json.gz`);
    if(createHash('sha256').update(bytes).digest('hex')!==set.sha256)throw Error('Fixture checksum changed: '+set.id);
    const rows=currentCorpusPuzzles(JSON.parse(gunzipSync(bytes)));
    await stageCorpusManifest(query,set.id,current.corpus_version,{...set,model_version:current.model_version});
    for(let i=0;i<rows.length;i+=250) {
      await insertTrophyBatch(query,rows.slice(i,i+250));
      await scoreImportedPuzzles(query,rows.slice(i,i+250));
    }
  }
  if(V7_DECLARED)for(const set of catalog.sets) {
    await query('SELECT pack1_prepare_v7_difficulty($1,$2::float8,$3::float8)',
      [set.id,difficultyPolicy.hard_quantile,difficultyPolicy.easy_quantile]);
  }
  await refreshServingStatistics(query);
  await registerServingReadiness(query);
  const status=await advanceServingReadiness(query,{release:'ci-fixture'});
  if(!status.ready||!status.current)throw Error('Fixture failed real serving readiness: '+JSON.stringify(status));
  console.log('Prepared real PostgreSQL fixture with current serving readiness.');
} finally {await pool.end();}
