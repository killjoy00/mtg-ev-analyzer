// Local disposable PostgreSQL only. Synthetic facts are scoped to this
// rolled-back fixture transaction, never to the player corpus.
import assert from 'node:assert/strict';
import {fixturePool} from './support/postgres-fixture.mjs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {DRAFT_RUN_DIFFICULTY_VERSION,V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';
import {DRAFT_RUN_SELECTION_VERSION,maxRunPick} from '../draft-run-policy.mjs';
import {SERVING_POLICY_VERSION} from '../serving-quality.mjs';
import {FILTER_CATALOG} from '../practice-filter-catalog.mjs';
import {createFilteredPracticeInventory} from '../worker/filtered-practice-filters.mjs';
import {sampleFilteredPractice} from '../worker/filtered-practice-sampler.mjs';

const pool=fixturePool(),client=await pool.connect(),q=(sql,params=[])=>client.query(sql,params);
const metadata='a'.repeat(64),strength='b'.repeat(64),catalog='c'.repeat(64);
try{
 await q('BEGIN');
 const snap=(await q('SELECT pack1_build_serving_snapshot($1,$2,$3) AS snapshot',[DRAFT_RUN_CORPUS_VERSION,DRAFT_RUN_DIFFICULTY_VERSION,SERVING_POLICY_VERSION])).rows[0].snapshot;
 assert.ok(snap?.id&&snap?.revision!=null);
 const snapshotId=String(snap.id),snapshotRevision=String(snap.revision);
 const set=(await q("SELECT set_id,count(DISTINCT source_draft_hash) AS sources FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND set_id<>'powered-cube' GROUP BY set_id ORDER BY sources DESC,set_id LIMIT 1",[snapshotId])).rows[0];
 assert.ok(Number(set.sources)>=16);
 const setId=set.set_id,rows=(await q("SELECT puzzle_id,source_draft_hash,pick_number FROM draft_run_serving_inventory WHERE snapshot_id=$1::bigint AND set_id=$2 ORDER BY puzzle_id",[snapshotId,setId])).rows;
 const inv=filters=>createFilteredPracticeInventory(q,{snapshotId,snapshotRevision,difficultyVersion:DRAFT_RUN_DIFFICULTY_VERSION,setIds:[setId],filters});
 const broad=inv({packRarity:['one-rare']});
 await assert.rejects(()=>broad.counts(),{status:503});
 const facts=rows.map((row,i)=>({puzzle_id:row.puzzle_id,pack_size:6,pack_common:3,pack_uncommon:1,pack_rare:1,pack_mythic:1,pack_special:0,pack_names:['Fixture A','Fixture B'],pack_creatures:4,pack_planeswalkers:1,pack_nonbasic_lands:0,trophy_name:'Fixture A',trophy_rarity:'rare',trophy_types:['Creature'],prior_size:Number(row.pick_number)-1,prior_rare:1,prior_mythic:0,prior_names:['Fixture B'],prior_creatures:1,first_rarity:'common',source_event_type:'PremierDraft',premier_record:'7-1',pack_multicolor:2,pack_colorless:1,pack_concentrated_colors:3,pack_cheap_spells:3,pack_expensive_spells:1,pack_nonland_spells:6,pack_creature_types:['Elf'],trophy_colors:3,trophy_mana_value:2,prior_colors:7,prior_multicolor:true,prior_cheap_creature:true,prior_expensive_spell:false,pack_best_strength:9,pack_top3_strength:i%9,pack_strength_gap:1,pack_strong_count:3,pack_exceptional_count:1,pack_strong_common:true,pack_weak_rare_strong_common:true,trophy_strongest:false,trophy_passed_stronger:true,first_exceptional:true}));
 const decks=[...new Set(rows.map(x=>x.source_draft_hash))].map(source_draft_hash=>({source_draft_hash,source_event_type:'PremierDraft',deck_names:['Fixture A'],main_colors:3,splash_colors:8}));
 const writeFacts=async x=>Number((await q('SELECT pack1_write_filtered_practice_facts($1,$2,$3,$4::jsonb) AS n',[setId,metadata,strength,JSON.stringify(x)])).rows[0].n);
 const writeDecks=async x=>Number((await q('SELECT pack1_write_filtered_practice_decks($1,$2,$3::jsonb) AS n',[setId,catalog,JSON.stringify(x)])).rows[0].n);
 const refresh=async()=>(await q('SELECT pack1_refresh_filtered_practice_set($1::bigint,$2::bigint,$3,$4,$5,$6) AS ready',[snapshotId,snapshotRevision,setId,metadata,strength,catalog])).rows[0].ready;
 for(let i=0;i<facts.length;i+=500)assert.equal(await writeFacts(facts.slice(i,i+500)),facts.slice(i,i+500).length);
 for(let i=0;i<decks.length;i+=500)assert.equal(await writeDecks(decks.slice(i,i+500)),decks.slice(i,i+500).length);
 assert.equal((await refresh()).scoredPicks,rows.length);
 assert.equal(await writeFacts(facts.slice(0,1)),0);
 assert.equal(await writeDecks(decks.slice(0,1)),0);
 const before=await broad.counts();assert.ok(before.matchingDrafts>=9);assert.equal(before.unknownPicks,0);
 let checked=0;
 for(const [criterion,rule] of Object.entries(FILTER_CATALOG)){
  for(const value of rule.options?.map(x=>x.value)??[criterion==='packCreatureTypes'?'Elf':'Fixture A']){
   if(criterion==='difficulty'&&value.startsWith('medium-')&&DRAFT_RUN_DIFFICULTY_VERSION!==V7_DIFFICULTY_VERSION)continue;
   const result=await inv({[criterion]:[value]}).counts();
   assert.ok(result.matchingPicks<=before.matchingPicks,criterion+' exceeds protected scope');
   assert.ok(result.matchingDrafts<=result.matchingPicks);checked++;
  }
 }
 const combined=inv({packRarity:['one-rare'],packCreatureTypes:['Elf'],trophyColors:['W','G'],deckMainColors:['WU'],deckColorCount:['three-plus'],premierRecord:['7-0','7-1'],packStrengthTraits:['deep']});
 assert.deepEqual(await combined.counts(),before);
 const run=await sampleFilteredPractice(combined,'fixture-seed');
 assert.equal(new Set(run.map(x=>x.source_draft_hash)).size,8);
 assert.deepEqual(await sampleFilteredPractice(combined,'fixture-seed'),run);
 const replacement=await sampleFilteredPractice(combined,'fixture-reroll',{size:1,excludedSources:run.map(x=>x.source_draft_hash),recentPuzzleIds:run.map(x=>x.puzzle_id)});
 assert.ok(!run.some(x=>x.source_draft_hash===replacement[0].source_draft_hash));
 const victim=run[0];
 const others=(await q("SELECT puzzle_id FROM draft_run_serving_inventory i WHERE snapshot_id=$1::bigint AND set_id<>$2 AND NOT EXISTS(SELECT 1 FROM draft_run_serving_inventory scoped WHERE scoped.snapshot_id=i.snapshot_id AND scoped.set_id=$2 AND scoped.source_draft_hash=i.source_draft_hash) ORDER BY puzzle_id LIMIT 7",[snapshotId,setId])).rows;
 assert.equal(others.length,7);
 const future=(await q("SELECT ((statement_timestamp() AT TIME ZONE 'America/Los_Angeles')::date+10000)::text AS day")).rows[0].day;
 await q("INSERT INTO draft_run_schedules(day,environment,corpus_version,puzzle_ids,difficulty_version,selection_version,daily_featured_sets,scoring_version,serving_policy_version) VALUES($1::date,'mixed',$2,$3::jsonb,$4,$5,'[]'::jsonb,'trophy-consensus-v3',$6)",[future,DRAFT_RUN_CORPUS_VERSION,JSON.stringify([victim.puzzle_id,...others.map(x=>x.puzzle_id)]),DRAFT_RUN_DIFFICULTY_VERSION,DRAFT_RUN_SELECTION_VERSION,SERVING_POLICY_VERSION]);
 const after=await combined.counts();assert.equal(after.matchingDrafts,before.matchingDrafts-1);
 assert.equal(after.matchingPicks,before.matchingPicks-rows.filter(x=>x.source_draft_hash===victim.source_draft_hash&&Number(x.pick_number)>=1&&Number(x.pick_number)<=maxRunPick('mixed')).length);
 assert.ok(!(await sampleFilteredPractice(combined,'fixture-seed')).some(x=>x.source_draft_hash===victim.source_draft_hash));
 assert.equal(await writeFacts([{...facts[0],pack_common:2,pack_uncommon:2}]),1);
 await assert.rejects(()=>broad.counts(),{status:503});await refresh();
 assert.equal((await broad.counts()).matchingDrafts,after.matchingDrafts);
 console.log('PASS: '+checked+' real PostgreSQL option queries, Daily source protection, deterministic sampling, reroll exclusions and readiness invalidation.');
}finally{await q('ROLLBACK').catch(()=>{});client.release();await pool.end();}
