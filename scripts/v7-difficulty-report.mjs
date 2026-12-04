// Issue #1863, owner decision 2026-12-04: v7 keeps the support-ratio-v1
// difficulty bands, computed on J's probabilities. Before the production
// switch, report the Easy, Medium and Hard counts per format for the v7
// candidate next to v6's, and flag any format that cannot fill a run.
//
//   node scripts/v7-difficulty-report.mjs PARENTS.jsonl CANDIDATE_DIR
//
// PARENTS.jsonl: the stored v6 serving puzzles the v7 build read (v6 side).
// CANDIDATE_DIR: the built v7 parts, <set>.<corpus>.jsonl (v7 side).
// Prints aggregates only: counts per format, band and pick, never puzzle ids.
//
// A puzzle counts when it is run-eligible (pack 1, pick within the format's
// limit) and meets its side's serving rule: the v6 implied-score floor, or the
// v7 findability floor with at least four candidates. A single-format run
// (eight-pick-v4) draws its first five rounds from {1 Easy, 3 Medium, 1 Hard}
// shuffled and its last three from {2 Medium, 1 Hard}. A format can fill a run
// when every round's pick has Medium and Hard puzzles and at least one of the
// first five has an Easy one (Easy otherwise falls back to Medium).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {rateDraftRunPuzzle} from '../draft-run-difficulty.mjs';
import {eligibleRunPuzzle,DRAFT_RUN_SELECTION_VERSION,earlyRoundsForSelection} from '../draft-run-policy.mjs';
import {runPickWindows,POWERED_CUBE_ENVIRONMENT} from '../draft-run.mjs';
import {meetsServingQuality,IMPLIED_SCORE_SERVING_POLICY_VERSION,FINDABILITY_SERVING_POLICY_VERSION} from '../serving-quality.mjs';

export const BANDS=Object.freeze(['easy','medium','hard']);
export const SIDES=Object.freeze({v6:IMPLIED_SCORE_SERVING_POLICY_VERSION,v7:FINDABILITY_SERVING_POLICY_VERSION});

export function tally() {
  const formats=new Map();
  return {
    add(side,puzzle) {
      if(!SIDES[side])throw Error('Unknown side.');
      const set=String(puzzle.set_id);
      const f=formats.get(set)||{v6:{stored:0,servable:0,bands:{},picks:{}},v7:{stored:0,servable:0,bands:{},picks:{}}};
      formats.set(set,f);
      const s=f[side];
      s.stored++;
      if(!eligibleRunPuzzle(puzzle)||!meetsServingQuality(puzzle,SIDES[side]))return;
      const {band}=rateDraftRunPuzzle(puzzle),pick=Number(puzzle.pick_number);
      s.servable++;
      s.bands[band]=(s.bands[band]||0)+1;
      (s.picks[pick]||=Object.fromEntries(BANDS.map(b=>[b,0])))[band]++;
    },
    report(version=DRAFT_RUN_SELECTION_VERSION) {
      const out={selection_version:version,formats:{}};
      for(const set of [...formats.keys()].sort()) {
        const f=formats.get(set),windows=runPickWindows(set===POWERED_CUBE_ENVIRONMENT?POWERED_CUBE_ENVIRONMENT:'mixed',version);
        const early=earlyRoundsForSelection(version),row={};
        for(const side of Object.keys(SIDES)) {
          const s=f[side],cell=(pick,band)=>s.picks[pick]?.[band]||0;
          const missing=[];
          windows.forEach(([a,b],round)=>{
            const has=band=>Array.from({length:b-a+1},(_,i)=>cell(a+i,band)).some(n=>n>0);
            for(const band of ['medium','hard'])if(!has(band))missing.push(`round ${round+1} ${band}`);
          });
          const easyRounds=windows.slice(0,early).filter(([a,b])=>Array.from({length:b-a+1},(_,i)=>cell(a+i,'easy')).some(n=>n>0)).length;
          if(!easyRounds)missing.push('no easy in rounds 1-'+early);
          const smallest=Math.min(...windows.flatMap(([a,b],round)=>(round<early?BANDS:['medium','hard']).map(band=>
            Array.from({length:b-a+1},(_,i)=>cell(a+i,band)).reduce((x,y)=>x+y,0))));
          row[side]={stored:s.stored,servable:s.servable,...Object.fromEntries(BANDS.map(b=>[b,s.bands[b]||0])),
            smallest_round_band:smallest,can_fill_run:missing.length===0,missing};
        }
        out.formats[set]=row;
      }
      out.short=Object.entries(out.formats).filter(([,row])=>!row.v7.can_fill_run).map(([set])=>set);
      return out;
    },
  };
}

async function* jsonLines(file) {
  const lines=readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity});
  for await(const line of lines)if(line.trim())yield JSON.parse(line);
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [parents,candidate]=process.argv.slice(2);
  if(!parents||!candidate)throw Error('Expected PARENTS.jsonl CANDIDATE_DIR');
  const t=tally();
  for await(const p of jsonLines(parents))t.add('v6',p);
  const parts=fs.readdirSync(candidate).filter(f=>f.endsWith('.jsonl')).sort();
  if(!parts.length)throw Error('No candidate parts.');
  for(const f of parts)for await(const p of jsonLines(path.join(candidate,f)))t.add('v7',p);
  console.log(JSON.stringify(t.report(),null,1));
}
