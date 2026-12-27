import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {youtubeReport,shortFormat,durationSeconds,youtubeReportConfigured,clearYoutubeReportCache} from '../worker/youtube-report.mjs';

const env={PACKONE_YOUTUBE_ANALYTICS_CLIENT_ID:'client',PACKONE_YOUTUBE_ANALYTICS_CLIENT_SECRET:'secret',
 PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN:'refresh'};
const now=new Date('2026-11-10T20:00:00Z');
const uploads=[
 {id:'debateAAAAA',title:'Which Would You Draft? A vs B vs C #Shorts',at:'2026-11-02T15:00:00Z'},
 {id:'genericBBBB',title:'Today\'s MTG Draft Pick | Pack One Nov 1, 2026 #Shorts',at:'2026-11-01T16:40:00Z'},
 {id:'legacyCCCCC',title:'3-Way MTG Draft Split: X vs Y vs Z | Pack One #Shorts',at:'2026-10-25T15:00:00Z'},
 {id:'ancientDDDD',title:'Which Would You Draft? Old #Shorts',at:'2026-08-01T15:00:00Z'},
];
function google({fullMetrics=true,durations=true,failToken=false,failStats=false,failAnalytics=false,retention='rows'}={}) {
 const calls=[];
 const fetcher=async(url,options={})=>{
  const u=new URL(url);calls.push(u.pathname+(u.searchParams.get('metrics')?'?'+u.searchParams.get('metrics'):''));
  const json=(body,status=200)=>({ok:status<300,status,json:async()=>body});
  if(u.href.startsWith('https://oauth2.googleapis.com/token')) {
   assert.equal(new URLSearchParams(options.body).get('refresh_token'),'refresh');
   return failToken?json({error:'invalid_grant',error_description:'secret detail'},400):json({access_token:'access-token'});
  }
  assert.equal(options.headers.authorization,'Bearer access-token');
  if(u.pathname==='/youtube/v3/channels')return json({items:[{contentDetails:{relatedPlaylists:{uploads:'UUpack'}}}]});
  if(u.pathname==='/youtube/v3/playlistItems')return json({items:uploads.map(v=>({snippet:{title:v.title,publishedAt:v.at},contentDetails:{videoId:v.id,videoPublishedAt:v.at}}))});
  if(u.pathname==='/youtube/v3/videos') {
   assert.equal(u.searchParams.get('part'),'statistics,contentDetails');
   const length=duration=>durations?{contentDetails:{duration}}:{};
   assert.equal(u.searchParams.get('id'),'debateAAAAA,genericBBBB,legacyCCCCC');
   if(failStats)return json({error:'private details'},503);
   return json({items:[
     {id:'debateAAAAA',statistics:{viewCount:'1052',likeCount:'42'},...length('PT20S')},
     {id:'genericBBBB',statistics:{viewCount:'0',likeCount:'0'},...length('PT10S')},
     {id:'legacyCCCCC',statistics:{viewCount:'2'}},
   ]});
  }
  if(u.pathname==='/v2/reports'&&u.searchParams.get('dimensions')==='day') {
   if(failAnalytics)return json({error:'private details'},503);
   return json({columnHeaders:[{name:'day'},{name:'views'}],rows:[['2026-11-08',23],['2026-11-07',9]]});
  }
  if(u.pathname==='/v2/reports'&&u.searchParams.get('dimensions')==='video') {
   if(failAnalytics)return json({error:'private details'},503);
   assert.equal(u.searchParams.get('ids'),'channel==MINE');
   assert.equal(u.searchParams.get('sort'),'-views');
   assert.ok(Number(u.searchParams.get('maxResults'))<=200);
   const metrics=u.searchParams.get('metrics').split(',');
   if(metrics.includes('engagedViews')&&!fullMetrics)return json({error:{message:'unsupported'}},400);
   const value={views:1000,engagedViews:620,averageViewDuration:13,averageViewPercentage:65,likes:40,shares:5,subscribersGained:3};
   return json({columnHeaders:[{name:'video'},...metrics.map(name=>({name}))],
    rows:[['debateAAAAA',...metrics.map(m=>value[m])],['genericBBBB',...metrics.map(m=>Math.round(value[m]/4))]]});
  }
  if(u.pathname==='/v2/reports'&&u.searchParams.get('dimensions')==='elapsedVideoTimeRatio') {
   assert.match(u.searchParams.get('filters'),/^video==(debateAAAAA|genericBBBB)$/,'retention is one video per request');
   if(typeof retention==='number')return json({error:'private details'},retention);
   if(retention==='empty')return json({columnHeaders:[]}); // YouTube leaves rows out when it has none.
   return json({rows:Array.from({length:100},(_,i)=>[(i+1)/100,1-(i+1)/200])});
  }
  throw Error('unexpected '+u.href);
 };
 return {fetcher,calls};
}

