import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';

const workflows='.github/workflows/';
const read=name=>readFileSync(workflows+name+'.yml','utf8');
const steps=name=>read(name).split(/^      - /m).slice(1);
function matching(name,pattern){
  const matches=steps(name).filter(s=>pattern.test(s));
  assert.ok(matches.length,name+' should still have consumers of '+pattern);
  return matches;
}

test('repository credentials are not exported through workflow or job environments',()=>{
  for(const file of readdirSync(workflows).filter(name=>/\.ya?ml$/.test(name))){
    const text=readFileSync(workflows+file,'utf8');
    let envIndent=null;
    for(const line of text.split('\n')){
      if(/^\s*(#|$)/.test(line))continue;
      const indent=line.length-line.trimStart().length;
      if(envIndent!==null&&indent<=envIndent)envIndent=null;
      if(indent<=4&&/^\s*env\s*:/.test(line))envIndent=indent;
      if(envIndent!==null)assert.doesNotMatch(line,/(?:\bsecrets\s*[.\[]|github\.token)/,file);
    }
  }
});

test('isolated release and rollback steps keep their scoped inputs',()=>{
  for(const version of [5,6]){
    const name='rebuild-v'+version+'-draft-run-corpus';
    for(const step of matching(name,/v[56]_rebuild\.py environment|r2_replay_shards\.sh/)){
      for(const key of ['AWS_ACCESS_KEY_ID','AWS_SECRET_ACCESS_KEY','R2_ENDPOINT','R2_BUCKET'])
        assert.ok(step.includes(key+': '),name+' '+key);
    }
  }
  for(const version of [6,7]){
    for(const step of matching('release-v'+version+'-corpus',/(v6-release-evidence|v7-corpus-scores-seal)\.mjs (open|seal) /))
      assert.match(step,/NEON_API_KEY: \$\{\{ secrets\.NEON_API_KEY \}\}/);
  }
  for(const name of ['ios-testflight','secure-auth-release','deploy-functions','apple-subscription-reconcile','patreon-reconcile','auth-localhost-hardening','daily-social-post']){
    for(const step of matching(name,/uses: actions\/(?:checkout|setup-node)|npm (?:ci|install)/))
      assert.doesNotMatch(step,/secrets\./,name);
  }
  for(const step of matching('ios-testflight',/runner-certificates\.mjs (snapshot|revoke)/))
    assert.match(step,/ASC_PRIVATE_KEY: \$\{\{ secrets\.ASC_KEY_P8 \}\}/);
});

test('private sender settings and the derived attribution key are consumed by the intended release steps',()=>{
  const name='secure-auth-release';
  assert.match(read(name),/process\.env\.GITHUB_OUTPUT,'PACK1_ATTRIBUTION_SECRET=/);
  assert.match(readFileSync('scripts/configure-results-email-release.mjs','utf8'),/process\.env\.GITHUB_OUTPUT/);
  assert.equal(matching(name,/steps\.attribution\.outputs\.PACK1_ATTRIBUTION_SECRET/).length,3);
  const [dev]=matching(name,/Deploy exact revision to development/);
  assert.doesNotMatch(dev,/steps\.sender\.outputs|secrets\.PATREON_CREATOR_ACCESS_TOKEN/);
  const [prod]=matching(name,/Deploy the development-tested revision/);
  for(const key of ['POSTAL_ADDRESS','RESEND_API_KEY','RESEND_WEBHOOK_SECRET','EMAIL_ENABLED'])
    assert.ok(prod.includes('steps.sender.outputs.PACK1_RESULTS_'+key));
  assert.equal(matching(name,/secrets\.PACK1_RESULTS_RESEND_ADMIN_KEY/).length,1);
  assert.equal(matching(name,/steps\.sender\.outputs\.PACK1_RESULTS_EMAIL_ENABLED/).length,3);
});
