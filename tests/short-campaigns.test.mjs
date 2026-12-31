import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepare,digest,stage} from '../scripts/short-campaign/plan.mjs';
import {deliver,settle,snapshot,counts} from '../scripts/short-campaign/queue.mjs';
import {discord,meta,youtube,tiktok} from '../scripts/short-campaign/providers.mjs';
import {runQueue,verifyDaily} from '../scripts/short-campaign/run.mjs';
import {shortCampaignRoute,changeShorts} from '../worker/short-campaigns.mjs';
import {grouped} from '../admin/short-campaigns.mjs';

const bytes=Buffer.from('mock video');
const asset={sha256:digest(bytes),bytes:bytes.length};
const demo=()=>({campaign:'demo',enabled:false,timezone:'America/Chicago',video_count:1,buckets:{2:'Example'},channel_counts:{youtube:1},
  videos:[{name:'Test clip',id:'a',bucket:2,master:asset}],
  deliveries:[{key:'demo-a-youtube',video_id:'a',bucket:2,status:'planned',media:'master',channel:'youtube',title:'Test clip',description:'Test description',
    proposed_local:'2027-03-15T18:00:00-05:00',proposed_utc:'2027-03-15T23:00:00Z'}]});
const sample={...prepare(demo()).rows[0],state:'planned',approved:true,ai:true};
const json=value=>new Response(JSON.stringify(value));

