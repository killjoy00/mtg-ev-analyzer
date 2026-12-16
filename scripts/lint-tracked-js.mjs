import {relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ESLint} from 'eslint';
import {listTrackedJavaScript} from './check-tracked-js-syntax.mjs';

export function createLinter() {
  return new ESLint({overrideConfigFile:'scripts/eslint.config.mjs',globInputPaths:false});
}

async function lint() {
  const files=listTrackedJavaScript().filter(file=>!file.startsWith('mobile/'));
  const eslint=createLinter();
  const results=await eslint.lintFiles(files);
  if(!files.length||results.length!==files.length)throw Error('Incomplete source selection');
  let failures=0;
  for(const {filePath,messages} of results) {
    const file=relative(process.cwd(),filePath).split(sep).join('/');
    for(const {line,column,message,ruleId} of messages) {
      console.error(JSON.stringify(file)+' '+line+':'+column+' '+(ruleId||'lint')+' '+message);
      failures++;
    }
  }
  console.log('Linted '+files.length+' tracked sources. '+failures+' errors.');
  if(failures)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await lint();
