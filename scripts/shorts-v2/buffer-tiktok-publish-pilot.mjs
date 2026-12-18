import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { caption, pilotDigest } from './buffer-tiktok-pilot.mjs';

class SafeFailure extends Error {}
const check = (condition,message) => { if (!condition) throw new SafeFailure(message); };
const sha = value => createHash('sha256').update(value).digest('hex');
const targetHash = '148e5583e504085416084f57a4ead48ba6850c7acaef44b3ff33940d37ea1746';
const fields = 'id status text channelId externalLink schedulingType assets { id type source } metadata { __typename ... on TiktokPostMetadata { isAiGenerated isBrandOrganic isBrandedContent } }';
function verifiedLink(s) {
  if (typeof s !== 'string') return null;
  const u = new URL(s);
  const m = u.pathname.match(/^\/@([a-z0-9_.]+)\/video\/(\d+)\/?$/i);
  if (u.origin !== 'https://www.tiktok.com' || !m || sha(m[1].toLowerCase()) !== targetHash) return null;
  return u.origin + '/@' + m[1] + '/video/' + m[2];
}
function verifyPost(p, id) {
  check(p?.channelId===id && p.text===caption && p.schedulingType==='automatic', 'Unexpected post or publishing mode; stopped');
  check(p.assets?.length===1 && p.assets[0].type==='video' && p.assets[0].id, 'Draft video did not match; stopped');
  const d=p.metadata;
  check(d?.__typename==='TiktokPostMetadata' && d.isAiGenerated===true && d.isBrandOrganic===true && d.isBrandedContent===false, 'TikTok disclosure settings did not match; stopped');
}
export async function publishPilot(token, {network=fetch,delay=sleep,digest=pilotDigest,verifyOnly=false}={}) {
  let phase='account lookup';
  check(typeof token==='string' && token.trim(), 'BUFFER_API_KEY is not available');
  try {
    const graph=async(query,variables={})=>{
      const r=await network('https://api.buffer.com',{method:'POST',redirect:'error',signal:AbortSignal.timeout(25_000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({query,variables})});
      check(r.ok,'Buffer HTTP '+r.status);
      const b=await r.json();
      check(!b.errors?.length && b.data,'Buffer GraphQL request did not succeed');
      return b.data;
    };
    const {account}=await graph('query PilotAccount { account { organizations { id } } }');
    const matching=[];
    phase='connected channel verification';
    for(const {id:organizationId} of account.organizations){
      const {channels}=await graph('query PilotChannels($input: ChannelsInput!) { channels(input:$input) { id name service isDisconnected isLocked } }',{input:{organizationId}});
      for(const c of channels)if(c.service==='tiktok'&&sha(c.name.trim().toLowerCase().replace(/^@/,''))===targetHash)matching.push({...c,organizationId});
    }
    check(matching.length===1&&!matching[0].isDisconnected&&!matching[0].isLocked,'Expected one active Pack One TikTok channel');
    const {id,organizationId}=matching[0];
    async function locate(){
      const found=[];
      let after=null;
      for(let page=0;page<20;page++){
        const {posts}=await graph('query PilotPosts($input: PostsInput!, $after: String) { posts(input:$input,first:50,after:$after) { pageInfo { hasNextPage endCursor } edges { node { '+fields+' } } } }',{input:{organizationId,filter:{status:['draft','needs_approval','scheduled','sending','sent','error'],channelIds:[id]}},after});
        found.push(...posts.edges.map(e=>e.node).filter(p=>p.text===caption));
        if(!posts.pageInfo.hasNextPage){
          check(found.length===1,'Expected one matching existing pilot; no new post was created');
          return found[0];
        }
        check(posts.pageInfo.endCursor&&posts.pageInfo.endCursor!==after,'Incomplete pagination; stopped');
        after=posts.pageInfo.endCursor;
      }
      throw new SafeFailure('Incomplete duplicate scan; stopped');
    }
    phase='exact existing draft verification';
    const original=await locate();
    verifyPost(original,id);
    if(original.status==='sent'&&verifiedLink(original.externalLink))return verifiedLink(original.externalLink);
    if(original.status==='draft'&&verifyOnly)throw new SafeFailure('The video is still a draft; read-only check made no changes');
    if(original.status==='draft'){
      phase='exact YouTube MP4 comparison';
      const media=new URL(original.assets[0].source);
      check(media.protocol==='https:'&&!media.username&&!media.password&&
        /^(?:buffer-media-uploads\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com|[a-z0-9.-]+\.(?:buffer\.com|bufferapp\.com))$/i.test(media.hostname),
        'Buffer media host not verified; the draft was not published');
      const blob=await network(media.href,{redirect:'error',signal:AbortSignal.timeout(20_000)});
      check(blob.ok,'Buffer draft media could not be downloaded; the draft was not published');
      const bytes=Buffer.from(await blob.arrayBuffer());
      check(sha(bytes)===digest,'The draft does not match the exact YouTube MP4; it was not published');
      phase='publish this existing draft once';
      const {editPost}=await graph('mutation PilotPublish($input: EditPostInput!) { editPost(input:$input) { __typename ... on PostActionSuccess { post { '+fields+' } } } }',
        {input:{id:original.id,mode:'shareNow',saveToDraft:false,schedulingType:'automatic'}});
      check(editPost?.__typename==='PostActionSuccess'&&editPost.post.id===original.id,'Buffer did not confirm the draft publish request');
    } else {
      check(['scheduled','sending','sent'].includes(original.status),'Pilot is not an unscheduled draft or already processing; no publish was attempted');
    }
    phase='verify published link without retrying the post';
    let lastStatus='unknown';
    for(let attempt=0;attempt<8;attempt++){
      if(attempt)await delay(7000);
      const p=await locate();
      check(p.id===original.id,'Post identity changed; do not retry');
      verifyPost(p,id);
      lastStatus=['draft','needs_approval','scheduled','sending','sent','error'].includes(p.status)?p.status:'unknown';
      check(p.status!=='error','Buffer marked the post failed; no retry submitted');
      if(p.status==='sent'&&verifiedLink(p.externalLink))return verifiedLink(p.externalLink);
    }
    throw new SafeFailure('Buffer has not returned a verified public link yet; last status: '+lastStatus);
  } catch(error){
    throw new Error(phase+': '+(error instanceof SafeFailure?error.message:'Provider operation failed; verify existing state before any retry'));
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try { console.log('Verified TikTok sent link: '+await publishPilot(process.env.BUFFER_API_KEY,{verifyOnly:process.argv[2]==='verify-only'})); }
  catch(error){ console.error(error.message); process.exitCode=1; }
}
