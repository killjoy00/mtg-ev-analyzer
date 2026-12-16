import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {verifyImageRefreshRelease} from '../scripts/verify-image-refresh-release.mjs';
const revision='a'.repeat(40);
test('image refresh only reads quick health and requires one marked revision on all six functions',async()=>{
  const calls=[];
  const commit=await verifyImageRefreshRelease(async(url,options)=>{
    calls.push(url);assert.ok(options.signal instanceof AbortSignal);
    assert.match(url,/^https:\/\/br-(twilight-hill-ayffyd2b|orange-feather-ayps8kep)-(draftrunapi|pack1growth|pack1api)\.compute\.c-5\.us-east-2\.aws\.neon\.tech\/health\?quick=1$/);
    return Response.json({ok:true,release_commit:revision});
  });
  assert.equal(commit,revision);assert.equal(new Set(calls).size,6);
});
test('image refresh can require the exact promoted revision',async()=>{
  assert.equal(await verifyImageRefreshRelease(async()=>Response.json({ok:true,release_commit:revision}),revision),revision);
  await assert.rejects(
    verifyImageRefreshRelease(async()=>Response.json({ok:true,release_commit:revision}),'b'.repeat(40)),
    /does not match the requested release/,
  );
  await assert.rejects(
    verifyImageRefreshRelease(async()=>Response.json({ok:true,release_commit:revision}),'main'),
    /invalid expected release commit/,
  );
});
test('image refresh rejects unavailable, unmarked and mixed deployments before maintenance',async()=>{
  for(const health of [{ok:true,release_commit:null},{ok:false,release_commit:revision},{ok:true,release_commit:'main'}]) {
    await assert.rejects(verifyImageRefreshRelease(async()=>Response.json(health)),/no verified release marker/);
  }
  await assert.rejects(verifyImageRefreshRelease(async()=>new Response('',{status:503})),/health HTTP 503/);
  let calls=0;
  await assert.rejects(verifyImageRefreshRelease(async()=>Response.json({ok:true,release_commit:calls++<5?revision:'b'.repeat(40)})),/same revision/);
});
test('image maintenance cannot deploy functions and checks revisions before remote updates',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/refresh-powered-cube-images.yml',import.meta.url),'utf8');
  assert.doesNotMatch(workflow,/functions deploy|NEON_API_KEY|build-neon-functions/);
  assert.ok(workflow.indexOf('node scripts/verify-image-refresh-release.mjs')<workflow.indexOf('bash scripts/r2_replay_shards.sh upload'));
  assert.match(workflow,/name: Normalize all served cards to deterministic main art\s+env:\s+REQUIRE_SERVED_INVENTORY: '1'\s+run: python scripts\/refresh_card_images.py/);
  // The policy is resolved for what the backend serves: the release marker is
  // verified, then the served inventory is collected, before resolution.
  const full=workflow.slice(0,workflow.indexOf('\n  repair:'));
  const verify=full.indexOf('node scripts/verify-image-refresh-release.mjs'),collect=full.indexOf('node scripts/collect_served_card_inventory.mjs "$DEV_IMPORT_API" "$PROD_IMPORT_API"'),resolve=full.indexOf('python scripts/refresh_card_images.py');
  assert.ok(verify>0&&verify<collect&&collect<resolve);
  assert.equal((full.match(/REQUIRE_SERVED_INVENTORY=1 node scripts\/refresh_card_backend_images\.mjs/g)||[]).length,2);
  assert.match(full,/generated\/served-card-inventory\.json/);
  assert.match(workflow,/name: Publish normalized replay shards to R2\s+env:\s+AWS_ACCESS_KEY_ID: .*\s+AWS_SECRET_ACCESS_KEY: .*\s+R2_ENDPOINT: .*\s+R2_BUCKET: .*\s+run: bash scripts\/r2_replay_shards.sh upload/);
  assert.match(workflow,/name: Refresh production Draft Run image metadata\s+run: \|\s+node scripts\/verify-image-refresh-release.mjs "\$\{\{ inputs\.code_commit \}\}"\s+REQUIRE_SERVED_INVENTORY=1 node scripts\/refresh_card_backend_images.mjs/);
  assert.doesNotMatch(workflow,/pull-requests: write/);
  assert.match(workflow,/push origin "HEAD:refs\/heads\/\$branch"/);
  assert.doesNotMatch(workflow,/push origin "HEAD:\$branch"/);
  assert.doesNotMatch(workflow,/gh pr create/);
  assert.doesNotMatch(workflow,/push origin HEAD:main/);
  const fullRefresh=fs.readFileSync(new URL('../scripts/refresh_card_backend_images.mjs',import.meta.url),'utf8');
  const targetedRefresh=fs.readFileSync(new URL('../scripts/repair_card_backend_image.mjs',import.meta.url),'utf8');
  assert.match(fullRefresh,/action:'refresh-image-page-v2'/);
  assert.match(targetedRefresh,/action:'refresh-image-page-v2'/);
  assert.doesNotMatch(fullRefresh,/action:'refresh-image-page',/);
  assert.doesNotMatch(targetedRefresh,/action:'refresh-image-page',/);
  const publication=fs.readFileSync(new URL('../.github/workflows/publish-card-image-source.yml',import.meta.url),'utf8');
  assert.match(publication,/\[publish-card-image-source\]/);
  assert.match(publication,/bash scripts\/r2_replay_shards.sh hydrate/);
  assert.match(publication,/python scripts\/refresh_card_images.py/);
  assert.match(publication,/npm test/);
  assert.match(publication,/git push origin "HEAD:refs\/heads\/\$branch"/);
  assert.doesNotMatch(publication,/git push origin "HEAD:\$branch"/);
  assert.doesNotMatch(publication,/gh pr create/);
  const acceptance=fs.readFileSync(new URL('./release-functions-smoke.mjs',import.meta.url),'utf8');
  assert.equal((acceptance.match(/await verifyMarkers\(/g)||[]).length,2,'Release acceptance checks markers before and after gameplay');
  // The closing check is the one that catches a redeploy landing underneath an
  // acceptance run, so it must never wait for the revision to become right.
  assert.match(acceptance.slice(acceptance.lastIndexOf('await verifyMarkers(')),/^await verifyMarkers\(\)/,
    'The closing marker check must not be given a settle window');
});

