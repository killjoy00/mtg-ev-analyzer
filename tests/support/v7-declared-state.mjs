// Preload (`node --import ./tests/support/v7-declared-state.mjs`): run code as
// the generated v7 rollout commit would, without editing the working tree.
// draft-run.mjs and serving-quality.mjs at the repository root are loaded with
// the exact edits `node scripts/v7-corpus.mjs declare` makes (declareV7), for
// the release names in model-versions.json (v7). PACK1_V7_DECLARED_VERSION
// overrides the corpus name, for checks of the naming rules.
// Only module loading is affected: a test that reads those files as text still
// sees the committed bytes.
import {register} from 'node:module';
import modelVersions from '../../model-versions.json' with {type:'json'};
export const DEFAULT_DECLARED_VERSION=modelVersions.v7.corpus_version;
const version=process.env.PACK1_V7_DECLARED_VERSION||DEFAULT_DECLARED_VERSION;
register('./v7-declared-hooks.mjs',import.meta.url,{data:{version,root:new URL('../../',import.meta.url).href}});
// Lets a parent process confirm that each child really loaded the declared modules.
if(process.env.PACK1_V7_DECLARED_MARK==='1')process.stdout.write(`# v7 declared state: ${version}\n`);
