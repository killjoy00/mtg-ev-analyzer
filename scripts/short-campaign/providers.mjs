import {setTimeout as sleep} from 'node:timers/promises';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {youtubeAccessToken,uploadVideo} from '../upload-daily-short.mjs';
import {digest} from './plan.mjs';

const must=ok=>{if(!ok)throw Error('Provider check failed.');};
const configured=(ok,reason)=>{if(!ok)throw Object.assign(Error('Provider not ready.'),{reason});};
const numeric=v=>typeof v==='string'&&/^\d+$/.test(v);
const pending=id=>({state:'pending',id});
const published=(id,link,at)=>({state:'published',id,link,at});
const auth=t=>({Authorization:'Bearer '+t});
const api=async(fetcher,url,init={})=>{
  const r=await fetcher(url,{signal:AbortSignal.timeout(90000),redirect:'error',...init});
  must(r.ok);return r.json();
};
const post=(value,token)=>({method:'POST',headers:{'Content-Type':'application/json',...(token?auth(token):{})},body:JSON.stringify(value)});

export function discord(env,fetcher=fetch) {
  const hook=env.PACKONE_SHORTS_DISCORD_WEBHOOK_URL;
  let info;
  return {
    async check(){
      must(/^https:\/\/discord\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w.-]+$/.test(hook));
      info=await api(fetcher,hook);
      must(info.type===1&&numeric(info.channel_id)&&numeric(info.guild_id)&&info.id===hook.split('/').at(-2));
      if(env.SHORTS_DISCORD_CHANNEL_ID)must(info.channel_id===env.SHORTS_DISCORD_CHANNEL_ID);
    },
    async send(p,bytes){
      must(info&&bytes.length<=20*1024**2);
      const form=new FormData();
      form.set('payload_json',JSON.stringify({content:p.caption,allowed_mentions:{parse:[]}}));
      form.set('files[0]',new Blob([bytes],{type:'video/mp4'}),'pack-one.mp4');
      const m=await api(fetcher,hook+'?wait=true',{method:'POST',body:form});
      must(numeric(m.id)&&m.channel_id===info.channel_id&&m.webhook_id===info.id&&m.attachments?.[0]?.size===bytes.length);
      return published(m.id,'https://discord.com/channels/'+info.guild_id+'/'+info.channel_id+'/'+m.id,m.timestamp);
    }
  };
}

