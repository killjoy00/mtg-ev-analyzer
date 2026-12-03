// Import draft-run.mjs and serving-quality.mjs as the generated v7 rollout
// commit leaves them (scripts/v7-corpus.mjs declare). The copies sit beside the
// originals so relative imports resolve, and are removed once imported.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {declareV7} from '../../scripts/v7-corpus.mjs';

export async function declaredModules() {
  const root=new URL('../../',import.meta.url);
  const read=file=>fs.readFileSync(new URL(file,root),'utf8');
  const texts=declareV7({'draft-run.mjs':read('draft-run.mjs'),'serving-quality.mjs':read('serving-quality.mjs')});
  const id=randomUUID(),servingFile=`.v7-declared-serving-${id}.mjs`,draftFile=`.v7-declared-draft-run-${id}.mjs`;
  fs.writeFileSync(new URL(servingFile,root),texts['serving-quality.mjs']);
  fs.writeFileSync(new URL(draftFile,root),texts['draft-run.mjs'].replace("from './serving-quality.mjs'",`from './${servingFile}'`));
  try {
    return {draftRun:await import(new URL(draftFile,root).href),servingQuality:await import(new URL(servingFile,root).href),texts};
  } finally {fs.rmSync(new URL(draftFile,root),{force:true});fs.rmSync(new URL(servingFile,root),{force:true});}
}