test('formats come from the titles each publisher generates',()=>{
 assert.equal(shortFormat('Which Would You Draft? Web Up vs Thor #Shorts'),'debate');
 assert.equal(shortFormat('3-Way MTG Draft Split: A vs B | Pack One #Shorts'),'featured_v1');
 assert.equal(shortFormat('Today\'s MTG Draft Pick | Pack One Oct 27, 2026 #Shorts'),'daily_generic');
 assert.equal(shortFormat('Reality Fracture · P1P7 | A close three-way pick #Shorts'),'motion');
 assert.equal(shortFormat('Reality Fracture · P1P7 | What would you pick? #Shorts'),'motion');
 assert.equal(shortFormat('72 of 97 missed this pick | Star Trek · P1P7 #Shorts'),'narrated');
 assert.equal(shortFormat('Would you pass the favorite? | Reality Fracture · P1P1 #Shorts'),'narrated');
 assert.equal(shortFormat('What Would You Take? Real Reality Fracture Trophy Draft | Pack One #Shorts'),'other');
});

test('reports recent Shorts by format with engaged views and retention for every video',async()=>{
 clearYoutubeReportCache();
 const {fetcher}=google();
 const report=await youtubeReport({env,fetcher,now,useCache:false});
 assert.equal(report.configured,true);
 assert.equal(report.engaged_views_available,true);
 assert.deepEqual(report.videos.map(v=>[v.id,v.format]),[['debateAAAAA','debate'],['genericBBBB','daily_generic'],['legacyCCCCC','featured_v1']],
  'uploads older than 60 days are left out');
 const debate=report.videos[0];
 assert.equal(debate.views,1000);assert.equal(debate.engaged_views,620);assert.equal(debate.average_view_pct,65);
 assert.deepEqual(debate.retention,{'3s':92.5,'9s':77.5,'15s':62.5,end:52.5});
 assert.deepEqual(report.videos[1].retention,{'3s':85,'9s':55,end:52.5},'checkpoints use real seconds and skip any past the end');
 assert.equal(report.videos[2].retention,null,'no analytics row means no retention request');
 assert.deepEqual(report.retention_points,['3s','9s','15s','end']);
 assert.equal(debate.lifetime_views,1052);
 assert.equal(debate.lifetime_likes,42);
 assert.equal(report.videos[1].lifetime_views,0,'provider-reported zero stays zero');
 assert.equal(report.videos[2].views,null,'no analytics row is unavailable, not zero');
 assert.equal(report.videos[2].likes,null);
 assert.equal(report.videos[2].lifetime_views,2,'a new upload can have current views before Analytics returns a row');
 assert.equal(report.videos[2].lifetime_likes,null,'omitted count is not zero');
 assert.deepEqual(report.latest_channel_day,{day:'2026-11-08',views:23});
 assert.equal(report.statistics_available,true);
 assert.equal(report.analytics_available,true);
});

test('every auto-generated Short gets retention, whatever its title',async()=>{
 const {liveShort}=await import('../scripts/shorts-v2/live.mjs');
 const {CASTER_VOICE,HOST_VOICE,NANO_VOICE}=await import('../scripts/shorts-v2/plan.mjs');
 const {examples}=JSON.parse(readFileSync('tests/fixtures/social-debate-seven-real.json','utf8'));
 for(const f of examples)for(const voice of [HOST_VOICE,CASTER_VOICE,NANO_VOICE]){
  const {title}=liveShort({...f,publication_day:'2026-12-24'},{},'2026-12-24',voice).youtube;
  assert.equal(shortFormat(title),'narrated',title);
 }
 const original=uploads[0].title;
 try{
  for(const title of ['72 of 97 missed this pick | Star Trek · P1P7 #Shorts','A format nobody has invented yet']){
   uploads[0].title=title;
   const report=await youtubeReport({env,fetcher:google().fetcher,now,useCache:false});
   assert.equal(report.videos[0].retention['3s'],92.5,title);
  }
 }finally{uploads[0].title=original;}
});

test('a failed retention request is never mistaken for a Short YouTube has no data on',async()=>{
 const load=async retention=>(await youtubeReport({env,fetcher:google({retention}).fetcher,now,useCache:false})).videos;
 const states=videos=>videos.map(v=>[v.retention_status,v.retention_http_status]);
 assert.deepEqual(states(await load('rows')),[['available',null],['available',null],[null,null]]);
 const empty=await load('empty'),failed=await load(403);
 assert.deepEqual(states(empty),[['not_reported',null],['not_reported',null],[null,null]]);
 assert.deepEqual(states(failed),[['failed',403],['failed',403],[null,null]]);
 for(const v of [...empty,...failed])assert.equal(v.retention,null);
 assert.equal(failed[0].views,1000,'other results stay available');
 assert.doesNotMatch(JSON.stringify(failed),/private details/);
});

