import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import { ALWAYS_STEPS, backendExecutionPlan, classifyBackendChanges, filterBackendChangedPaths, loadBackendMap, matchesGlob } from '../scripts/backend-gate-scope.mjs';

const map = loadBackendMap();

const workflowTriggers=[...readFileSync('.github/workflows/backend-gate.yml','utf8').matchAll(/^      - '([^']+)'$/gm)].map(match=>match[1]);

function fullPathExample(glob) {
  if(!glob.includes('*')) return glob;
  if(glob==='migrations/**') return 'migrations/9999_probe.sql';
  throw new Error('Add a representative full-path example for '+glob);
}

test('every registered integration suite selects itself and is reachable from the workflow trigger',()=>{
  const flow=loadBackendMap();
  for(const [domain,config] of Object.entries(flow.domains))for(const suite of config.suites) {
    const result=classifyBackendChanges([suite],{map:flow});
    assert.ok(result.suites.includes(suite),suite);
    assert.ok(result.domains.includes(domain),suite);
    assert.ok(workflowTriggers.some(glob=>matchesGlob(suite,glob)),`Workflow cannot be triggered by ${suite}`);
  }
});

test('every declared full path triggers the workflow, survives filtering, and stays full when mixed with a narrow domain',()=>{
  const narrow='worker/draft-run-pool.mjs';
  for(const glob of map.full_paths) {
    const path=fullPathExample(glob);
    assert.ok(workflowTriggers.some(trigger=>matchesGlob(path,trigger)),`Workflow cannot be triggered by full path ${path}`);
    assert.deepEqual(filterBackendChangedPaths([path],map),[path],`Full path was filtered out: ${path}`);
    for(const paths of [[path],[path,narrow]]) {
      const result=classifyBackendChanges(paths,{map});
      assert.equal(result.needsNeon,true,path);
      assert.equal(result.fullSuite,true,path);
      assert.deepEqual(result.domains,Object.keys(map.domains),path);
      assert.ok(result.reasons.includes(`full-path: ${path}`),path);
    }
  }
});

test('mixed narrow domains retain every required domain without broadening to full',()=>{
  const result=classifyBackendChanges([
    'worker/draft-run-pool.mjs',
    'tests/apple-subscription-backend-smoke.mjs',
  ],{map});
  assert.equal(result.fullSuite,false);
  assert.deepEqual(result.domains,['draft_run','subscriptions']);
  assert.ok(result.suites.includes('tests/draft-run-backend-smoke.mjs'));
  assert.ok(result.suites.includes('tests/apple-subscription-backend-smoke.mjs'));
});

test('account backend-smoke change selects the complete account suites on local PostgreSQL', () => {
  const result = classifyBackendChanges(['tests/account-deletion-backend-smoke.mjs'], { map });
  assert.equal(result.fullSuite, false);
  assert.deepEqual(result.domains, ['account']);
  assert.equal(result.needsNeon,false);
  assert.deepEqual(result.alwaysSteps,['prepare-local-postgres','run-account-integration-suites']);
  assert.ok(result.suites.includes('tests/account-deletion-backend-smoke.mjs'));
  assert.ok(!result.suites.includes('tests/draft-run-backend-smoke.mjs'));
});

test('gate infrastructure, migrations, shared core, unmapped files, and empty diffs force the full suite', () => {
  for (const paths of [
    ['.github/workflows/backend-gate.yml'],
    ['.github/workflows/prepare-rebuild.yml'],
    ['scripts/backend-gate-scope.mjs'],
    ['scripts/backend-gate-map.json'],
    ['scripts/create-ci-neon-branch.mjs'],
    ['scripts/control-read.mjs'],
    ['scripts/reroll-index-schema.mjs'],
    ['tests/backend-gate-scope.test.mjs'],
    ['migrations/9999_probe.sql'],
    ['worker/schema.sql'],
    ['worker/core.mjs'],
    ['worker/index.js'],
    ['worker/request-json.mjs'],
    ['worker/ingress-auth.mjs'],
    ['game-date.mjs'],
    ['worker/retired-modes.mjs'],
    [],
  ]) {
    const result = classifyBackendChanges(paths, { map });
    assert.equal(result.needsNeon, true, paths.join(', '));
    assert.equal(result.fullSuite, true, paths.join(', '));
    assert.equal(result.suites.length, Object.values(map.domains).flatMap((domain) => domain.suites).filter((value, index, all) => all.indexOf(value) === index).length);
  }
});