async function identify(fetcher,accessToken){
  const r=await api(fetcher,'https://www.googleapis.com/youtube/v3/channels?part=id&mine=true',{headers:auth(accessToken)});
  must(r.items?.length===1&&/^UC[\w-]{22}$/.test(r.items[0].id));
  return r.items[0].id;
}
async function reportingAccount(env,fetcher){
  const token=await youtubeAccessToken({clientId:env.PACKONE_YOUTUBE_ANALYTICS_CLIENT_ID,clientSecret:env.PACKONE_YOUTUBE_ANALYTICS_CLIENT_SECRET,refreshToken:env.PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN,fetchImpl:fetcher});
  const id=await identify(fetcher,token);
  configured(!env.SHORTS_YOUTUBE_CHANNEL_ID||env.SHORTS_YOUTUBE_CHANNEL_ID===id,'channel_mismatch');
  return {id,token};
}
// A Daily grant with just youtube.upload cannot call channels.list. Bind a
// short-lived confirmation to that exact grant and the independent channel.
// The private record contains no OAuth credentials, video or channel IDs.
function dailyTag(env,channel,at){
  must(env.PACKONE_YOUTUBE_CLIENT_ID&&env.PACKONE_YOUTUBE_REFRESH_TOKEN);
  return createHmac('sha256',env.PACKONE_YOUTUBE_REFRESH_TOKEN)
    .update(JSON.stringify(['daily-youtube-owner-v1',env.PACKONE_YOUTUBE_CLIENT_ID,channel,at])).digest();
}
export async function dailyReceipt(env,fetcher=fetch,now=Date.now()){
  const video=env.DAILY_PUBLIC_VIDEO;
  must(typeof video==='string'&&/^[\w-]{11}$/.test(video));
  const {id,token}=await reportingAccount(env,fetcher);
  const r=await api(fetcher,'https://www.googleapis.com/youtube/v3/videos?part=status,snippet&id='+video,{headers:auth(token)});
  const v=r.items?.[0];
  must(r.items?.length===1&&v.id===video&&v.status?.privacyStatus==='public'&&['uploaded','processed'].includes(v.status.uploadStatus));
  configured(v.snippet?.channelId===id,'channel_mismatch');
  const age=now-Date.parse(v.snippet.publishedAt);
  must(age>=-60000&&age<=3600000);
  return {at:now,tag:dailyTag(env,id,now).toString('hex')};
}
function matchesDaily(env,id,proof){
  const age=Date.now()-proof?.at;
  return Number.isSafeInteger(proof?.at)&&age>=0&&age<72*3600000&&/^[a-f0-9]{64}$/.test(proof.tag)&&
    timingSafeEqual(dailyTag(env,id,proof.at),Buffer.from(proof.tag,'hex'));
}
export function youtube(env,fetcher=fetch,readReceipt=async()=>null) {
  let token,reportToken,channelId;
  const read=async id=>{
    must(/^[\w-]{11}$/.test(id));
    const r=await api(fetcher,'https://www.googleapis.com/youtube/v3/videos?part=status,snippet,statistics&id='+id,{headers:auth(reportToken)});
    const video=r.items?.[0];must(video?.id===id&&channelId&&video.snippet.channelId===channelId);
    return video;
  };
  return {
    async check(){
      channelId=null;
      const shared=!(env.SHORTS_YOUTUBE_CLIENT_ID||env.SHORTS_YOUTUBE_CLIENT_SECRET||env.SHORTS_YOUTUBE_REFRESH_TOKEN);
      const prefix=shared?'PACKONE_YOUTUBE_':'SHORTS_YOUTUBE_';
      const clientId=env[prefix+'CLIENT_ID'],clientSecret=env[prefix+'CLIENT_SECRET'],refreshToken=env[prefix+'REFRESH_TOKEN'];
      configured(clientId&&clientSecret&&refreshToken,'youtube_configuration');
      if(shared)configured(env.PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN,'channel_missing');
      let uploadOnly=false;
      token=await youtubeAccessToken({clientId,clientSecret,refreshToken,fetchImpl:fetcher,verifyScopes(scopes){
        const has=s=>scopes.has('https://www.googleapis.com/auth/'+s);
        configured(has('youtube.upload')||has('youtube')||has('youtube.force-ssl'),'upload_permission');
        uploadOnly=!has('youtube.readonly')&&!has('youtube')&&!has('youtube.force-ssl')&&!has('youtubepartner');
      }});
      // Independent reporting credentials and any explicit pin must match the uploader.
      let expected=env.SHORTS_YOUTUBE_CHANNEL_ID;
      if(env.PACKONE_YOUTUBE_ANALYTICS_REFRESH_TOKEN){
        const reporter=await reportingAccount(env,fetcher);
        reportToken=reporter.token;
        expected=reporter.id;
      }else reportToken=token;
      configured(expected,'channel_missing');
      if(shared&&uploadOnly){
        configured(matchesDaily(env,expected,await readReceipt()),'daily_confirmation_due');
      }else{
        const owner=await identify(fetcher,token).catch(()=>null);
        configured(owner,'upload_identity_unavailable');
        configured(owner===expected,'channel_mismatch');
      }
      channelId=expected;
    },
    async send(p,bytes){
      must(channelId);
      const metadata={snippet:{title:p.caption,description:p.description,categoryId:'20'},status:{privacyStatus:'public',selfDeclaredMadeForKids:false,containsSyntheticMedia:p.ai}};
      const v=await uploadVideo({accessToken:token,bytes,metadata,fetchImpl:fetcher});
      return pending(v.id);
    },
    async confirm({provider_id:id}){
      const v=await read(id);
      if(['failed','rejected','deleted'].includes(v.status.uploadStatus))return {id,state:'review'};
      return v.status.privacyStatus==='public'&&v.status.uploadStatus==='processed'?published(id,'https://www.youtube.com/shorts/'+id,v.snippet.publishedAt):pending(id);
    },
    async stats(p){
      const s=(await read(p.provider_id)).statistics;
      return {views:s.viewCount,likes:s.likeCount,comments:s.commentCount};
    }
  };
}

