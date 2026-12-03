import {createPublicKey,verify} from 'node:crypto';

const ISSUER='https://token.actions.githubusercontent.com';
export const IMPORT_AUDIENCE='pack-one-trophy-import';
const REPO='killjoy00/mtg-ev-analyzer';
export const IMPORT_WORKFLOW=`${REPO}/.github/workflows/import-all-trophies.yml@refs/heads/main`;
export const IMAGE_REFRESH_WORKFLOW=`${REPO}/.github/workflows/refresh-powered-cube-images.yml@refs/heads/main`;
const WORKFLOWS=new Set([IMPORT_WORKFLOW,IMAGE_REFRESH_WORKFLOW]);
const SUBJECTS=new Set([
  `repo:${REPO}:ref:refs/heads/main`,
  'repo:killjoy00@211694413/mtg-ev-analyzer@1201587098:ref:refs/heads/main',
]);
let cache=null;

async function keys() {
  if(cache&&Date.now()-cache.at<300000)return cache.keys;
  const r=await fetch(`${ISSUER}/.well-known/jwks`,{signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error('OIDC keys unavailable');
  const data=await r.json();
  cache={at:Date.now(),keys:data.keys};
  return data.keys;
}

async function verifySignedWorkflow(token,getKeys,now,audience,workflows) {
  const denied=()=>{throw Object.assign(Error('Import identity denied'),{status:403});};
  if(typeof token!=='string'||token.length>16000)denied();
  const parts=token.split('.');
  if(parts.length!==3)denied();
  let h,c;
  try{
    h=JSON.parse(Buffer.from(parts[0],'base64url'));
    c=JSON.parse(Buffer.from(parts[1],'base64url'));
  }catch{denied();}
  if(h.alg!=='RS256'||h.typ!=='JWT'||typeof h.kid!=='string')denied();
  const key=(await getKeys()).find(k=>k.kid===h.kid&&k.kty==='RSA'&&(!k.use||k.use==='sig'));
  if(!key||!verify('RSA-SHA256',Buffer.from(parts.slice(0,2).join('.')),createPublicKey({key,format:'jwk'}),Buffer.from(parts[2],'base64url')))denied();
  const workflow=c.workflow_ref;
  const checks={
    issuer:c.iss===ISSUER,
    audience:c.aud===audience,
    subject:SUBJECTS.has(c.sub),
    repository:c.repository===REPO,
    repositoryId:c.repository_id==='1201587098',
    ownerId:c.repository_owner_id==='211694413',
    branch:c.ref==='refs/heads/main',
    workflow:workflows.has(workflow),
    reusableWorkflow:!c.job_workflow_ref||c.job_workflow_ref===workflow,
    event:['push','workflow_dispatch','workflow_run'].includes(c.event_name),
    time:Number.isFinite(c.exp)&&Number.isFinite(c.nbf)&&Number.isFinite(c.iat)&&c.exp>now&&c.nbf<=now+30&&c.iat<=now+30&&c.exp-c.iat<=900,
  };
  const rejected=Object.keys(checks).filter(k=>!checks[k]);
  if(rejected.length){
    console.warn('Trophy import identity rejected',rejected.join(','));
    denied();
  }
  return {run_id:c.run_id,sha:c.sha,workflow_ref:workflow};
}

export function verifyImportToken(token,getKeys=keys,now=Math.floor(Date.now()/1000)) {
 return verifySignedWorkflow(token,getKeys,now,IMPORT_AUDIENCE,WORKFLOWS);
}
export const CORPUS_PUBLICATION_AUDIENCE='pack-one-corpus-publication';
export const CORPUS_PUBLICATION_WORKFLOW=`${REPO}/.github/workflows/publish-puzzle-components.yml@refs/heads/main`;
export const V5_CORPUS_RELEASE_WORKFLOW=`${REPO}/.github/workflows/release-v5-corpus.yml@refs/heads/main`;
export const V6_CORPUS_RELEASE_WORKFLOW=`${REPO}/.github/workflows/release-v6-corpus.yml@refs/heads/main`;
// v7 activation, component publication and rollback (scripts/v7-corpus-release.mjs).
export const V7_CORPUS_RELEASE_WORKFLOW=`${REPO}/.github/workflows/release-v7-corpus.yml@refs/heads/main`;
export async function verifyCorpusPublicationToken(token,getKeys=keys,now=Math.floor(Date.now()/1000)) {
 const verified=await verifySignedWorkflow(token,getKeys,now,CORPUS_PUBLICATION_AUDIENCE,new Set([CORPUS_PUBLICATION_WORKFLOW,V5_CORPUS_RELEASE_WORKFLOW,V6_CORPUS_RELEASE_WORKFLOW,V7_CORPUS_RELEASE_WORKFLOW]));
 const claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
 return {...verified,provider:'github_actions',subject:claims.sub,actor:claims.actor};
}