test('import defaults to disabled and checks the Central clock including DST',async()=>{
  assert.equal(prepare(demo()).rows[0].ai,null);
  const a=demo();a.enabled=true;assert.throws(()=>prepare(a));
  const b=demo();b.deliveries[0].proposed_local='2027-03-15T17:00:00-06:00';assert.throws(()=>prepare(b));
  const c=demo();c.deliveries.push(c.deliveries[0]);assert.throws(()=>prepare(c));
  const d=demo();d.deliveries[0].bucket=3;assert.throws(()=>prepare(d));
  assert.equal(await stage(async()=>({rows:[{added:0,manifest_hash:prepare(demo()).hash}]}),demo()),'unchanged');
});
test('private channel checks cannot dispatch a post',async()=>{
  let n=0;
  await runQueue({live:false,query:async()=>({rows:[{}]}),providers:{discord:{check:async()=>{n++;},send:assert.fail}}});
  assert.equal(n,1);
  assert.equal(await deliver(sample,{query:assert.fail}),'preview');
  for(const p of [{approved:false},{held:true},{state:'sending'},{ai:null}])assert.equal(await deliver({...sample,...p},{live:true,provider:{},media:assert.fail}),'blocked');
});
test('one claim, one send, uncertain outcomes stop without retry',async()=>{
  let claimed=false,calls=0,result;
  const query=async(sql,params)=>{
    if(sql.includes("SET state='sending'")){if(claimed)return {rows:[]};claimed=true;}
    else result=params[2];
    return {rows:[{}]};
  };
  const task={query,live:true,provider:{check:async()=>{},send:async()=>{calls++;throw Error('timeout');}},media:async()=>bytes,verifyRevision:async()=>{}};
  await assert.rejects(deliver(sample,{...task,media:async()=>Buffer.from('substitution')}));
  await assert.rejects(deliver(sample,{...task,verifyRevision:async()=>{throw Error('stale');}}));
  await Promise.all([deliver(sample,task),deliver(sample,task)]);
  assert.equal(calls,1);assert.equal(result,'review');
  assert.equal(await settle(query,'test','attempt',{state:'published',id:'123'}),'review');
  assert.equal(await settle(query,'test','attempt',{state:'pending',id:'123'}),'pending');
});
test('Discord refuses the partner list, verifies the private destination and suppresses mentions',async()=>{
  const hook='https://discord.com/api/webhooks/1/example';
  const network=async(url,init)=>{
    if(!init.method)return json({id:'1',type:1,channel_id:'2',guild_id:'3'});
    assert.equal(url,hook+'?wait=true');
    assert.deepEqual(JSON.parse(init.body.get('payload_json')).allowed_mentions,{parse:[]});
    return json({id:'4',webhook_id:'1',channel_id:'2',timestamp:new Date().toISOString(),attachments:[{size:bytes.length}]});
  };
  await assert.rejects(discord({PACKONE_DISCORD_WEBHOOK_URLS:hook},assert.fail).check());
  await assert.rejects(discord({PACKONE_SHORTS_DISCORD_WEBHOOK_URL:hook,SHORTS_DISCORD_CHANNEL_ID:'5'},network).check());
  const d=discord({PACKONE_SHORTS_DISCORD_WEBHOOK_URL:hook},network);
  await d.check();assert.equal((await d.send(sample,bytes)).id,'4');
});
test('Meta verifies the linked Page and discloses AI on both reel formats',async()=>{
  const env={SHORTS_FACEBOOK_PAGE_ID:'7',SHORTS_INSTAGRAM_ID:'8',SHORTS_PAGE_ACCESS_TOKEN:'test'};
  for(const ch of ['instagram','facebook']){
    let flagged=false;
    const provider=meta(ch,env,async(url,init)=>{
      if(url.includes('/me?'))return json({id:'7',instagram_business_account:{id:'8'}});
      if(url.includes('rupload.facebook.com'))return json({success:true});
      if(init.body?.get('is_ai_generated')==='true')flagged=true;
      if(url.endsWith('/media'))return json({id:'9'});
      if(url.includes('status_code'))return json({status_code:'FINISHED'});
      if(url.endsWith('media_publish'))return json({id:'10'});
      if(init.body.get('upload_phase')==='start')return json({video_id:'10',upload_url:'https://rupload.facebook.com/video-upload/10'});
      return json({success:true});
    },async()=>{});
    await provider.check();assert.deepEqual(await provider.send(sample,bytes),{state:'pending',id:'10'});assert.ok(flagged);
  }
  await assert.rejects(meta('instagram',env,async()=>json({id:'7',instagram_business_account:{id:'9'}})).check());
  await assert.rejects(youtube({},assert.fail).check());
});
test('views of zero, unavailable and late values stay distinct across channel, age and bucket',async()=>{
  const posts=[0,4,8,null].map(views=>({bucket:2,state:'published',channel:'youtube',samples:[{age:24,views}]}));
  posts.push({...posts[0],samples:[{age:24,views:999,reason:'late'},{age:168,views:333}]},{...posts[1],channel:'facebook'});
  const [a,b]=grouped({buckets:{2:'A',3:'B'},posts},'youtube',24);
  assert.deepEqual(a.metrics[0],{n:3,value:4});assert.equal(b.published,0);assert.equal(b.metrics[0],null);
  assert.deepEqual(counts({views:'0',likes:null,comments:-1,shares:''}),[0,null,null,null]);
  let rec;
  await snapshot(async(q,p)=>{rec=p;return {rowCount:1};},{age:24,actual:'2027-03-13T18:00:00Z'},{views:0},'youtube',new Date('2027-03-14T21:00:00Z'));
  assert.equal(rec[8],'late');
});
test('attribution only follows published tagged links, with a separate reply receipt',()=>{
  const p={bucket:2,state:'published',channel:'bluesky',samples:[],source:'https://packone.pro/?utm_campaign=example'};
  const data={buckets:{2:'Group'},posts:[p]};
  const cohorts=[{source:'bluesky',campaign:'example',cohort_people:5},{source:'instagram',campaign:'example',cohort_people:50}];
  assert.equal(grouped(data,'bluesky',24,cohorts)[0].players,null);
  data.posts.push({...p,channel:'reply'});
  assert.equal(grouped(data,'bluesky',24,cohorts)[0].players,5);
});
test('owner checks run before reading private content and the UI cannot enable a release',async()=>{
  const res=await shortCampaignRoute({method:'POST'},{json:(body,status)=>({body,status}),readJson:assert.fail,authAdmin:async(r,o)=>{assert.ok(o.mutation);return {user_id:'demo'};},query:async()=>({rows:[]})});
  assert.equal(res.status,403);
  await assert.rejects(changeShorts(assert.fail,{name:'demo',action:'enable'}));
  await assert.rejects(changeShorts(assert.fail,{name:'demo',id:'demo-a-youtube',action:'approve',ai:true}));
  const workflow=readFileSync('.github/workflows/short-campaigns.yml','utf8');
  assert.doesNotMatch(workflow,/PACKONE_DISCORD_WEBHOOK_URLS|upload-artifact|pull_request_target/);
  assert.match(workflow,/github.run_attempt == 1/);
});

test('withdrawn reviews and incomplete dates cannot authorize a post',async()=>{
  const review={action:'approve',name:'demo',id:'demo-a-youtube',confirmed:true,ai:false};
  await assert.rejects(changeShorts(assert.fail,review),{status:409});
  let checked=false;
  const query=async(sql,params)=>{
    assert.match(sql,/state='planned' AND NOT held AND due>now\(\) AND due=\$4/);
    assert.equal(params[2],false);
    checked=true;
    return {rowCount:0};
  };
  await assert.rejects(changeShorts(query,{...review,due:sample.due}),{status:409});
  assert.ok(checked);
});

