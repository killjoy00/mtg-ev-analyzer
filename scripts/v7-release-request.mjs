// Issue #1863, v7 release step 6: the owner's request file gate. The v7
// rebuild and release workflows refuse to touch any data unless main holds a
// request file whose every field equals the dispatched inputs and which
// records the owner's approval (research/POOL-AWARE-V7-JOINT-PROTOCOL.md,
// "plan from the verdict to live"). Rebuild names must equal model-versions.json v7.
//
//   node scripts/v7-release-request.mjs rebuild   (reads INPUT_* from the environment)
//   node scripts/v7-release-request.mjs release
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import modelVersions from '../model-versions.json' with {type:'json'};

export const REQUEST_FILES=Object.freeze({
  rebuild:'.github/v7-corpus-rebuild-request.json',
  release:'.github/v7-corpus-release-request.json',
});
const SHA=/^[a-f0-9]{40}$/,RUN=/^[1-9][0-9]{4,20}$/,VERSION=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const approval=value=>typeof value==='string'&&value.replace(/\s/g,'').length>=8;

export function validateRequest(kind,request,inputs) {
  if(!request||typeof request!=='object'||Array.isArray(request))throw Error('The owner request file is missing or invalid.');
  const keys=kind==='rebuild'
    ?['corpus_version','model_version','operation','owner_approval','shipped_refit_run_id','supplement_run_ids']
    :['action','bridge_commit','candidate_run_id','operation','owner_approval','release_commit','stage_run_id','target'];
  if(Object.keys(request).sort().join(',')!==keys.join(','))throw Error('The owner request file has unexpected or missing fields.');
  if(!approval(request.owner_approval))throw Error('The owner request file records no owner approval.');
  if(kind==='rebuild') {
    if(request.operation!=='rebuild-v7-corpus')throw Error('Wrong request operation.');
    if(!VERSION.test(request.corpus_version)||!VERSION.test(request.model_version)||!RUN.test(request.shipped_refit_run_id))throw Error('Invalid rebuild request values.');
    if(request.corpus_version!==modelVersions.v7.corpus_version||request.model_version!==modelVersions.v7.model_version)
      throw Error('The requested names differ from model-versions.json v7.');
    if(request.shipped_refit_run_id!==inputs.shipped_refit_run_id)throw Error('The dispatched shipped-refit run is not the one the owner approved.');
    // Split runs for formats whose main-run job could not finish (scripts/v7-refit-sources.mjs); [] when none.
    const supplements=request.supplement_run_ids;
    if(!Array.isArray(supplements)||supplements.some(id=>typeof id!=='string'||!RUN.test(id))
       ||new Set([request.shipped_refit_run_id,...supplements]).size!==supplements.length+1)
      throw Error('Invalid supplement runs.');
    const dispatched=String(inputs.supplement_run_ids||'').trim().split(/\s+/).filter(Boolean);
    if(supplements.join(' ')!==dispatched.join(' '))throw Error('The dispatched supplement runs are not the ones the owner approved.');
    return request;
  }
  if(kind!=='release')throw Error('Unknown request kind.');
  if(request.operation!=='release-v7-corpus')throw Error('Wrong request operation.');
  if(!['development','production'].includes(request.target))throw Error('Invalid target.');
  if(!['stage','prepare-difficulty','activate','rollback','verify-active'].includes(request.action))throw Error('Invalid action.');
  if(request.action==='prepare-difficulty'&&request.target!=='development')
    throw Error('Difficulty-only preparation is for the staged development target.');
  if(!RUN.test(request.candidate_run_id)||!SHA.test(request.release_commit))throw Error('Invalid release request values.');
  const needsStage=request.action!=='stage';
  if(needsStage?!(RUN.test(request.stage_run_id||'')&&SHA.test(request.bridge_commit||'')):(request.stage_run_id!==null||request.bridge_commit!==null))
    throw Error('stage_run_id and bridge_commit are required after staging and must be null for staging.');
  for(const key of ['target','action','candidate_run_id','release_commit'])
    if(request[key]!==inputs[key])throw Error(`The dispatched ${key} is not the one the owner approved.`);
  for(const key of ['stage_run_id','bridge_commit'])
    if((request[key]||'')!==(inputs[key]||''))throw Error(`The dispatched ${key} is not the one the owner approved.`);
  return request;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const kind=process.argv[2];
  const file=REQUEST_FILES[kind];
  if(!file)throw Error('Expected rebuild or release.');
  if(!fs.existsSync(file))throw Error(`No owner request: ${file} is not on this commit. Nothing was read or changed.`);
  const inputs={shipped_refit_run_id:process.env.INPUT_SHIPPED_REFIT_RUN_ID,supplement_run_ids:process.env.INPUT_SUPPLEMENT_RUN_IDS,target:process.env.INPUT_TARGET,action:process.env.INPUT_ACTION,
    candidate_run_id:process.env.INPUT_CANDIDATE_RUN_ID,release_commit:process.env.INPUT_RELEASE_COMMIT,
    stage_run_id:process.env.INPUT_STAGE_RUN_ID,bridge_commit:process.env.INPUT_BRIDGE_COMMIT};
  const request=validateRequest(kind,JSON.parse(fs.readFileSync(file,'utf8')),inputs);
  // Values for later steps; the approval text itself is not echoed.
  if(process.env.GITHUB_ENV&&kind==='rebuild')
    fs.appendFileSync(process.env.GITHUB_ENV,`V7_CORPUS_VERSION=${request.corpus_version}\nV7_MODEL_VERSION=${request.model_version}\n`);
  console.log(`Owner request for ${request.operation} validated.`);
}
