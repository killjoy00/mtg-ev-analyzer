// Issue #1863: which shipped-refit run supplies each format's sealed scores.
// The main run (pool-aware-v7-joint-shipped-refit.yml) supplies every format,
// unless a format's job could not finish there (MOM exceeds GitHub's 360-minute
// job limit). Such formats come from one supplement run of
// pool-aware-v7-joint-shipped-refit-split.yml, and only those: the supplement's
// formats must equal exactly the main run's failed jobs. Owner decision
// 2026-12-03 (research/POOL-AWARE-V7-JOINT-PROTOCOL.md).
//
//   node scripts/v7-refit-sources.mjs MAIN_RUN.json MAIN_JOBS.json [SUPPLEMENT_RUN.json SUPPLEMENT_DIR]
//
// Run files: {id, status, conclusion, workflowName}; jobs: [{name, status, conclusion}].
// Prints {"<set>": "<run id>"} for every supplemented format.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const MAIN_WORKFLOW='Pool-aware v7 joint - shipped refit and second shadow';
export const SPLIT_WORKFLOW='Pool-aware v7 joint - shipped refit split';
const JOB=/^Shipped refit - ([a-z0-9-]+)$/,SET=/^[a-z0-9-]+$/,RUN=/^[1-9][0-9]{4,20}$/;

export function refitSources({main,mainJobs,supplement=null,supplementSets=[]}) {
  if(main?.workflowName!==MAIN_WORKFLOW||main.status!=='completed')throw Error('The main run is not a completed shipped-refit run.');
  if(!supplement) {
    if(main.conclusion!=='success')throw Error('The shipped-refit run did not succeed and no supplement run was given.');
    return {};
  }
  if(!RUN.test(String(supplement.id))||String(supplement.id)===String(main.id))throw Error('Invalid supplement run.');
  if(supplement.workflowName!==SPLIT_WORKFLOW||supplement.status!=='completed'||supplement.conclusion!=='success')
    throw Error('The supplement is not a successful shipped-refit split run.');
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
  const supplied=new Set(supplementSets);
  if(supplied.size!==supplementSets.length||[...supplied].some(s=>!SET.test(s)))throw Error('Invalid supplement formats.');
  if(!failed.size||failed.size!==supplied.size||[...failed].some(s=>!supplied.has(s)))
    throw Error(`The supplement must cover exactly the main run's failed formats (failed: ${[...failed].sort().join(',')||'none'}; supplied: ${[...supplied].sort().join(',')||'none'}).`);
  return Object.fromEntries([...supplied].sort().map(s=>[s,String(supplement.id)]));
}

export function summarySets(dir) {
  return fs.readdirSync(dir).filter(f=>/^v7-corpus-scores-[a-z0-9-]+\.json$/.test(f)).map(f=>f.slice('v7-corpus-scores-'.length,-5)).sort();
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [mainFile,jobsFile,supplementFile,supplementDir]=process.argv.slice(2);
  if(!mainFile||!jobsFile||Boolean(supplementFile)!==Boolean(supplementDir))
    throw Error('Expected MAIN_RUN.json MAIN_JOBS.json [SUPPLEMENT_RUN.json SUPPLEMENT_DIR]');
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
  console.log(JSON.stringify(refitSources({main:read(mainFile),mainJobs:read(jobsFile),
    supplement:supplementFile?read(supplementFile):null,supplementSets:supplementDir?summarySets(supplementDir):[]})));
}