test('neutral files are removed before backend classification and mixed PR noise can stay narrow', () => {
  const paths = [
    'worker/draft-run-pool.mjs',
    'docs/backend-gate.md',
    'mobile/app/index.tsx',
    'tests/draft-run-pool.test.mjs',
    'README.md',
    '.github/dependabot.yml',
  ];
  assert.deepEqual(filterBackendChangedPaths(paths), ['worker/draft-run-pool.mjs']);
  const result = classifyBackendChanges(paths, { map });
  assert.equal(result.fullSuite, false);
  assert.deepEqual(result.domains, ['draft_run']);
});

test('modules behind the full-path function routers select all actual dependent domains', () => {
  // Sponsorship serving is a draft-run feature that reuses authoritative
  // membership eligibility and player/account identity. Do not discard either
  // domain's coverage when those shared modules change.
  for (const [path, domains] of [
    ['worker/capabilities.mjs', ['draft_run','subscriptions']],
    ['worker/account-deletion.mjs', ['account']],
    ['worker/patreon.mjs', ['draft_run','subscriptions']],
    ['worker/public-identity-safety.mjs', ['account','draft_run']],
    ['worker/sponsorship-serving.mjs', ['draft_run']],
    ['worker/sponsorship-policy.mjs', ['draft_run']],
    ['worker/sponsorship-admin.mjs', ['draft_run']],
    ['worker/sponsorship-report.mjs', ['draft_run']],
  ]) {
    const result = classifyBackendChanges([path], { map });
    assert.equal(result.fullSuite, false, path);
    assert.deepEqual(result.domains, domains, path);
  }
});

test('a module imported by several domains selects each of them without broadening to full', () => {
  const standings=classifyBackendChanges(['worker/draft-run-season.mjs'],{map});
  assert.equal(standings.fullSuite,false);
  assert.deepEqual(standings.domains,['account','seasons'],'private results delivery and season standings both use the ranking helper');
  const result = classifyBackendChanges(['worker/account-session.mjs'], { map });
  assert.equal(result.fullSuite, false);
  assert.deepEqual(result.domains, ['account', 'draft_run', 'subscriptions']);
  assert.match(result.reasons.join('\n'), /shared across domains account,draft_run,subscriptions/);
});

test('every worker module has an owning domain unless only full-path files import it', () => {
  const unowned = readdirSync('worker')
    .filter((name) => /\.(?:mjs|js)$/.test(name))
    .map((name) => `worker/${name}`)
    .filter((path) => !map.full_paths.some((glob) => matchesGlob(path, glob)))
    .filter((path) => classifyBackendChanges([path], { map }).reasons.some((reason) => reason.startsWith('unmapped:')));
  assert.deepEqual(unowned, [], 'Assign new worker modules to a domain in scripts/backend-gate-map.json');
});

test('files the backend gate never runs or names stay out of the domain selection', () => {
  for (const path of ['bootstrap.mjs', 'admin/index.html']) {
    const result = classifyBackendChanges(['worker/draft-run-pool.mjs', path], { map });
    assert.equal(result.fullSuite, false, path);
    assert.deepEqual(result.domains, ['draft_run'], path);
    assert.ok(result.reasons.includes(`not used by the backend gate: ${path}`), path);
  }
  const alone = classifyBackendChanges(['bootstrap.mjs'], { map });
  assert.equal(alone.fullSuite, true);
  assert.ok(alone.reasons.includes('no backend domain selected'));
});

test('shared gateway changes explicitly force the full backend suite', () => {
  const path = 'edge/gateway.mjs';
  for (const paths of [[path], ['worker/draft-run-pool.mjs', path]]) {
    const result = classifyBackendChanges(paths, { map });
    assert.equal(result.fullSuite, true, path);
    assert.deepEqual(result.domains, Object.keys(map.domains));
    assert.ok(result.reasons.includes(`full-path: ${path}`), path);
  }
});

