// Preload (`node --import ./tests/support/v7-declared-state.mjs`): run code as
// the generated v7 rollout commit would, without editing the working tree.
// draft-run.mjs and serving-quality.mjs at the repository root are loaded with
// the exact edits `node scripts/v7-corpus.mjs declare` makes (declareV7).
// Only module loading is affected: a test that reads those files as text still
// sees the committed bytes. The version comes from PACK1_V7_DECLARED_VERSION,
// or a neutral fixture name (never an elite-trophy-* name; test_all_trophies
// rejects those in tests).
import {register} from 'node:module';
export const DEFAULT_DECLARED_VERSION='fixture-colour-stage-v7';
const version=process.env.PACK1_V7_DECLARED_VERSION||DEFAULT_DECLARED_VERSION;
register('./v7-declared-hooks.mjs',import.meta.url,{data:{version,root:new URL('../../',import.meta.url).href}});
// Lets a parent process confirm that each child really loaded the declared modules.
if(process.env.PACK1_V7_DECLARED_MARK==='1')process.stdout.write(`# v7 declared state: ${version}\n`);
