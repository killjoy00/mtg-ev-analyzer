// Issue #1863, v7 corpus: the server must reproduce every precomputed grade.
// Reads the private per-puzzle records from pool_aware_v7_corpus_scores.py and
// recomputes each non-trophy grade with draft-run.mjs mapBAward, the function
// the v4 scoring profile awards with. Prints counts only, never puzzle ids,
// and fails on any mismatch (Python and V8 pow() can differ in the last bit,
// which can move a grade across a rounding boundary).
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {mapBAward,DRAFT_RUN_MAP_B_TAU} from '../draft-run.mjs';

export function parity(records,setId) {
  let puzzles=0,cards=0,mismatches=0;
  for(const r of records) {
    const p=r.probability,leader=Math.max(...p);
    if(!Array.isArray(p)||p.length!==r.grades.length||!(leader>0))throw Error('Invalid corpus score record.');
    p.forEach((value,i)=>{
      const grade=i===r.trophy_index?100:mapBAward(value,leader,setId);
      cards++;
      if(grade!==r.grades[i])mismatches++;
    });
    puzzles++;
  }
  return {set:setId,puzzles,cards,mismatches};
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [action,setId,input]=process.argv.slice(2);
  if(action==='self-test') {
    if(mapBAward(1,1,'ktk')!==95||mapBAward(0,1,'ktk')!==0)throw Error('end points');
    if(mapBAward(.01,1,'ktk')!==Math.round(95*.01**(1/DRAFT_RUN_MAP_B_TAU.regular)))throw Error('regular tau');
    if(mapBAward(.01,1,'powered-cube')!==Math.round(95*.01**(1/DRAFT_RUN_MAP_B_TAU['powered-cube'])))throw Error('cube tau');
    const good={probability:[.5,.3,.2],trophy_index:1,grades:[95,100,mapBAward(.2,.5,'ktk')]};
    if(parity([good],'ktk').mismatches!==0||parity([{...good,grades:[94,100,good.grades[2]]}],'ktk').mismatches!==1)
      throw Error('parity check');
    console.log('self-test ok');
  } else {
    if(action!=='check'||!setId||!input)throw Error('Expected check SET RECORDS.jsonl');
    const records=fs.readFileSync(input,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const result=parity(records,setId);
    console.log(JSON.stringify(result));
    if(result.mismatches)process.exit(1);
  }
}