export function meta(channel,env,fetcher=fetch,delay=sleep){
  const ig=channel==='instagram',page=env.SHORTS_FACEBOOK_PAGE_ID,profile=env.SHORTS_INSTAGRAM_ID;
  const token=env.SHORTS_PAGE_ACCESS_TOKEN,root='https://graph.facebook.com/v27.0/';
  const graph=(path,body)=>api(fetcher,root+path,body?{method:'POST',headers:auth(token),body:new URLSearchParams(body)}:{headers:auth(token)});
  return {
    async check(){
      configured(numeric(page)&&token&&(!ig||numeric(profile)),'meta_configuration');
      const a=await graph('me?fields='+(ig?'id,instagram_business_account':'id'));
      configured(a.id===page,'channel_mismatch');
      if(ig)configured(a.instagram_business_account?.id===profile,'instagram_link');
    },
    async send(p,bytes){
      const ai=String(p.ai);
      const start=ig?await graph(profile+'/media',{upload_type:'resumable',media_type:'REELS',is_ai_generated:ai,caption:p.caption}):
        await graph(page+'/video_reels',{upload_phase:'start'});
      const id=ig?start.id:start.video_id;
      must(numeric(id));
      const url=ig?root.replace('graph.facebook.com','rupload.facebook.com/ig-api-upload')+id:start.upload_url;
      must(new URL(url).origin==='https://rupload.facebook.com'&&new URL(url).pathname.endsWith('/'+id));
      const upload=await api(fetcher,url,{method:'POST',body:bytes,headers:{Authorization:'OAuth '+token,offset:'0',file_size:String(bytes.length),'Content-Type':'application/octet-stream'}});
      must(upload.success===true||upload.status==='success');
      if(!ig){
        const finish=await graph(page+'/video_reels',{upload_phase:'finish',video_id:id,video_state:'PUBLISHED',is_ai_generated:ai,description:p.caption});
        must(finish.success);return pending(id);
      }
      for(let i=0;i<12;i++){
        await delay(10000);
        const c=await graph(id+'?fields=status_code');
        if(c.status_code==='FINISHED'){
          const r=await graph(profile+'/media_publish',{creation_id:id});
          must(numeric(r.id));return pending(r.id);
        }
        must(c.status_code==='IN_PROGRESS');
      }
      throw Error('Check reel processing before retrying.');
    },
    async confirm({provider_id:id}){
      must(numeric(id));
      const r=await graph(id+'?fields='+(ig?'id,timestamp,permalink,owner':'id,status,permalink_url,created_time,from'));
      must(r.id===id);
      if(ig){
        must(r.owner?.id===profile);
        return r.permalink?published(id,r.permalink,r.timestamp):pending(id);
      }
      must(r.from?.id===page);
      if(r.status?.publishing_phase?.status!=='complete'&&r.status?.publishing_phase?.status!=='completed')return pending(id);
      const link=r.permalink_url&&new URL(r.permalink_url,'https://www.facebook.com').href;
      return link?published(id,link,r.created_time):pending(id);
    },
    async stats({provider_id:id}){
      must(numeric(id));
      const r=await graph(id+(ig?'/insights?metric=views,likes,comments,shares':'/video_insights?metric=total_video_views'));
      return Object.fromEntries(r.data.map(x=>[x.name==='total_video_views'?'views':x.name,x.values?.[0]?.value]));
    }
  };
}

