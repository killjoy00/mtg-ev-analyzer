import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {gradeDraftRunPick,DRAFT_RUN_CORPUS_VERSION as parent} from '../draft-run.mjs';
import {trophyFindability} from '../serving-quality.mjs';
import {validateComponents,verifyV7AdditionParentProvenance} from './load-traditional-components.mjs';
import {readVerifiedAddition} from './verify-v7-traditional-addition.mjs';
import {candidateTraditionalArt,DISPLAY_FIELDS} from './traditional-premier-art.mjs';
import {corpusDatabase} from './neon-corpus-db.mjs';

const [connection,input,output]=process.argv.slice(2);
if(!connection||!input||!output)throw Error('Expected connection file, input directory and new output directory');
const query=corpusDatabase(connection);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const withoutDisplay=({candidates,prior_picks,...puzzle})=>JSON.stringify({
 ...puzzle,candidates:candidates.map(cardFields),prior_picks:prior_picks.map(cardFields),
});
const cardFields=card=>Object.fromEntries(Object.entries(card).filter(([key])=>!DISPLAY_FIELDS.includes(key)));

fs.mkdirSync(output,{mode:0o700});
for(const s of await validateComponents(input)) {
 assert.equal(s.manifest.schema,'v7-traditional-addition-v1');
 await verifyV7AdditionParentProvenance(query,s);
 const aligned=await candidateTraditionalArt(query,s.sid,parent,s.puzzles,{align:true});
 let grades=0;
 for(const [i,before] of s.puzzles.entries()) {
  const after=aligned.puzzles[i];
  if(withoutDisplay(before)!==withoutDisplay(after)||trophyFindability(before)!==trophyFindability(after))
   throw Error(s.sid+': display alignment changed puzzle evidence');
  for(const card of before.candidates) {
   if(gradeDraftRunPick(before,card.id).score!==gradeDraftRunPick(after,card.id).score)
    throw Error(s.sid+': display alignment changed a grade');
   grades++;
  }
 }
 await candidateTraditionalArt(query,s.sid,parent,aligned.puzzles);
 const target=path.join(output,s.sid);
 fs.mkdirSync(target,{mode:0o700});
 const file='puzzles.jsonl.gz';
 const updated=aligned.mismatches?gzipSync(aligned.puzzles.map(p=>JSON.stringify(p)+'\n').join('')):fs.readFileSync(path.join(s.dir,file));
 const manifest=aligned.mismatches?{...s.manifest,puzzle_file_sha256:hash(updated),display_revision:{
  policy:'premier-display-v1',source_puzzle_file_sha256:s.manifest.puzzle_file_sha256,
 }}:s.manifest;
 fs.writeFileSync(path.join(target,file),updated,{mode:0o600});
 fs.copyFileSync(path.join(s.dir,'trophies.jsonl.gz'),path.join(target,'trophies.jsonl.gz'));
 fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify(manifest),{mode:0o600});
 const verified=readVerifiedAddition(target,s.sid);
 console.log(JSON.stringify({...verified.summary,display_entries_aligned:aligned.mismatches,grades_checked:grades,grade_mismatches:0}));
}
