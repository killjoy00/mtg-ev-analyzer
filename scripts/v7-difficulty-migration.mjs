import fs from 'node:fs';
import {functionText} from './v7-serving-migration.mjs';
import {V7_PARENT_CORPUS_VERSION} from '../corpus-components.mjs';
import {V7_DIFFICULTY_VERSION} from '../draft-run-difficulty.mjs';

// Reuse the 0089 implementations and keep v6 on the original function paths.
export function v7DifficultyFunctions(sql) {
  const valid=`NOT IN ('support-ratio-v1','${V7_DIFFICULTY_VERSION}')`;
  const validation=parent=>` ${valid} OR (p_difficulty='${V7_DIFFICULTY_VERSION}' AND ${parent}<>'${V7_PARENT_CORPUS_VERSION}')`;
  return [
    functionText(sql,'pack1_register_readiness_key').replace("<>'support-ratio-v1'",validation('p_parent')),
    functionText(sql,'pack1_build_serving_snapshot').replace("<>'support-ratio-v1'",validation('p_parent_version')),
    functionText(sql,'pack1_select_serving_run_v1').replaceAll("r.difficulty_version='support-ratio-v1'","r.difficulty_version=p_difficulty_version"),
  ].join('\n\n');
}
if(process.argv[1]?.endsWith('/v7-difficulty-migration.mjs'))
  console.log(v7DifficultyFunctions(fs.readFileSync('migrations/0089_v7_findability_serving_policies.sql','utf8')));