test('targeted image repair is scoped, ordered and keeps dispatch inputs out of run scripts',()=>{
  const workflow=fs.readFileSync(new URL('../.github/workflows/refresh-powered-cube-images.yml',import.meta.url),'utf8');
  assert.match(workflow,/mode:\s+description:[^\n]+\s+type: choice\s+required: false\s+default: full\s+options:\s+- full\s+- targeted/);
  assert.match(workflow,/refresh:\s+if: inputs\.mode != 'targeted'/);
  const repair=workflow.slice(workflow.indexOf('\n  repair:\n'));
  assert.match(repair,/if: inputs\.mode == 'targeted'/);
  assert.doesNotMatch(repair,/python scripts\/refresh_card_images\.py/);
  assert.doesNotMatch(repair,/scripts\/refresh_card_backend_images\.mjs/);
  assert.match(repair,/timeout-minutes: 45/);
  assert.match(repair,/name: Hydrate all replay shards for targeted audit\s+env:\s+AWS_ACCESS_KEY_ID: .*\s+AWS_SECRET_ACCESS_KEY: .*\s+R2_ENDPOINT: .*\s+R2_BUCKET: .*\s+run: bash scripts\/r2_replay_shards\.sh hydrate/);
  const hydrateBlock=repair.slice(
    repair.indexOf('Hydrate all replay shards for targeted audit'),
    repair.indexOf('Repair exact card image metadata'),
  );
  assert.doesNotMatch(hydrateBlock,/REPLAY_SETS/);
  assert.match(repair,/name: Export validated targeted environments[\s\S]*?generated\/card-image-repair\/report\.json[\s\S]*?GITHUB_ENV/);
  assert.match(repair,/name: Publish targeted replay shards to R2[\s\S]*?r2_replay_shards\.sh upload[\s\S]*?r2_replay_shards\.sh verify/);
  assert.doesNotMatch(repair,/REPLAY_SETS: \$\{\{ inputs\.environments \}\}/);
  for(const stage of ['development-repair','development-verify','production-repair','production-verify']) {
    assert.match(repair,new RegExp(`CARD_IMAGE_BACKEND_STAGE: ${stage}\\n\\s+CARD_IMAGE_BACKEND_DIAGNOSTICS: generated/card-image-repair/backend/${stage}\\.json`));
  }
  assert.ok(
    repair.indexOf('Upload repair diagnostics') >
    repair.indexOf('Verify production targeted image metadata and gameplay'),
  );
  assert.match(repair,/generated\/card-image-repair\/backend\/\*\.json/);
  assert.ok(
    repair.indexOf('node scripts/verify-image-refresh-release.mjs "$EXPECTED_COMMIT"') <
    repair.indexOf('bash scripts/r2_replay_shards.sh upload'),
  );
  assert.ok(
    repair.indexOf('Repair development Draft Run image metadata') <
    repair.indexOf('Verify development targeted image metadata and gameplay'),
  );
  assert.ok(
    repair.indexOf('Verify development targeted image metadata and gameplay') <
    repair.indexOf('Re-verify marked, matching backend releases'),
  );
  assert.ok(
    repair.indexOf('Re-verify marked, matching backend releases') <
    repair.indexOf('Repair production Draft Run image metadata'),
  );
  assert.match(repair,/automation\/card-image-repair-\$\{GITHUB_RUN_ID\}-\$\{GITHUB_RUN_ATTEMPT\}/);
  assert.match(repair,/push origin "HEAD:refs\/heads\/\$branch"/);
  assert.doesNotMatch(repair,/gh pr create|push origin HEAD:main/);

  const lines=repair.split('\n');
  let runIndent=null;
  for(const line of lines) {
    const indent=line.match(/^\s*/)[0].length;
    const run=line.match(/^(\s*)run:\s*(.*)$/);
    if(run) {
      runIndent=run[1].length;
      assert.doesNotMatch(line,/\$\{\{\s*inputs\./);
      if(!['|','>'].includes(run[2].trim()))runIndent=null;
      continue;
    }
    if(runIndent!==null) {
      if(line.trim()&&indent<=runIndent)runIndent=null;
      else assert.doesNotMatch(line,/\$\{\{\s*inputs\./);
    }
  }
});
