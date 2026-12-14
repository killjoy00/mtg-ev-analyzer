// Verify that production serves exactly the deployed site, byte for byte.
//
// A successful GitHub Pages deployment is not evidence of a working site: on
// December 13, 2026 a deployment reported success while production served
// bodies that did not match the artifact. This check fetches every file in
// the site manifest from production, with a per-run query string so each
// request reaches GitHub Pages rather than a cached CDN copy, and compares
// status, size, SHA-256 and content type.
//
// Usage:
//   node scripts/verify-pages-deployment.mjs --site _site [--origin https://packone.pro]
//     [--token <cache key>] [--deadline-seconds 600] [--concurrency 8]
//
// Writes artifacts/pages-deployment-verify.json (paths and reasons only).
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {MANIFEST_PATH,normalizeManifest,productionUrl,responseMismatch} from './pages-site-manifest.mjs';

const sleep=ms=>new Promise(done=>setTimeout(done,ms));

async function fetchFile(fetcher,origin,file,token) {
  try {
    const response=await fetcher(productionUrl(origin,file.path,token),{
      redirect:'manual',
      headers:{'user-agent':'pack-one-pages-verify','cache-control':'no-cache'},
      signal:AbortSignal.timeout(30000),
    });
    const body=Buffer.from(await response.arrayBuffer());
    return responseMismatch(file,{status:response.status,contentType:response.headers.get('content-type'),body});
  } catch(error) {
    return 'fetch_error:'+String(error?.cause?.code||error?.name||'unknown').slice(0,40);
  }
}

// Check files with bounded concurrency. Returns [{path,reason}] for failures.
export async function checkFiles({origin,files,token,fetcher=fetch,concurrency=8}) {
  const failures=[];
  let next=0;
  async function worker() {
    while(next<files.length) {
      const file=files[next++];
      const reason=await fetchFile(fetcher,origin,file,token);
      if(reason)failures.push({path:file.path,reason});
    }
  }
  await Promise.all(Array.from({length:Math.max(1,Math.min(concurrency,files.length))},worker));
  return failures.sort((a,b)=>a.path<b.path?-1:1);
}

// Retry only the failing files until they match or the deadline passes.
// Pages can take a short time to serve a new deployment everywhere.
export async function verifyDeployment({origin,manifest,token,fetcher=fetch,deadlineMs=600000,retryMs=20000,concurrency=8,now=Date.now,wait=sleep,log=console.log}) {
  const clean=normalizeManifest(manifest);
  const started=now();
  let pending=clean.files,round=0,failures=[];
  for(;;) {
    round++;
    failures=await checkFiles({origin,files:pending,token:`${token}-${round}`,fetcher,concurrency});
    // The live manifest must also be the one just deployed.
    const live=await liveManifestHash({origin,token:`${token}-${round}`,fetcher});
    if(live!==clean.content_sha256)failures.push({path:MANIFEST_PATH,reason:live?'manifest_mismatch':'manifest_unavailable'});
    log(`Round ${round}: ${pending.length} checked, ${failures.length} not yet correct.`);
    if(!failures.length||now()-started+retryMs>deadlineMs)break;
    pending=clean.files.filter(file=>failures.some(failure=>failure.path===file.path));
    await wait(retryMs);
  }
  return {
    passed:!failures.length,
    content_sha256:clean.content_sha256,
    files:clean.files.length,
    rounds:round,
    failures:failures.slice(0,200),
    failure_count:failures.length,
  };
}

export async function liveManifestHash({origin,token,fetcher=fetch}) {
  try {
    const response=await fetcher(productionUrl(origin,MANIFEST_PATH,token),{
      redirect:'manual',headers:{'user-agent':'pack-one-pages-verify','cache-control':'no-cache'},signal:AbortSignal.timeout(30000),
    });
    if(response.status!==200)return null;
    return normalizeManifest(await response.text()).content_sha256;
  } catch {return null;}
}

function argument(args,name,fallback) {
  const index=args.indexOf(name);
  return index<0?fallback:args[index+1];
}

if(import.meta.url===pathToFileURL(process.argv[1]||'').href) {
  const args=process.argv.slice(2);
  const site=argument(args,'--site');
  if(!site)throw Error('--site <dir> is required');
  const origin=argument(args,'--origin','https://packone.pro');
  const token=argument(args,'--token',String(Date.now()));
  const deadlineMs=Number(argument(args,'--deadline-seconds','600'))*1000;
  const concurrency=Number(argument(args,'--concurrency','8'));
  const manifest=JSON.parse(await readFile(resolve(site,MANIFEST_PATH),'utf8'));
  const result=await verifyDeployment({origin,manifest,token,deadlineMs,concurrency});
  await mkdir('artifacts',{recursive:true});
  await writeFile('artifacts/pages-deployment-verify.json',JSON.stringify({origin,...result},null,2)+'\n');
  if(result.passed)console.log(`PASS: production serves all ${result.files} files byte for byte (${result.content_sha256}).`);
  else {
    console.error(`FAIL: ${result.failure_count} production responses do not match the deployed site.`);
    for(const failure of result.failures.slice(0,40))console.error(`  ${failure.path}: ${failure.reason}`);
    process.exitCode=1;
  }
}