test('narrow routes are limited to backend smoke tests or mapped modules outside handler imports', () => {
  const cases = [
    ['worker/draft-run-pool.mjs', 'draft_run'],
    ['tests/account-deletion-backend-smoke.mjs', 'account'],
    ['tests/apple-subscription-backend-smoke.mjs', 'subscriptions'],
    ['tests/daily-generation-backend-smoke.mjs', 'daily'],
    ['tests/corpus-version-backend-smoke.mjs', 'corpus'],
  ];
  for (const [path, domain] of cases) {
    const result = classifyBackendChanges([path], { map });
    assert.equal(result.fullSuite, false, path);
    assert.deepEqual(result.domains, [domain], path);
  }
});


test('long-running corpus admin/readiness suites use their own isolated Neon domain without dropping checks', () => {
  const first=map.domains.corpus;
  const slow=map.domains.corpus_readiness;
  assert.ok(first&&slow,'Both corpus domains must remain defined');
  assert.deepEqual(slow.suites,[
    'tests/corpus-admin-backend-smoke.mjs',
    'tests/corpus-readiness-backend-smoke.mjs',
  ]);
  assert.equal(first.suites.length,11,'All other corpus integrations remain in the original domain');
  for(const path of slow.suites) {
    assert.ok(!first.suites.includes(path),'Each long suite should run only once');
    const route=classifyBackendChanges([path],{map});
    assert.ok(route.domains.includes('corpus_readiness'),path+' must trigger a Neon job');
  }
  const all=Object.values(map.domains).flatMap(domain=>domain.suites);
  assert.equal(new Set(all).size,all.length,'No backend suite may run in two domains');
  const core=classifyBackendChanges(['worker/corpus-readiness.mjs'],{map});
  assert.ok(core.domains.includes('corpus'));
  assert.ok(core.domains.includes('corpus_readiness'),
    'Changes to corpus internals must still run both isolated groups');
  const full=classifyBackendChanges(['scripts/backend-gate-map.json'],{map});
  assert.equal(full.fullSuite,true);
  assert.deepEqual(full.domains,Object.keys(map.domains),
    'A routing change must still run all backend domains, including the new one');
});

test('season smoke suite itself remains a narrow seasons route and schedules destructive fixtures last', () => {
  const result = classifyBackendChanges(['tests/season-backend-smoke.mjs'], { map });
  assert.equal(result.fullSuite, false);
  assert.deepEqual(result.domains, ['seasons']);
  assert.equal(result.seasonDestructive, true);
  assert.ok(result.suites.includes('tests/season-backend-smoke.mjs'));
});

test('root web files remain classified and fail closed while a neutral-only filtered list is full', () => {
  assert.equal(classifyBackendChanges(['web-only.mjs'], { map }).fullSuite, true);
  assert.equal(classifyBackendChanges(['README.md', 'docs/only.md', 'mobile/app/index.tsx', 'tests/unit.test.mjs', '.github/dependabot.yml'], { map }).fullSuite, true);
});

test('serving maintenance remains a full-suite input even beside a narrow backend edit', () => {
  const maintenance='.github/scripts/maintain-serving-indexes.sql';
  assert.deepEqual(filterBackendChangedPaths([maintenance,'worker/draft-run-pool.mjs']),[maintenance,'worker/draft-run-pool.mjs']);
  assert.equal(classifyBackendChanges([maintenance,'worker/draft-run-pool.mjs'],{map}).fullSuite,true);
});

test('fail-closed full suites name every domain, as the backend gate verifier requires', async () => {
  const {verifyBackendExecution}=await import('../scripts/verify-backend-execution.mjs');
  const all=Object.keys(map.domains);
  for (const paths of [[], ['README.md', 'tests/unit.test.mjs'], ['.github/scripts/play-exact-internal-release.mjs']]) {
    const result = classifyBackendChanges(paths, { map });
    assert.equal(result.fullSuite, true, paths.join(', '));
    assert.deepEqual([...result.domains].sort(), [...all].sort(), paths.join(', '));
    const plan = backendExecutionPlan(result, map);
    assert.doesNotThrow(() => verifyBackendExecution({precheck:'success',postgres:'success',neon:'success',full:true,domains:result.domains,neonDomains:plan.neonDomains},map), paths.join(', '));
  }
});