test('a visible delivery needs matching media, identity and a reviewed destination',()=>{
  const bad=demo();
  bad.campaign=undefined;
  bad.deliveries[0].key='undefined-a-youtube';
  assert.throws(()=>prepare(bad));
  const pair=demo();
  pair.videos.push({...pair.videos[0],id:'b',master:{...asset,bytes:asset.bytes+1}});
  pair.deliveries.push({...pair.deliveries[0],video_id:'b',key:'demo-b-youtube'});
  pair.channel_counts.youtube=pair.video_count=2;
  assert.throws(()=>prepare(pair));
  pair.videos[1].master=asset;
  assert.equal(prepare(pair).rows.length,2);
});

test('absent cohort fields never count as zero returning players',()=>{
  const p={bucket:2,state:'published',channel:'discord',samples:[],source:'https://packone.pro/?utm_campaign=test'};
  const data={buckets:{2:'Group'},posts:[p]};
  const [g]=grouped(data,'discord',24,[{source:'discord',campaign:'test',cohort_people:1,seven_day_mature:1,seven_day_returned:null}]);
  assert.equal(g.players,1);
  assert.equal(g.returned,null);
});

test('channel eligibility comes from the plan, independently of the reporting bucket',()=>{
  const plan=demo();
  plan.buckets={1:'Example'};
  plan.videos[0].bucket=1;
  plan.videos[0].disclosure_review='realistic_ai';
  const post={...plan.deliveries[0],bucket:1,key:'demo-a-tiktok',channel:'tiktok',caption:'Example'};
  plan.channel_counts={tiktok:1};
  plan.deliveries=[post];
  assert.throws(()=>prepare(plan));
  post.own_brand=true;
  const {rows:[entry]}=prepare(plan);
  assert.equal(entry.ai,true);
  assert.equal(entry.bucket,1);
  assert.equal(entry.channel,'tiktok');
  assert.ok(!entry.approved);
  post.status='approved';
  assert.throws(()=>prepare(plan));
});

test('require the uploader and independent reporting channel to agree before a YouTube send',async()=>{
  const env={SHORTS_YOUTUBE_CLIENT_ID:'id',SHORTS_YOUTUBE_CLIENT_SECRET:'example',SHORTS_YOUTUBE_REFRESH_TOKEN:'upload',
    PACKONE_YOUTUBE_ANALYTICS_CLIENT_ID:'read',PACKONE_YOUTUBE_ANALYTICS_CLIENT_SECRET:'example',PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN:'report'};
  const expected='UC'+'a'.repeat(22);
  let uploader=expected;
  const network=async(url,init)=>{
    if(url.includes('oauth2.'))return json({access_token:init.body.get('refresh_token')+'-mock-token',scope:'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly'});
    if(url.includes('/channels?'))return json({items:[{id:init.headers.Authorization==='Bearer report-mock-token'?expected:uploader}]});
    assert.fail('Unexpected upload');
  };
  const yt=youtube(env,network);
  await yt.check();
  uploader='UC'+'b'.repeat(22);
  await assert.rejects(yt.check(),{reason:'channel_mismatch'});
  await assert.rejects(yt.send(sample,bytes));
  await assert.rejects(youtube({...env,SHORTS_YOUTUBE_CHANNEL_ID:uploader},network).check(),{reason:'channel_mismatch'});
  uploader=null;
  await assert.rejects(yt.check(),{reason:'upload_identity_unavailable'});
});

test('separate uploader settings never mix with Daily credentials or accept read-only access',async()=>{
  const workflow=readFileSync('.github/workflows/short-campaigns.yml','utf8');
  const daily={PACKONE_YOUTUBE_CLIENT_ID:'id',PACKONE_YOUTUBE_CLIENT_SECRET:'s',PACKONE_YOUTUBE_REFRESH_TOKEN:'daily'};
  await assert.rejects(youtube(daily,assert.fail).check(),{reason:'channel_missing'});
  const env={...daily,SHORTS_YOUTUBE_CLIENT_ID:'id2',SHORTS_YOUTUBE_CLIENT_SECRET:'s2',SHORTS_YOUTUBE_REFRESH_TOKEN:'separate'};
  for(const key of Object.keys(env).filter(k=>k.startsWith('SHORTS_'))){
    assert.ok(workflow.includes('secrets.'+key+' '));
    await assert.rejects(youtube({...env,[key]:''},assert.fail).check(),{reason:'youtube_configuration'});
  }
  const client=youtube(env,async(url,init)=>{
    assert.equal(init.body.get('refresh_token'),'separate');
    return json({access_token:'read-only-placeholder',scope:'https://www.googleapis.com/auth/youtube.readonly'});
  });
  await assert.rejects(client.check(),{reason:'upload_permission'});
  await assert.rejects(client.send(sample,bytes));
});

