import {difficultyVersionForCorpus} from '../draft-run-difficulty.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {corpusDatabase} from './neon-corpus-db.mjs';
import {validateComponents} from './load-traditional-components.mjs';
import {DRAFT_RUN_CORPUS_VERSION as parent} from '../draft-run.mjs';
import {checkTraditionalArt} from './traditional-premier-art.mjs';
import {corpusMembership} from '../worker/corpus-components.mjs';
const parse=x=>typeof x==='string'?JSON.parse(x):x;
const sorted=x=>Array.isArray(x)?x.map(sorted):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,sorted(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(sorted(x))).digest('hex');
export async function verifyComponents(query,prepared,status=null) {
 for(const s of prepared.filter(s=>s.health.ready)) {
  const v=s.manifest.component_version;
  const row=(await query(`SELECT c.status,v.manifest,p.status parent_status,a.corpus_version active_parent_version
    FROM corpus_components c JOIN corpus_set_versions v ON v.set_id=c.set_id AND v.corpus_version=c.component_version
    LEFT JOIN draft_run_environment_policy p ON p.set_id=c.set_id
    LEFT JOIN corpus_source_snapshots a ON a.source_snapshot_id=p.active_snapshot_id
    WHERE c.set_id=$1 AND c.component_version=$2 AND c.parent_version=$3`,[s.sid,v,parent])).rows[0];
  assert.ok(row,s.sid+': component missing');
  if(status==='eligible')assert.equal(row.status,row.parent_status==='Live'?'Live':'Candidate',s.sid+': component lifecycle does not match parent publication eligibility');
  // Production staging needs the identical artifact verified in development
  // first; development may already have published it under a Live parent.
  else if(status==='staged')assert.ok(row.status==='Candidate'||(row.status==='Live'&&row.parent_status==='Live'),s.sid+': development component is neither staged nor published');
  else if(status)assert.equal(row.status,status);
  assert.equal(hash(parse(row.manifest)),hash(s.manifest),s.sid+': immutable artifact differs');
  const n=(await query(`SELECT count(*)::int n,count(*) FILTER(WHERE interesting)::int usable,count(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM draft_run_puzzle_ratings r WHERE r.puzzle_id=p.puzzle_id AND r.difficulty_version='${difficultyVersionForCorpus(v)}'))::int unrated FROM draft_run_verified_puzzles p WHERE set_id=$1 AND corpus_version=$2`,[s.sid,v])).rows[0];
  assert.equal(Number(n.n),s.health.puzzles);assert.equal(Number(n.usable),s.health.usable_puzzles);assert.equal(Number(n.unrated),0);
  // Traditional cards must show Premier's art for the same environment. This
  // runs before and after every publication, so a component carrying art from
  // its research build cannot go Live. Names with no Premier occurrence cannot
  // be checked and are reported, not failed.
  const art=await checkTraditionalArt(query,s.sid,v,parent);
  assert.equal(art.mismatched_cards,0,`${s.sid}: ${art.mismatched_cards} Traditional cards show different art from Premier (${art.mismatched.slice(0,5).map(m=>m.name).join(', ')}). Repair Traditional rows with scripts/traditional-premier-art.mjs, not the full card-image refresh.`);
  if(s.manifest.schema==='v7-traditional-addition-v1') {
   assert.equal(art.unmatched.length,0,s.sid+': all Traditional cards must have a Premier counterpart');
   await verifyV7AdditionRows(query,s,row);
  }
  console.log(JSON.stringify({set:s.sid,component:v,status:row.status,parent_status:row.parent_status,puzzles:Number(n.n),usable:Number(n.usable),
   art:{cards:art.cards,matches_premier:true,unmatched_names:art.unmatched},verified:true}));
 }
}

async function verifyV7AdditionRows(query,s,row) {
 const component=s.manifest.component_version,difficulty=difficultyVersionForCorpus(component);
 const expected=new Map(s.puzzles.map(p=>[p.puzzle_id,hash(p)]));
 let after='',seen=0;
 for(;;) {
  const page=(await query(`SELECT p.puzzle_id,p.payload,p.interesting,r.findability,r.rating,
    pack1_trophy_findability(p.payload) expected_findability,pack1_v7_difficulty_rating(p.payload,p.set_id) expected_rating
   FROM draft_run_verified_puzzles p
   LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=$4
   WHERE p.set_id=$1 AND p.corpus_version=$2 AND p.puzzle_id>$3 ORDER BY p.puzzle_id LIMIT 1000`,[s.sid,component,after,difficulty])).rows;
  if(!page.length)break;
  for(const p of page) {
   if(expected.get(p.puzzle_id)!==hash(parse(p.payload)))throw Error(s.sid+': stored puzzle differs from sealed artifact');
   if(p.findability==null||Number(p.findability)!==Number(p.expected_findability)||p.rating==null||p.expected_rating==null||Number(p.rating)!==Number(p.expected_rating))
    throw Error(s.sid+': stored difficulty or findability differs from v7');
   seen++;
  }
  after=page.at(-1).puzzle_id;
 }
 assert.equal(seen,expected.size,s.sid+': candidate puzzle count differs');
 const ledger=(await query(`SELECT source_draft_hash,qualified,included,puzzle_count,exclusion_reason,event_type,wins,losses FROM corpus_trophy_trajectories
   WHERE set_id=$1 AND corpus_version=$2`,[s.sid,component])).rows;
 assert.equal(ledger.length,s.ledger.size,s.sid+': trophy ledger count differs');
 for(const stored of ledger) {
  const wanted=s.ledger.get(stored.source_draft_hash), matches= wanted&&stored.qualified===wanted.qualified&&stored.included===(wanted.status==='included')&&
   Number(stored.puzzle_count)===wanted.puzzles&&stored.exclusion_reason===(wanted.reason??null)&&stored.event_type==='TradDraft'&&Number(stored.wins)===3&&Number(stored.losses)===0;
  if(!matches)throw Error(s.sid+': stored trophy ledger differs from sealed artifact');
 }
 if(row.status==='Live'&&(row.parent_status!=='Live'||row.active_parent_version!==parent))throw Error(s.sid+': v7 Premier parent is not serving');
 const visible=(await query(`SELECT p.pick_number,count(*)::int n
  FROM draft_run_verified_puzzles p JOIN draft_run_puzzle_ratings r USING(puzzle_id)
  WHERE p.set_id=$2 AND p.corpus_version=$3 AND (${corpusMembership({serving:true})}) AND r.difficulty_version=$4
   AND p.interesting AND p.candidate_count>=4 AND r.findability>=.12
   AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
   AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key) WHERE m.puzzle_id=p.puzzle_id AND q.removed)
  GROUP BY p.pick_number`,[parent,s.sid,component,difficulty])).rows;
 assert.deepEqual(Object.fromEntries(visible.map(r=>[r.pick_number,Number(r.n)])),row.status==='Live'?s.health.eligible_by_pick:{},s.sid+': serving coverage differs from approved inventory');
}
if(process.argv[1]?.endsWith('/verify-puzzle-components.mjs'))await verifyComponents(corpusDatabase(process.argv[2]),await validateComponents(process.argv[3]),process.argv[4]||null);
