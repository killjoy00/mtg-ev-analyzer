// Issue #1728: prove the v7 new-set path on a set that is already served at v7.
//
// The new-set path reads parents from the importer's output instead of the
// database. For a stored set both exist, so the path must reproduce what is
// served:
//
//   export CONNECTION SET OUT_DIR
//       read-only SELECTs: the stored v10 Premier parents in the serving
//       membership and model pick window (as v7-corpus.mjs export-parents, one
//       set), their joint-table rows built the new-set way (v7-new-set-parents.mjs
//       parentRow, for pool_aware_v7_joint_tables.py --parent-rows), and the
//       set's live v7 Premier payloads.
//   compare SET OUT_DIR SCORES.jsonl
//       rebuilds every parent from the score records (buildV7Corpus, server
//       grade parity) and requires each rebuilt payload to equal the live one exactly.
//
// The importer itself is not part of this check: for a stored set it reuses
// the checked-in baseline and reads the current archives, not the pinned ones.
//
// Files name stored puzzles: mode 0600, removed by the workflow. Printed output
// is counts only; any difference exits non-zero.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {V6_CORPUS_VERSION,V6_CONTEXT_MODEL_VERSION,V7_CORPUS_VERSION,V7_CONTEXT_MODEL_VERSION} from '../draft-run.mjs';
import {buildV7Corpus,modelPickWindowSql} from './v7-corpus.mjs';
import {parentRow,ROWS_FORMAT} from './v7-new-set-parents.mjs';

const sorted=value=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,sorted(value[k])])):value;
export const same=(a,b)=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));
const lines=file=>fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
const write=(file,text)=>{fs.writeFileSync(file,text,{mode:0o600});fs.chmodSync(file,0o600);};
const SET=/^[a-z0-9-]{2,40}$/;

export function parentsSql(membership) {
  return `SELECT p.puzzle_id,p.payload FROM draft_run_verified_puzzles p
    WHERE (${membership}) AND p.corpus_version=$1 AND p.set_id=$3 AND p.pack_number=1 AND ${modelPickWindowSql()}
      AND NOT EXISTS(SELECT 1 FROM draft_run_pick_removal_members m JOIN draft_run_pick_removals q USING(decision_key)
        WHERE m.puzzle_id=p.puzzle_id AND q.removed)
      AND NOT EXISTS(SELECT 1 FROM corpus_source_exclusions x WHERE x.set_id=p.set_id
        AND x.corpus_version=p.corpus_version AND x.source_draft_hash=p.source_draft_hash)
      AND p.puzzle_id>$2 ORDER BY p.puzzle_id LIMIT 2000`;
}
const LIVE_SQL=`SELECT p.puzzle_id,p.payload FROM draft_run_verified_puzzles p
  WHERE p.set_id=$1 AND p.corpus_version=$2 AND p.puzzle_id>$3 ORDER BY p.puzzle_id LIMIT 2000`;