test('the exact upload-only grant can reuse a fresh independently confirmed Daily destination',async()=>{
  const env={PACKONE_YOUTUBE_CLIENT_ID:'id',PACKONE_YOUTUBE_CLIENT_SECRET:'s',PACKONE_YOUTUBE_REFRESH_TOKEN:'daily',
    PACKONE_YOUTUBE_ANALYTICS_CLIENT_ID:'report',PACKONE_YOUTUBE_ANALYTICS_CLIENT_SECRET:'demo',PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN:'independent',
    GITHUB_JOB:'motion',GITHUB_EVENT_NAME:'schedule',OWN_UPLOADER:'false',DAILY_PUBLIC_VIDEO:'abcdef12345'};
  const id='UC'+'a'.repeat(22),other='UC'+'b'.repeat(22);
  const video={id:env.DAILY_PUBLIC_VIDEO,status:{privacyStatus:'public',uploadStatus:'processed'},snippet:{channelId:id,publishedAt:new Date().toISOString()}};
  let reporter=id,record=null;
  const fetcher=async(url,init)=>{
    if(url==='https://oauth2.googleapis.com/token'){
      const grant=init.body.get('refresh_token');
      return json({access_token:grant+'-test-token',scope:'https://www.googleapis.com/auth/youtube.'+(grant==='independent'?'readonly':'upload')});
    }
    assert.equal(init.headers.Authorization,'Bearer independent-test-token');
    if(url.includes('/channels?'))return json({items:[{id:reporter}]});
    assert.equal(new URL(url).searchParams.get('id'),video.id);
    assert.equal(init.method??'GET','GET');
    return json({items:[video]});
  };
  const query=async(sql,params)=>{
    assert.match(sql,/^UPDATE public.pack1_short_campaigns SET checks=/);
    record=JSON.parse(params[0]);
  };
  const proof=async()=>record?.dailyYoutube;
  const channel=youtube(env,fetcher,proof);
  await assert.rejects(channel.check(),{reason:'daily_confirmation_due'});
  await assert.rejects(verifyDaily({env:{...env,GITHUB_JOB:'preview'},query:assert.fail,fetcher}));
  await verifyDaily({env,query,fetcher});
  assert.equal(record.youtube.ok,true);
  for(const secret of [id,video.id,'independent-test-token','daily-test-token'])assert.ok(!JSON.stringify(record).includes(secret));
  await channel.check();
  const good=record;
  for(const change of [{PACKONE_YOUTUBE_REFRESH_TOKEN:'rotated'},{PACKONE_YOUTUBE_CLIENT_ID:'replacement'}])
    await assert.rejects(youtube({...env,...change},fetcher,proof).check(),{reason:'daily_confirmation_due'});
  reporter=other;
  await assert.rejects(channel.check(),{reason:'daily_confirmation_due'});
  await assert.rejects(channel.send(sample,bytes));
  await assert.rejects(verifyDaily({env,query,fetcher}),{reason:'channel_mismatch'});
  assert.equal(record.youtube.ok,false);
  assert.equal(record.dailyYoutube,undefined);
  reporter=id;
  record=good;
  record.dailyYoutube.at-=4*86400000;
  await assert.rejects(channel.check(),{reason:'daily_confirmation_due'});
  video.status.privacyStatus='private';
  await assert.rejects(verifyDaily({env,query,fetcher}));
  video.status.privacyStatus='public';video.snippet.publishedAt='2020-02-15T12:00:00Z';
  await assert.rejects(verifyDaily({env,query,fetcher}));
});

test('Meta connection checks require the precise Page and its linked Instagram profile',async()=>{
  const env={SHORTS_FACEBOOK_PAGE_ID:'10',SHORTS_INSTAGRAM_ID:'20',SHORTS_PAGE_ACCESS_TOKEN:'demo'};
  let page='10',profile='20';
  const network=async(url,opts)=>{
    assert.equal(opts.method??'GET','GET');
    assert.equal(opts.headers.Authorization,'Bearer demo');
    return json({id:page,instagram_business_account:profile?{id:profile}:null});
  };
  const fb=meta('facebook',env,network),ig=meta('instagram',env,network);
  await fb.check();await ig.check();
  for(profile of [null,'21'])await assert.rejects(ig.check(),{reason:'instagram_link'});
  page='11';profile='20';
  for(const channel of [fb,ig])await assert.rejects(channel.check(),{reason:'channel_mismatch'});
});

