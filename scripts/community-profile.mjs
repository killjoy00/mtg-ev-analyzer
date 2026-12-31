import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {assertCurrentLivePublisher,blueskyLinkFacets} from './post-daily-social.mjs';
import {blueskySession,getPost,publishPost,uploadImage} from './bluesky-records.mjs';

const profileType='app.bsky.actor.profile';
const requireOk=value=>{if(!value)throw Error('Could not verify the community profile.');};
const cid=blob=>blob?.ref?.$link;

export async function updateCommunityProfile({fetcher=fetch,env,plan,banner}){
  // The request is reviewed together with the public text and artwork.
  // No credentials or network calls on PRs, stale revisions or re-runs.
  requireOk(env.GITHUB_EVENT_NAME==='push'&&env.GITHUB_JOB==='apply'&&
    env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_RUN_ATTEMPT==='1'&&env.APPROVED_PROFILE==='true');
  const verify=()=>assertCurrentLivePublisher({env:{...env,MANUAL_LIVE:'true'},fetchImpl:fetcher});
  const handle=env.PACKONE_BLUESKY_HANDLE?.trim().replace(/^@/,'').toLowerCase();
  const password=env.PACKONE_BLUESKY_APP_PASSWORD;
  requireOk(plan.mode==='banner'||plan.mode==='profile');
  requireOk(handle&&password&&typeof plan.bio==='string'&&plan.bio.trim()&&[...plan.bio].length<=256&&
    typeof plan.intro==='string'&&plan.intro.endsWith('PackOne.pro')&&[...plan.intro].length<=300&&
    /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(plan.key)&&
    Buffer.isBuffer(banner)&&banner.length<=1000000&&banner.subarray(1,4).toString()==='PNG'&&
    banner.readUInt32BE(16)===1500&&banner.readUInt32BE(20)===500);
  await verify();
  const session=await blueskySession(fetcher,{handle,password});
  const rpc=async(method,params=null,body=null)=>{
    const url=new URL('https://bsky.social/xrpc/'+method);
    if(params)url.search=new URLSearchParams(params);
    const res=await fetcher(url.toString(),{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{authorization:'Bearer '+session.jwt,...(body?{'content-type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{})});
    requireOk(res.ok);
    return res.json();
  };
  const account=await rpc('com.atproto.server.getSession');
  requireOk(account.did===session.did&&account.handle===handle&&account.active!==false);
  const target={repo:session.did,collection:profileType,rkey:'self'};
  const read=async()=>{
    const data=await rpc('com.atproto.repo.getRecord',target);
    requireOk(data.uri==='at://'+session.did+'/'+profileType+'/self'&&data.cid&&data.value?.$type===profileType);
    return data;
  };
  const before=await read();
  const image=await uploadImage(fetcher,session,{bytes:banner,type:'image/png'});
  requireOk(cid(image)&&image.mimeType==='image/png'&&image.size===banner.length);
  const profile={...before.value,banner:image};
  // A banner refresh must not create a post, restore a removed pin or reset a bio.
  if(plan.mode==='profile'){
    const site='https://packone.pro/?game=draft-run&daily=1&utm_source=bluesky&utm_medium=social&utm_campaign=profile';
    const record={text:plan.intro,facets:blueskyLinkFacets(plan.intro,site,'PackOne.pro')};
    await verify();
    const {uri,cid:postCid}=await publishPost(fetcher,session,{rkey:plan.key,record});
    const confirmed=await getPost(fetcher,session,plan.key);
    requireOk(uri==='at://'+session.did+'/app.bsky.feed.post/'+plan.key&&confirmed?.cid===postCid&&
      confirmed.uri===uri&&confirmed.value.text===record.text&&isDeepStrictEqual(confirmed.value.facets,record.facets));
    profile.description=plan.bio;
    profile.pinnedPost={uri,cid:postCid};
  }
  if(isDeepStrictEqual(before.value,profile))return;
  await verify();
  // Compare and swap. Never clobber a concurrent profile edit or replace the avatar.
  const saved=await rpc('com.atproto.repo.putRecord',null,{...target,record:profile,swapRecord:before.cid,validate:true});
  const after=await read();
  requireOk(after.cid===saved.cid&&isDeepStrictEqual(after.value,profile));
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{
    const plan=JSON.parse(await readFile(new URL('./community/profile.json',import.meta.url),'utf8'));
    const banner=await readFile(new URL('./community/banner.png',import.meta.url));
    await updateCommunityProfile({env:process.env,plan,banner});
  }catch{console.error('Community profile verification requires attention.');process.exitCode=1;}
}