async function exportSet(connection,setId,outDir) {
  const {corpusDatabase}=await import('./neon-corpus-db.mjs');
  const {corpusMembership}=await import('../worker/corpus-components.mjs');
  const query=corpusDatabase(connection);
  const revision=async()=>String((await query('SELECT revision::text r FROM draft_run_serving_revision WHERE singleton')).rows[0].r);
  const before=await revision();
  const page=async(sql,params)=>{
    const out=[];let after='';
    for(;;) {
      const rows=(await query(sql,params(after))).rows;
      if(!rows.length)return out;
      for(const row of rows) {
        const payload=typeof row.payload==='string'?JSON.parse(row.payload):row.payload;
        if(payload.puzzle_id!==row.puzzle_id)throw Error('Stored payload identity mismatch.');
        out.push(payload);
      }
      after=rows.at(-1).puzzle_id;
    }
  };
  const parents=await page(parentsSql(corpusMembership({serving:true})),after=>[V6_CORPUS_VERSION,after,setId]);
  const live=await page(LIVE_SQL,after=>[setId,V7_CORPUS_VERSION,after]);
  if(await revision()!==before)throw Error('The serving revision changed during the export.');
  if(parents.some(p=>p.model_version!==V6_CONTEXT_MODEL_VERSION))throw Error('A stored parent is not from the v6 parent model.');
  const snapshots=[...new Set(parents.map(p=>p.source_snapshot_id))];
  fs.mkdirSync(outDir,{recursive:true,mode:0o700});
  write(path.join(outDir,`parents-${setId}.jsonl`),parents.map(p=>JSON.stringify(p)).join('\n')+'\n');
  write(path.join(outDir,`live-${setId}.jsonl`),live.map(p=>JSON.stringify(p)).join('\n')+'\n');
  write(path.join(outDir,`rows-${setId}.json`),JSON.stringify({format:ROWS_FORMAT,set_id:setId,parent_corpus_version:V6_CORPUS_VERSION,
    model_version:V6_CONTEXT_MODEL_VERSION,source_snapshot_id:snapshots.length===1?snapshots[0]:'stored-'+snapshots.length,
    rows:parents.map(parentRow)}));
  const summary={set_id:setId,parents:parents.length,parent_snapshots:snapshots.length,live:live.length,serving_revision_stable:true};
  console.log(JSON.stringify(summary));
  return summary;
}

// Pure.
export function compareSet({parents,records,live,grade}) {
  const parts=buildV7Corpus({version:V7_CORPUS_VERSION,modelVersion:V7_CONTEXT_MODEL_VERSION,parentVersion:V6_CORPUS_VERSION,
    components:{},parents,records,grade,maxNotCarried:Infinity});
  const built=parts.flatMap(p=>p.puzzles),byId=new Map(live.map(p=>[p.puzzle_id,p]));
  const result={parents:parents.length,built:built.length,live:live.length,score_records:records.length,
    score_records_without_parent:parts.notCarried,payload_equal:0,payload_differs:0,probability_differs:0,missing_live:0,
    live_without_rebuild:0,max_probability_difference:0};
  const seen=new Set();
  for(const p of built) {
    const l=byId.get(p.puzzle_id);
    if(!l){result.missing_live++;continue;}
    seen.add(p.puzzle_id);
    if(same(p,l))result.payload_equal++;
    else {
      result.payload_differs++;
      const x=p.candidates.map(c=>c.model_probability),y=l.candidates.map(c=>c.model_probability);
      if(!same(x,y)) {
        result.probability_differs++;
        if(x.length===y.length)result.max_probability_difference=Math.max(result.max_probability_difference,...x.map((v,i)=>Math.abs(v-y[i])));
      }
    }
  }
  result.live_without_rebuild=live.filter(l=>!seen.has(l.puzzle_id)).length;
  result.pass=result.built===result.parents&&result.payload_differs===0&&result.missing_live===0&&result.live_without_rebuild===0
    &&result.score_records_without_parent===0&&result.live>0;
  return result;
}

async function compare(setId,outDir,scoresFile) {
  const draftRun=await import('../draft-run.mjs');
  const grade=(puzzle,id)=>draftRun.gradeDraftRunPickForVersion(puzzle,id,draftRun.DRAFT_RUN_SCORING_V4_PROFILE).score;
  const result=compareSet({parents:lines(path.join(outDir,`parents-${setId}.jsonl`)),records:lines(scoresFile),
    live:lines(path.join(outDir,`live-${setId}.jsonl`)),grade});
  console.log(JSON.stringify({set_id:setId,...result}));
  if(!result.pass)process.exitCode=1;
  return result;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [action,...rest]=process.argv.slice(2);
  if(action==='export'&&rest.length===3&&SET.test(rest[1]))await exportSet(rest[0],rest[1],rest[2]);
  else if(action==='compare'&&rest.length===3&&SET.test(rest[0]))await compare(rest[0],rest[1],rest[2]);
  else throw Error('usage: v7-new-set-parity.mjs export CONNECTION SET OUT_DIR | compare SET OUT_DIR SCORES.jsonl');
}