test('TikTok can verify a public Buffer post without analytics permission and ignores stale metrics',async()=>{
  const link='https://www.tiktok.com/@pack.one46/video/123';
  const actual=new Date(Date.now()-25*3600000).toISOString();
  const entry={id:'post',status:'sent',externalLink:link,channelId:'channel',sentAt:actual};
  let matched='channel',observed=actual,visible=false;
  const provider=tiktok({BUFFER_API_KEY:'example'},async(url,init)=>{
    if(url.startsWith('https://www.tiktok.com/oembed'))return json({author_url:'https://www.tiktok.com/@'+(visible?'pack.one46':'unknown')});
    assert.equal(url,'https://api.buffer.com');
    const {query}=JSON.parse(init.body);
    if(query.includes('TiktokAccount'))return json({data:{account:{organizations:[{id:'org'}]}}});
    if(query.includes('TiktokChannels'))return json({data:{channels:[{id:'channel',service:'tiktok',name:'pack.one46'}]}});
    if(query.includes('TiktokPosts'))return json({data:{posts:{pageInfo:{},edges:[{node:entry}]}}});
    assert.match(query,/query ShortReceipt/);
    return json({data:{post:{...entry,channelId:matched,metricsUpdatedAt:observed,metrics:[{type:'views',value:8},{type:'shares',value:0}]}}});
  });
  await provider.check();
  const item={provider_id:entry.id,link,actual,age:24};
  assert.equal((await provider.confirm(item)).state,'pending');
  visible=true;
  assert.deepEqual(await provider.confirm(item),{state:'published',id:entry.id,link,at:actual});
  assert.equal(await provider.stats(item),null);
  observed=new Date().toISOString();
  assert.deepEqual(await provider.stats(item),{views:8,likes:null,shares:null,comments:null});
  matched='other';
  await assert.rejects(provider.confirm(item));
  await assert.rejects(provider.stats(item));
});

test('private preflight records only known connection diagnostics and never submits a post',async()=>{
  let checks;
  const query=async(sql,params)=>{
    if(params)checks=JSON.parse(params[0]);
    return {rows:[{}]};
  };
  await runQueue({query,live:false,providers:{
    instagram:meta('instagram',{},assert.fail),
    youtube:{check:async()=>{throw Object.assign(Error('private provider message'),{reason:'untrusted'});},send:assert.fail}
  }});
  assert.equal(checks.instagram.reason,'meta_configuration');
  assert.equal(checks.youtube.reason,'connection');
  assert.doesNotMatch(JSON.stringify(checks),/private provider message|untrusted/);
});

test('Bluesky video and link reply have stable, distinct feed TIDs in publication order',async()=>{
  const {shortPostTid,bluesky}=await import('../scripts/short-campaign/providers.mjs');
  const video={delivery:'test-clip',due:new Date('2025-01-02T02:00:00Z'),caption:'Pick one'};
  const reply={delivery:'test-reply',due:video.due.toISOString(),parent:video.delivery,caption:'Try it https://example.org',tracking:'https://example.org'};
  assert.equal(shortPostTid(video),shortPostTid({...video,due:reply.due}));
  assert.ok(shortPostTid(video)<shortPostTid(reply));
  assert.throws(()=>shortPostTid({...video,due:'invalid'}));
  const posts=[];
  const fetcher=async(url,init)=>{
    if(url.endsWith('createSession'))return Response.json({did:'did:plc:example',handle:'example.test',accessJwt:'fixture'});
    if(url.endsWith('uploadBlob'))return Response.json({blob:{mimeType:'video/mp4'}});
    if(url.includes('getRecord?'))return Response.json({uri:reply.parent_id,cid:'parent'});
    assert.ok(url.endsWith('createRecord'));
    const {repo,collection,rkey,record}=JSON.parse(init.body);
    assert.match(rkey,/^[234567abcdefghij][234567a-z]{12}$/);
    posts.push(record);return Response.json({uri:'at://'+repo+'/'+collection+'/'+rkey});
  };
  const provider=bluesky({PACKONE_BLUESKY_HANDLE:'example.test',PACKONE_BLUESKY_APP_PASSWORD:'fixture'},fetcher);
  await provider.check();
  reply.parent_id=(await provider.send(video,Buffer.from('video'))).id;
  await provider.send(reply);
  assert.equal(posts.length,2);
  assert.equal(posts[1].reply.root.uri,reply.parent_id);
  assert.equal(posts[1].facets[0].features[0].uri,reply.tracking);
});
