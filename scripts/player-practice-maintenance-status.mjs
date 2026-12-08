// Existing Actions operational channel. Only sanitized status categories are
// reported; never publish player, database, financial or raw log details.
import {pathToFileURL} from 'node:url';
const repo='killjoy00/mtg-ev-analyzer';
const workflow='player-practice-precompute.yml';
export function consecutivePreparationFailures(current,previous){
 const relevant=['success','failure','cancelled','timed_out'];
 if(!relevant.includes(current))throw Error('Unknown current preparation status');
 let failures=0;
 for(const outcome of [current,...previous]){
  if(!relevant.includes(outcome))continue;
  if(outcome==='success')break;
  failures++;
 }
 return failures>=2?'consecutive_failures':failures?'one_failure':'healthy';
}
export async function inspectPracticeMaintenance({fetcher=fetch,token,runId,current}){
 if(!token||!/^\d+$/.test(String(runId)))throw Error('Missing maintenance history access');
 const load=async path=>{
  const response=await fetcher('https://api.github.com/repos/'+repo+path,{headers:{authorization:'Bearer '+token,accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Maintenance history unavailable');
  return response.json();
 };
 // Recent completed scheduled/import runs on main. Exclude manual runs
 // (their target may be development), dormant skipped gates and this run.
 const runs=(await load('/actions/workflows/'+workflow+'/runs?branch=main&status=completed&per_page=20')).workflow_runs;
 if(!Array.isArray(runs))throw Error('Invalid maintenance history');
 const outcomes=[];
 for(const run of runs.filter(r=>String(r.id)!==String(runId)&&['schedule','workflow_run'].includes(r.event)&&Number.isSafeInteger(r.id)).slice(0,5)){
  const jobs=(await load('/actions/runs/'+run.id+'/jobs?per_page=50')).jobs;
  if(!Array.isArray(jobs))throw Error('Invalid maintenance job history');
  const job=jobs.find(j=>j.name==='precompute');
  if(job&&['success','failure','cancelled','timed_out'].includes(job.conclusion))outcomes.push(job.conclusion);
  if(outcomes.length===2||outcomes.at(-1)==='success')break;
 }
 return consecutivePreparationFailures(current,outcomes);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  if(process.env.GITHUB_REPOSITORY!==repo)throw Error('Unexpected repository');
  const status=await inspectPracticeMaintenance({token:process.env.GITHUB_TOKEN,runId:process.env.GITHUB_RUN_ID,current:process.env.CURRENT_RESULT});
  console.log(JSON.stringify({event:'practice_maintenance_status',status}));
  if(status==='consecutive_failures')console.warn('::warning title=Practice ratings::Consecutive preparation failures; inspect workflow runs.');
 }catch{
  console.warn('::warning title=Practice ratings::Preparation history unavailable.');
 }
}
