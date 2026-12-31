import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {updateCommunityProfile} from '../scripts/community-profile.mjs';

const banner=readFileSync('scripts/community/banner.png');
const plan=JSON.parse(readFileSync('scripts/community/profile.json','utf8'));
const env={GITHUB_EVENT_NAME:'push',GITHUB_JOB:'apply',APPROVED_PROFILE:'true',GITHUB_REF:'refs/heads/main',
  GITHUB_RUN_ATTEMPT:'1',GITHUB_TOKEN:'stub',GITHUB_REPOSITORY:'killjoy00/mtg-ev-analyzer',
  GITHUB_SHA:'b'.repeat(40),PACKONE_BLUESKY_HANDLE:'example.test',PACKONE_BLUESKY_APP_PASSWORD:'stub'};
function mock({mode=plan.mode,race=false,handle='example.test'}={}){
  const did='did:plc:fixture';
  const profile={cid:'first',uri:'at://'+did+'/app.bsky.actor.profile/self',
    value:{$type:'app.bsky.actor.profile',displayName:'Example',avatar:{ref:{$link:'avatar'}},labels:{values:[]}}};
  const tally={posts:0,updates:0};let post;
  const fetcher=async (url,options)=>{
    const u=new URL(url);
    if(u.hostname==='api.github.com')return Response.json({object:{sha:env.GITHUB_SHA}});
    assert.equal(u.hostname,'bsky.social');
    switch(u.pathname.split('/').at(-1)){
      case 'com.atproto.server.createSession':return Response.json({did,accessJwt:'stub'});
      case 'com.atproto.server.getSession':return Response.json({did,handle});
      case 'com.atproto.repo.getRecord':
        if(u.searchParams.get('collection')==='app.bsky.actor.profile')return Response.json(profile);
        return post?Response.json(post):Response.json({error:'RecordNotFound'},{status:400});
      case 'com.atproto.repo.uploadBlob':
        return Response.json({blob:{ref:{$link:'new-banner'},size:banner.length,mimeType:'image/png'}});
      case 'com.atproto.repo.createRecord':{
        const body=JSON.parse(options.body);tally.posts++;
        post={uri:'at://'+did+'/app.bsky.feed.post/'+body.rkey,cid:'posted',value:body.record};
        const {byteStart,byteEnd}=body.record.facets[0].index;
        assert.equal(Buffer.from(body.record.text).subarray(byteStart,byteEnd).toString(),'PackOne.pro');
        return Response.json(post);
      }
      case 'com.atproto.repo.putRecord':{
        const body=JSON.parse(options.body);
        assert.equal(body.swapRecord,profile.cid);
        if(race)return Response.json({error:'InvalidSwap'},{status:400});
        profile.value=body.record;profile.cid='second';tally.updates++;
        return Response.json({cid:profile.cid});
      }
      default:assert.fail('unexpected request');
    }
  };
  return {run:()=>updateCommunityProfile({fetcher,env,plan:{...plan,mode},banner}),tally,profile};
}
test('keeps existing fields and pins one linked introduction, even on a repeated edit',async()=>{
 const f=mock({mode:'profile'});await f.run();await f.run();
 assert.deepEqual(f.tally,{posts:1,updates:1});
 assert.deepEqual(f.profile.value.labels,{values:[]});
 assert.equal(f.profile.value.avatar.ref.$link,'avatar');
 assert.equal(f.profile.value.banner.ref.$link,'new-banner');
 assert.equal(f.profile.value.pinnedPost.cid,'posted');
 assert.equal(f.profile.value.description,plan.bio);
});
test('banner edits preserve all other fields with or without a pin, even on a repeat',async()=>{
 for(const pin of [undefined,{uri:'at://did:plc:fixture/app.bsky.feed.post/custom',cid:'existing'}]){
  const f=mock({mode:'banner'});
  f.profile.value.description='Custom bio';
  if(pin)f.profile.value.pinnedPost=pin;
  const before=structuredClone(f.profile.value);
  await f.run();await f.run();
  assert.deepEqual(f.tally,{posts:0,updates:1});
  const {banner:image,...rest}=f.profile.value;
  assert.equal(image.ref.$link,'new-banner');
  assert.deepEqual(rest,before);
 }
});
test('wrong account or changed profile cannot be overwritten',async()=>{
 const wrong=mock({handle:'other.test'});await assert.rejects(wrong.run());
 assert.deepEqual(wrong.tally,{posts:0,updates:0});
 const race=mock({race:true});await assert.rejects(race.run());assert.equal(race.tally.updates,0);
});
test('no network from PRs, ordinary pushes, reruns or malformed releases',async()=>{
 for(const diff of [{env:{...env,GITHUB_EVENT_NAME:'pull_request'}},{env:{...env,APPROVED_PROFILE:'false'}},
    {env:{...env,GITHUB_RUN_ATTEMPT:'2'}},{plan:{...plan,mode:'unexpected'}},{plan:{...plan,key:'bad'}},{banner:Buffer.alloc(1)}]){
   let called=false;
   await assert.rejects(updateCommunityProfile({env,plan,banner,fetcher:()=>{called=true;},...diff}));
   assert.equal(called,false);
 }
});