export function tiktok(env,fetcher=fetch){
  let buffer,lib;
  // Only query a post that was already matched to the configured Buffer channel.
  async function receipt(id,link,channelId,metrics=false){
    const query='query ShortReceipt($input: PostInput!) { post(input: $input) { id status channelId sentAt externalLink '+
      (metrics?'metricsUpdatedAt metrics { type value }':'')+' } }';
    const result=await api(fetcher,'https://api.buffer.com',post({query,variables:{input:{id}}},env.BUFFER_API_KEY));
    const item=result.data?.post;
    must(!result.errors?.length&&item?.id===id&&item.status==='sent'&&channelId&&item.channelId===channelId&&
      lib.tiktokLink(item.externalLink)===link&&Number.isFinite(Date.parse(item.sentAt)));
    return item;
  }
  return {
    async check(){
      lib=await import('../shorts-v2/tiktok.mjs');
      buffer=await lib.bufferTiktok(env.BUFFER_API_KEY,fetcher);
    },
    async send(p,bytes){
      const asset=await buffer.upload(bytes);
      const flags={isAiGenerated:p.ai,isBrandOrganic:true,isBrandedContent:false};
      const draft=await buffer.draft(p.caption,asset,flags);
      must(draft.id&&draft.status==='draft'&&draft.assets?.length===1&&draft.assets[0].id===asset&&draft.text===p.caption&&
        Object.entries(flags).every(([k,v])=>draft.metadata?.[k]===v));
      await buffer.release(draft.id);return pending(draft.id);
    },
    async confirm({provider_id:id}){
      const row=(await buffer.posts(p=>p.id===id)).find(p=>p.id===id);
      if(!row||['needs_approval','error'].includes(row.status))return {state:'review',id};
      const link=lib.tiktokLink(row.externalLink);
      if(row.status!=='sent'||!link||await lib.publicVisibility(link,fetcher)!=='confirmed')return pending(id);
      if(!env.SHORTS_TIKTOK_TOKEN){
        const record=await receipt(id,link,row.channelId);
        return published(id,link,record.sentAt);
      }
      const vid=link.split('/').at(-1);
      const item=await tiktokItem(vid);
      return published(id,link,new Date(item.create_time*1000).toISOString());
    },
    async stats({provider_id:id,link,actual,age}){
      if(!env.SHORTS_TIKTOK_TOKEN){
        const row=(await buffer.posts(p=>p.id===id)).find(p=>p.id===id);
        must(row&&row.status==='sent'&&lib.tiktokLink(row.externalLink)===link);
        const item=await receipt(id,link,row.channelId,true);
        const observed=Date.parse(item.metricsUpdatedAt);
        const target=new Date(actual).getTime()+age*3600000;
        // Buffer refreshes once per day. Never substitute a stale or future sample.
        if(!(observed>=target&&observed<=Date.now()&&observed<target+7200000))return null;
        const metric=k=>item.metrics?.find(m=>m.type===k)?.value;
        // Buffer may use zero for an unavailable metric. Only native data can confirm zero.
        const count=k=>metric(k)>0?metric(k):null;
        return {views:count('views'),likes:count('reactions'),comments:count('comments'),shares:count('shares')};
      }
      const t=await tiktokItem(link.split('/').at(-1));
      return {views:t.view_count,likes:t.like_count,comments:t.comment_count,shares:t.share_count};
    }
  };
  async function tiktokItem(id){
    must(numeric(id)&&env.SHORTS_TIKTOK_TOKEN);
    const r=await api(fetcher,'https://open.tiktokapis.com/v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count',
      post({filters:{video_ids:[id]}},env.SHORTS_TIKTOK_TOKEN));
    const t=r.data?.videos?.[0];must(t?.id===id&&t.create_time);return t;
  }
}

