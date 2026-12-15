import {relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ESLint} from 'eslint';
import {listTrackedJavaScript} from './check-tracked-js-syntax.mjs';
import existing from './lint-unused-baseline.json' with {type:'json'};

export function createLinter() {
  return new ESLint({overrideConfigFile:'scripts/eslint.config.mjs',globInputPaths:false});
}

// Preserve only named, pre-existing unused bindings in their original files.
// Allow deletions. A second occurrence or a different rule always fails.
export function outstanding(file,messages,baseline=existing) {
  const allowed=[...(baseline[file]??[])];
  return messages.filter(problem=>{
    if(problem.ruleId!=='no-unused-vars')return true;
    const name=/^'([^']+)' /.exec(problem.message)?.[1];
    const at=allowed.indexOf(name);
    if(at<0)return true;
    allowed.splice(at,1);
    return false;
  });
}

async function lint() {
  const files=listTrackedJavaScript().filter(file=>!file.startsWith('mobile/'));
  const eslint=createLinter();
  const results=await eslint.lintFiles(files);
  if(!files.length||results.length!==files.length)throw Error('Incomplete source selection');
  let failures=0,known=0;
  for(const {filePath,messages} of results) {
    const file=relative(process.cwd(),filePath).split(sep).join('/');
    const problems=outstanding(file,messages);
    known+=messages.length-problems.length;
    for(const {line,column,message,ruleId} of problems) {
      console.error(JSON.stringify(file)+' '+line+':'+column+' '+(ruleId||'lint')+' '+message);
      failures++;
    }
  }
  console.log('Linted '+files.length+' tracked sources. '+known+' existing unused bindings, '+failures+' errors.');
  if(failures)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await lint();
