// Issue #1863: which shipped-refit run supplies each format's sealed scores.
// The main run (pool-aware-v7-joint-shipped-refit.yml) supplies every format,
// unless a format's job could not finish there (MOM exceeds GitHub's 360-minute
// job limit). Such formats come from supplement runs of
// pool-aware-v7-joint-shipped-refit-split.yml, and only those: each format
// comes from exactly one supplement, and together the supplements cover
// exactly the main run's failed jobs. Owner decisions 2026-12-03 (MOM, then
// DMU and OTJ; research/POOL-AWARE-V7-JOINT-PROTOCOL.md).
//
//   node scripts/v7-refit-sources.mjs MAIN_RUN.json MAIN_JOBS.json [SUPPLEMENT_RUN.json SUPPLEMENT_DIR]...
//
// Run files: {id, status, conclusion, workflowName}; jobs: [{name, status, conclusion}].
// Prints {"<set>": "<run id>"} for every supplemented format.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const MAIN_WORKFLOW='Pool-aware v7 joint - shipped refit and second shadow';
export const SPLIT_WORKFLOW='Pool-aware v7 joint - shipped refit split';
const JOB=/^Shipped refit - ([a-z0-9-]+)$/,SET=/^[a-z0-9-]+$/,RUN=/^[1-9][0-9]{4,20}$/;

export function refitSources({main,mainJobs,supplements=[]}) {
  if(main?.workflowName!==MAIN_WORKFLOW||main.status!=='completed')throw Error('The main run is not a completed shipped-refit run.');
  if(!supplements.length) {
    if(main.conclusion!=='success')throw Error('The shipped-refit run did not succeed and no supplement run was given.');
    return {};
  }
  const ids=new Set([String(main.id)]),sources={};
  for(const {run,sets} of supplements) {
    if(!RUN.test(String(run?.id))||ids.has(String(run.id)))throw Error('Invalid supplement run.');
    ids.add(String(run.id));
    if(run.workflowName!==SPLIT_WORKFLOW||run.status!=='completed'||run.conclusion!=='success')
      throw Error('The supplement is not a successful shipped-refit split run.');
    if(!sets.length||new Set(sets).size!==sets.length||sets.some(s=>!SET.test(s)))throw Error('Invalid supplement formats.');
    for(const s of sets) {
      if(sources[s])throw Error(`${s}: more than one supplement run supplies this format.`);
      sources[s]=String(run.id);
    }
  }
  if(!['success','failure','cancelled'].includes(main.conclusion))throw Error('Unexpected main-run conclusion.');
  const failed=new Set(),seen=new Set();
  for(const job of mainJobs) {
    const m=JOB.exec(job.name||'');
    if(!m)throw Error(`Unexpected job in the main run: ${job.name}`);
    if(seen.has(m[1]))throw Error(`Duplicate job in the main run: ${m[1]}`);
    seen.add(m[1]);
    if(job.status!=='completed')throw Error(`${m[1]}: the main-run job has not completed.`);
    if(job.conclusion!=='success')failed.add(m[1]);
  }
  const supplied=Object.keys(sources);
  if(!failed.size||failed.size!==supplied.length||supplied.some(s=>!failed.has(s)))
    throw Error(`The supplements must cover exactly the main run's failed formats (failed: ${[...failed].sort().join(',')||'none'}; supplied: ${supplied.sort().join(',')||'none'}).`);
  return Object.fromEntries(supplied.sort().map(s=>[s,sources[s]]));
}

export function summarySets(dir) {
  return fs.readdirSync(dir).filter(f=>/^v7-corpus-scores-[a-z0-9-]+\.json$/.test(f)).map(f=>f.slice('v7-corpus-scores-'.length,-5)).sort();
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [mainFile,jobsFile,...pairs]=process.argv.slice(2);
  if(!mainFile||!jobsFile||pairs.length%2)
    throw Error('Expected MAIN_RUN.json MAIN_JOBS.json [SUPPLEMENT_RUN.json SUPPLEMENT_DIR]...');
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
  const supplements=[];
  for(let i=0;i<pairs.length;i+=2)supplements.push({run:read(pairs[i]),sets:summarySets(pairs[i+1])});
  console.log(JSON.stringify(refitSources({main:read(mainFile),mainJobs:read(jobsFile),supplements})));
}