// Feed records use a 13-character AT Protocol TID. Keep retries stable and
// put the reply after the video even when the two share the same due time.
export function shortPostTid(p){
  const ms=new Date(p.due).getTime();
  must(Number.isSafeInteger(ms)&&ms>0&&typeof p.delivery==='string'&&p.delivery.length>0);
  const key=parseInt(digest(p.delivery).slice(0,8),16);
  const micros=BigInt(ms)*1000n+BigInt((p.parent?500:0)+Math.floor(key/1024)%500);
  let value=(micros<<10n)|BigInt(key%1024);
  must(value<(1n<<63n));
  const alphabet='234567abcdefghijklmnopqrstuvwxyz';
  let tid='';
  for(let i=0;i<13;i++){tid=alphabet[Number(value&31n)]+tid;value>>=5n;}
  return tid;
}

export function bluesky(env,fetcher=fetch){
  const collection='app.bsky.feed.post';
  let session;
  const call=(path,body)=>api(fetcher,'https://bsky.social/xrpc/'+path,body?post(body,session?.accessJwt):{headers:auth(session.accessJwt)});
  const checkRecord=async rkey=>call('com.atproto.repo.getRecord?'+new URLSearchParams({repo:session.did,collection,rkey}));
  return {
    async check(){
      const handle=env.PACKONE_BLUESKY_HANDLE,password=env.PACKONE_BLUESKY_APP_PASSWORD;
      must(handle&&password);
      session=await api(fetcher,'https://bsky.social/xrpc/com.atproto.server.createSession',post({identifier:handle,password}));
      must(session.accessJwt&&session.handle===handle.replace(/^@/,''));
    },
    async send(p,bytes){
      const rkey=shortPostTid(p);
      const record={$type:collection,text:p.caption,createdAt:new Date().toISOString()};
      if(p.parent){
        const prior=await checkRecord(p.parent_id.split('/').at(-1));
        must(prior.uri===p.parent_id&&prior.cid);
        const ref={uri:prior.uri,cid:prior.cid};
        record.reply={parent:ref,root:ref};
        const start=p.caption.indexOf(p.tracking);must(start>=0);
        const byteStart=Buffer.byteLength(p.caption.slice(0,start));
        record.facets=[{index:{byteStart,byteEnd:byteStart+Buffer.byteLength(p.tracking)},features:[{$type:'app.bsky.richtext.facet#link',uri:p.tracking}]}];
      }else{
        const data=await api(fetcher,'https://bsky.social/xrpc/com.atproto.repo.uploadBlob',{method:'POST',headers:{...auth(session.accessJwt),'Content-Type':'video/mp4'},body:bytes});
        must(data.blob?.mimeType==='video/mp4');
        record.embed={$type:'app.bsky.embed.video',video:data.blob,aspectRatio:{width:9,height:16}};
      }
      const created=await call('com.atproto.repo.createRecord',{repo:session.did,collection,rkey,record});
      must(created.uri==='at://'+session.did+'/'+collection+'/'+rkey);
      return pending(created.uri);
    },
    async confirm({provider_id:id,caption,parent}){
      const x=(await call('app.bsky.feed.getPosts?uris='+encodeURIComponent(id))).posts?.[0];
      if(!x||(!parent&&!x.embed?.playlist))return pending(id);
      must(x.uri===id&&x.record.text===caption&&x.author.did===session.did);
      return published(id,'https://bsky.app/profile/'+session.handle+'/post/'+id.split('/').at(-1),x.indexedAt);
    },
    async stats({provider_id:id}){
      const x=(await call('app.bsky.feed.getPosts?uris='+encodeURIComponent(id))).posts?.[0];
      must(x?.uri===id);return {likes:x.likeCount,comments:x.replyCount,shares:x.repostCount};
    }
  };
}
