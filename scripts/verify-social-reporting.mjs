// Production release evidence only: never write provider data or print counts,
// channel identifiers, captions, credentials, provider bodies or raw errors.
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {youtubeReport,youtubeReportConfigured} from '../worker/youtube-report.mjs';
import {socialInventoryReport} from '../worker/social-sponsorship-report.mjs';
import {gameDateKey} from '../game-date.mjs';
const known=new Set(['available','unavailable','not_configured']);
export async function verifySocialReporting({env=process.env,now=new Date(),fetcher=fetch,shortReport=youtubeReport,inventoryReport=socialInventoryReport}={}){
 const deadline=AbortSignal.timeout(25_000);
 const bounded=(url,init={})=>fetcher(url,{...init,signal:AbortSignal.any([deadline,...(init.signal?[init.signal]:[])])});
 const configured=youtubeReportConfigured(env),bluesky=Boolean(env.PACKONE_BLUESKY_REPORT_HANDLE);
 const status={youtube_video_statistics:configured?'unavailable':'not_configured',youtube_analytics:configured?'unavailable':'not_configured',
  youtube_retention:configured?'unavailable':'not_configured',
  youtube_channel_day:configured?'unavailable':'not_configured',youtube_public_evidence:configured?'unavailable':'not_configured',
  bluesky_public_evidence:bluesky?'unavailable':'not_configured'};
 const to=gameDateKey(now),from=new Date(Date.parse(to+'T12:00:00Z')-29*86400000).toISOString().slice(0,10);
 const [shorts,inventory]=await Promise.allSettled([
  configured?shortReport({env,now,fetcher:bounded,useCache:false}):null,
  configured||bluesky?inventoryReport({from,to,env,now,fetcher:bounded,useCache:false}):null
 ]);
 if(shorts.status==='fulfilled'&&shorts.value){
  const d=shorts.value;
  if(d.statistics_available===true&&Array.isArray(d.videos)&&(!d.videos.length||d.videos.some(v=>v.lifetime_views!=null)))status.youtube_video_statistics='available';
  if(d.analytics_available===true)status.youtube_analytics='available';
  // not_reported means every request worked and YouTube had no retention to give.
  const kept=new Set((Array.isArray(d.videos)?d.videos:[]).map(v=>v.retention_status));
  if(kept.has('available'))status.youtube_retention='available';
  else if(d.analytics_available===true&&!kept.has('failed'))status.youtube_retention='not_reported';
  if(d.latest_channel_day_available===true)status.youtube_channel_day='available';
 }
 if(inventory.status==='fulfilled'&&Array.isArray(inventory.value)){
  for(const channel of ['youtube','bluesky']){
   const r=inventory.value.find(x=>x.channel===channel),key=channel+'_public_evidence';
   if(status[key]!=='not_configured'&&known.has(r?.status))status[key]=r.status;
  }
 }
 return status;
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 verifySocialReporting().then(status=>{
  // Only fixed keys and four allowlisted statuses are printed publicly.
  console.log(JSON.stringify({event:'social_reporting_provider_verification',...status}));
  if(Object.values(status).includes('unavailable'))console.warn('::warning::Configured optional social reporting source unavailable; Admin integration acceptance remains incomplete. No provider response details logged.');
 }).catch(()=>{console.warn('::warning::Optional social reporting verification unavailable. No provider response details logged.');});
}
