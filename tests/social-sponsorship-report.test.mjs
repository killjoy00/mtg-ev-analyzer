import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {socialInventoryReport,campaignSocialReport,summarizeSocialSource,blueskyPublicActivity} from '../worker/social-sponsorship-report.mjs';
import {youtubePublicActivity} from '../worker/youtube-report.mjs';
import {socialInventoryMarkup} from '../admin/overview.mjs';
const now=new Date('2026-12-11T20:00:00Z');
const env={PACKONE_BLUESKY_REPORT_HANDLE:'fixture.bsky.social',PACKONE_YOUTUBE_ANALYTICS_CLIENT_ID:'read-id',PACKONE_YOUTUBE_ANALYTICS_CLIENT_SECRET:'read-secret',PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN:'read-refresh'};
const did='did:plc:fixtureactor',channel='UC'+'a'.repeat(22),at='2026-12-10T18:00:00Z',before='2026-12-10T07:59:00Z';
const video=(id,description,date=at,privacyStatus='public',channelId=channel)=>({id,snippet:{title:'Fixture #Shorts',description,channelId,publishedAt:date},status:{privacyStatus},statistics:{viewCount:'2',likeCount:'0'}});
const post=(id,text,date=at,patch={})=>({post:{uri:'at://'+did+'/app.bsky.feed.post/'+id,author:{did},record:{text,createdAt:date},likeCount:3,repostCount:1,replyCount:0,quoteCount:0,...patch}});
const ids=['vidAAAAAAAA','vidBBBBBBBB','vidCCCCCCCC','vidDDDDDDDD','vidEEEEEEEE'];
function provider({capped=false,failYoutube=false}={}){
 const calls=[];
 const response=(data,status=200)=>({ok:status<300,status,json:async()=>data});
 const fetcher=async(url,init={})=>{
  const u=new URL(url);calls.push({host:u.hostname,path:u.pathname,params:u.searchParams});
  if(u.hostname==='oauth2.googleapis.com')return response({access_token:'read-token'});
  if(u.hostname==='www.googleapis.com'){
   assert.equal(init.headers.authorization,'Bearer read-token');
   if(failYoutube)return response({error:'private provider diagnostic'},503);
   if(u.pathname.endsWith('/channels'))return response({items:[{id:channel,contentDetails:{relatedPlaylists:{uploads:'fixture-upload-list'}}}]});
   if(u.pathname.endsWith('/playlistItems'))return response({items:ids.map(videoId=>({contentDetails:{videoId}})),...(capped?{nextPageToken:'more'}:{})});
   if(u.pathname.endsWith('/videos'))return response({items:[
    video(ids[0],'Question\nSponsored by Fixture Cards'),
    video(ids[1],'Ordinary unsponsored post about Fixture Cards'),
    video(ids[2],'Sponsored by Fixture Cards',at,'private'),
    video(ids[3],'Sponsored by Fixture Cards',at,'public','UC'+'b'.repeat(22)),
    video(ids[4],'Sponsored by Fixture Cards',before)
   ]});
  }
  if(u.hostname==='public.api.bsky.app'){
   assert.equal(init.headers?.authorization,undefined,'no Bluesky posting credential');
   if(u.pathname.endsWith('getProfile'))return response({did,handle:'fixture.bsky.social'});
   if(u.pathname.endsWith('getAuthorFeed'))return response({feed:[
    post('q1','Pick one\nSponsored by Fixture Cards'),
    post('q1','Pick one\nSponsored by Fixture Cards'),
    post('q2','Mention of Fixture Cards'),
    post('q3','Sponsored by Fixture Cards',before),
    {...post('q4','Sponsored by Fixture Cards'),reason:{$type:'app.bsky.feed.defs#reasonRepost'}},
    post('q5','Sponsored by Fixture Cards',at,{author:{did:'did:plc:other'}}),
    post('q6','Sponsored by Fixture Cards',at,{record:{text:'Sponsored by Fixture Cards',createdAt:at,reply:{root:{}}}})
   ],...(capped?{cursor:'more'}:{})});
  }
  throw Error('unexpected provider endpoint');
 };
 return {fetcher,calls};
}
const campaign={state:'scheduled',sponsor:'Fixture Cards',starts_at:'2026-12-10T08:00:00Z',ends_at:'2026-12-11T08:00:00Z',presentation:{social_channels:['bluesky','youtube']}};
test('public provider activity uses the Pacific window, deduplicates posts and excludes private, foreign and reply/repost records',async()=>{
 const {fetcher,calls}=provider();
 const rows=await socialInventoryReport({from:'2026-12-10',to:'2026-12-10',env,fetcher,now,useCache:false});
 const b=rows.find(r=>r.channel==='bluesky'),y=rows.find(r=>r.channel==='youtube');
 assert.equal(b.publications,2);assert.equal(b.metrics.likes,6);
 assert.equal(y.publications,2);assert.equal(y.metrics.views,4);assert.equal(y.metrics.likes,0);assert.equal(y.metrics.comments,null);
 assert.ok(!('posts' in b)&&!('posts' in y));
 assert.doesNotMatch(JSON.stringify(rows),/Fixture Cards|fixtureactor|vidAAAAAAAA|private provider diagnostic/);
 assert.ok(calls.some(c=>c.path.endsWith('/videos')&&c.params.get('part')==='snippet,status,statistics'));
});
test('a campaign matches exact credit, reserved channel, public provider identity and publication time',async()=>{
 const {fetcher}=provider();
 const result=await campaignSocialReport(campaign,{env,fetcher,now,useCache:false});
 assert.deepEqual(result.channels.map(r=>[r.channel,r.publications]),[['bluesky',1],['youtube',1]]);
 assert.equal(result.channels[1].metrics.views,2);
 assert.equal(result.channels[0].metrics.likes,3);
 assert.ok(result.channels.every(r=>r.posts.length===1));
 assert.equal(result.shareable.length,2);
 assert.doesNotMatch(JSON.stringify(result.shareable),/caption|fixtureactor|vidAAAAAAAA|"posts":/);
 const only=await campaignSocialReport({...campaign,presentation:{social_channels:['bluesky']}},{env,fetcher,now,useCache:false});
 assert.deepEqual(only.channels.map(r=>r.channel),['bluesky']);
 const draft=await campaignSocialReport({...campaign,state:'draft'},{env,fetcher:()=>{throw Error('must not call provider')},now,useCache:false});
 assert.equal(draft.channels[0].status,'draft');assert.equal(draft.shareable.length,0);
});
test('incomplete, unavailable or disconnected provider sources do not become total zero or external delivery evidence',async()=>{
 const a=await campaignSocialReport(campaign,{env,fetcher:provider({capped:true}).fetcher,now,useCache:false});
 assert.equal(a.channels[0].publications,null);assert.equal(a.channels[0].observed_publications,1);
 assert.equal(a.channels[1].publications,null);assert.equal(a.channels[1].observed_publications,1);
 assert.deepEqual(a.shareable,[]);
 const b=await campaignSocialReport(campaign,{env,fetcher:provider({failYoutube:true}).fetcher,now,useCache:false});
 assert.equal(b.channels[0].publications,1);assert.equal(b.channels[1].status,'unavailable');assert.equal(b.channels[1].metrics.views,null);
 const c=await campaignSocialReport(campaign,{env:{},fetcher:()=>{throw Error('no network')},now,useCache:false});
 assert.equal(c.channels[0].status,'not_configured');assert.equal(c.channels[1].publications,null);
 assert.match(socialInventoryMarkup(c.channels),/Not connected/);
 assert.match(socialInventoryMarkup(a.channels),/At least 1 observed/);
});
test('exact caption credit does not imply image exposure or player reach',()=>{
 const result=summarizeSocialSource('youtube',{status:'available',complete:true,posts:[
  {id:'fake',url:'https://youtu.be/vidAAAAAAAA',at,caption:'Thanks, Fixture Cards',views:50,likes:5},
  {id:'exact',url:'https://youtu.be/vidBBBBBBBB',at,caption:'Question\nSponsored by Fixture Cards',views:0,likes:0,comments:null}
 ]},{campaign});
 assert.equal(result.publications,1);assert.equal(result.metrics.views,0);assert.equal(result.metrics.comments,null);
 assert.ok(!Object.hasOwn(result.metrics,'reached'));
});
test('social reporting reads only public channel identity and existing read-only YouTube credentials',()=>{
 for(const name of ['secure-auth-release','deploy-functions']){
  const workflow=readFileSync('.github/workflows/'+name+'.yml','utf8');
  assert.match(workflow,/PACKONE_BLUESKY_REPORT_HANDLE: \$\{\{ secrets\.PACKONE_BLUESKY_HANDLE \}\}/);
  assert.equal((workflow.match(/--env "PACKONE_BLUESKY_REPORT_HANDLE=/g)||[]).length,1);
  assert.doesNotMatch(workflow,/PACKONE_BLUESKY_APP_PASSWORD|PACKONE_YOUTUBE_REFRESH_TOKEN/);
 }
});