test('a missing duration leaves timed checkpoints unavailable instead of guessing',async()=>{
 const report=await youtubeReport({env,fetcher:google({durations:false}).fetcher,now,useCache:false});
 assert.equal(report.videos[0].duration_seconds,null);
 assert.deepEqual(report.videos[0].retention,{'3s':null,'9s':null,'15s':null,end:52.5});
 assert.deepEqual(['PT30S','PT1M2S','PT1H','PT0S','P1D','',null].map(durationSeconds),[30,62,3600,null,null,null,null]);
});

test('falls back to basic metrics when YouTube rejects the fuller set',async()=>{
 const {fetcher,calls}=google({fullMetrics:false});
 const report=await youtubeReport({env,fetcher,now,useCache:false});
 assert.equal(report.engaged_views_available,false);
 assert.equal(report.videos[0].engaged_views,null);
 assert.equal(report.videos[0].views,1000);
 assert.equal(calls.filter(c=>c.startsWith('/v2/reports?')&&c.includes('averageViewDuration')).length,2,'one rejected full request, one basic retry');
});

test('partial provider failures preserve the other source without fabricating counts',async()=>{
 const data=await youtubeReport({env,fetcher:google({failStats:true}).fetcher,now,useCache:false});
 assert.equal(data.statistics_available,false);
 assert.equal(data.videos[0].lifetime_views,null);
 assert.equal(data.videos[0].views,1000);
 const stats=await youtubeReport({env,fetcher:google({failAnalytics:true}).fetcher,now,useCache:false});
 assert.equal(stats.analytics_available,false);
 assert.equal(stats.videos[0].views,null);
 assert.equal(stats.videos[0].lifetime_views,1052);
 assert.equal(stats.latest_channel_day,null);
 assert.doesNotMatch(JSON.stringify(stats),/private details/);
});

test('missing or failing credentials never leak provider details',async()=>{
 assert.equal(youtubeReportConfigured({}),false);
 assert.deepEqual(await youtubeReport({env:{},fetcher:()=>{throw Error('no network');}}),{configured:false});
 const {fetcher}=google({failToken:true});
 await assert.rejects(youtubeReport({env,fetcher,now,useCache:false}),error=>{
  assert.equal(error.message,'YouTube Analytics sign-in returned HTTP 400.');
  return true;
 });
});

test('results are cached for ten minutes per function instance',async()=>{
 clearYoutubeReportCache();
 const {fetcher,calls}=google();
 await youtubeReport({env,fetcher,now});
 const first=calls.length;
 await youtubeReport({env,fetcher,now:new Date(now.getTime()+5*60_000)});
 assert.equal(calls.length,first);
 await youtubeReport({env,fetcher,now:new Date(now.getTime()+11*60_000)});
 assert.ok(calls.length>first);
 clearYoutubeReportCache();
});

test('the admin route is read-only and the secrets reach only production draftrunapi',()=>{
 const admin=readFileSync('worker/measurement-admin.mjs','utf8');
 assert.match(admin,/url\.pathname==='\/v1\/admin\/youtube'\)\n\s+return youtubeReport\(\)\.catch/);
 assert.ok(admin.indexOf("'/v1/admin/youtube'")>admin.indexOf("if(request.method!=='GET')fail('Method not allowed.',405);"),
  'only GET reaches the report, after the administrator check');
 const deploy=readFileSync('.github/workflows/deploy-functions.yml','utf8');
 assert.match(deploy,/"\$slug" == draftrunapi && "\$RELEASE_TARGET" == production && "\$YOUTUBE_ANALYTICS_CONFIGURED" == true/);
 assert.doesNotMatch(deploy,/PACKONE_YOUTUBE_REFRESH_TOKEN/,'the upload credential never reaches the backend');
 const protectedRelease=readFileSync('.github/workflows/secure-auth-release.yml','utf8');
 assert.match(protectedRelease,/if \[\[ "\$slug" == draftrunapi && "\$YOUTUBE_ANALYTICS_CONFIGURED" == true \]\]; then/);
 assert.equal((protectedRelease.match(/--env "PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN=/g)||[]).length,1,'only production Draft Run receives the read-only refresh token');
 assert.doesNotMatch(protectedRelease,/PACKONE_YOUTUBE_REFRESH_TOKEN/);
 const ui=readFileSync('admin/growth.mjs','utf8');
 assert.match(ui,/request\('\/v1\/admin\/youtube'\)/);
});
