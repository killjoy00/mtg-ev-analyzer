import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {assertCurrentLivePublisher} from '../post-daily-social.mjs';
import {candidates,deliver,settle,dueSamples,snapshot} from './queue.mjs';
import {scheduledAccess} from './schedule.mjs';
import {digest,stage} from './plan.mjs';
import {discord,meta,bluesky,youtube,tiktok,dailyReceipt} from './providers.mjs';

// Same protected project and branch as the production Daily aggregate reader.
const project='patient-shadow-91417882',branch='br-orange-feather-ayps8kep';
async function connect(env){
  if(!env.NEON_API_KEY)throw Error('Missing database configuration.');
  const url=new URL('https://console.neon.tech/api/v2/projects/'+project+'/connection_uri');
  url.search=new URLSearchParams({database_name:'pack1',role_name:'pack1_owner',branch_id:branch,pooled:'false'});
  const res=await fetch(url,{headers:{authorization:'Bearer '+env.NEON_API_KEY},redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!res.ok)throw Error('Connection unavailable.');
  const {uri}=await res.json(),target=new URL(uri);
  if(!['postgres:','postgresql:'].includes(target.protocol)||!target.hostname.endsWith('.neon.tech')||target.pathname!=='/pack1')throw Error('Unexpected database.');
  const {default:pg}=await import('pg');
  const client=new pg.Client({connectionString:uri,connectionTimeoutMillis:15000,query_timeout:25000});
  await client.connect();
  return client;
}
async function media(hash){
  if(!/^[a-f0-9]{64}$/.test(hash))throw Error('Invalid media key.');
  const dir=await mkdtemp(join(tmpdir(),'shorts-'));
  try{
    const path=join(dir,'media.mp4');
    await promisify(execFile)('neon',['buckets','object','get','pack1-shorts/'+hash+'.mp4','--file',path,'--project-id',project,'--branch',branch],
      {timeout:95000,env:{PATH:process.env.PATH,HOME:dir,NEON_API_KEY:process.env.NEON_API_KEY}});
    return await readFile(path);
  } finally {await rm(dir,{recursive:true,force:true});}
}
const platform=p=>p.channel==='reply'?'bluesky':p.channel;
export async function verifyDaily({env,query,fetcher=fetch}){
  if(env.GITHUB_JOB!=='motion'||!(env.GITHUB_EVENT_NAME==='schedule'||
    (env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.MANUAL_LIVE==='true')))throw Error('Expected a Daily upload.');
  if(env.OWN_UPLOADER!=='false')return;
  let proof;
  try{proof=await dailyReceipt(env,fetcher);}catch(e){
    const reason=e?.reason==='channel_mismatch'?'channel_mismatch':'daily_confirmation_due';
    await query("UPDATE public.pack1_short_campaigns SET checks=(checks-'dailyYoutube')||$1::jsonb",
      [JSON.stringify({youtube:{ok:false,at:new Date().toISOString(),reason}})]);
    throw Object.assign(Error('Could not confirm the Daily channel.'),{reason});
  }
  await query('UPDATE public.pack1_short_campaigns SET checks=checks||$1::jsonb',
    [JSON.stringify({dailyYoutube:proof,youtube:{ok:true,at:new Date(proof.at).toISOString()}})]);
}
export async function runQueue({query,providers,verifyRevision,live,names=null,load=media}){
  const {rows:plans}=await query('SELECT name,enabled FROM public.pack1_short_campaigns');
  if(!plans.length)return;
  const ready=new Set(),checks={};
  for(const [name,provider] of Object.entries(providers)){
    let reason;
    try{await provider.check();ready.add(name);}catch(e){
      // Never copy request data or provider error messages into the status report.
      reason=['channel_mismatch','channel_missing','upload_identity_unavailable','youtube_configuration','daily_confirmation_due',
        'upload_permission','meta_configuration','instagram_link'].includes(e?.reason)?e.reason:'connection';
    }
    checks[name]={ok:ready.has(name),at:new Date().toISOString(),reason};
  }
  await query('UPDATE public.pack1_short_campaigns SET checks=checks||$1::jsonb',[JSON.stringify(checks)]);
  if(!live)return;
  const allowed=p=>names===null||names.includes(p.campaign);
  let errors=0;
  const guarded=async fn=>{try{await fn();}catch{errors++;}};
  async function confirm(){
    for(const p of (await query("SELECT * FROM public.pack1_short_posts WHERE state='pending' ORDER BY checked LIMIT 60")).rows){
      if(!allowed(p)||!ready.has(platform(p)))continue;
      await guarded(async()=>{
        const r=await providers[platform(p)].confirm(p);
        await settle(query,p.delivery,p.attempt,r);
      });
    }
  }
  await query("UPDATE public.pack1_short_posts SET state='review',diagnostic='unconfirmed' WHERE state='sending' AND checked<now()-interval '2 hours' AND ($1::text[] IS NULL OR campaign=ANY($1))",[names]);
  await confirm();
  for(let pass=0;pass<2;pass++){
    const {rows}=await query('SELECT * FROM ('+candidates+') ready WHERE (parent IS NOT NULL)=$1 AND ($2::text[] IS NULL OR campaign=ANY($2)) ORDER BY due LIMIT 20',[pass===1,names]);
    for(const p of rows)await guarded(async()=>{
      const channel=platform(p);
      if(!ready.has(channel)){errors++;return;}
      const result=await deliver(p,{query,media:load,provider:providers[channel],verifyRevision,live});
      if(['review','failed'].includes(result))errors++;
    });
    await confirm();
  }
  for(const p of (await query(dueSamples)).rows){
    if(!allowed(p))continue;
    await guarded(async()=>{
      let data;
      if(ready.has(p.channel)){
        try{data=await providers[p.channel].stats(p);}catch{errors++;}
      }
      await snapshot(query,p,data,p.channel);
    });
  }
  if(errors)throw Error('Check delivery status in Admin.');
}
async function main(env=process.env){
  const verifyRevision=async()=>assertCurrentLivePublisher({env:{...env,MANUAL_LIVE:'true'}});
  const command=process.argv[2];
  if(!['check','run','import','verify','verify-daily'].includes(command))throw Error('Choose a reviewed command.');
  if(['check','run','verify-daily'].includes(command))await verifyRevision();
  const client=await connect(env),query=client.query.bind(client);
  try{
    if(command==='verify-daily')return await verifyDaily({env,query});
    if(command==='import'){
      const file=JSON.parse(await readFile(process.argv[3],'utf8'));
      await stage(query,file);return;
    }
    if(command==='verify'){
      const {rows}=await query('SELECT DISTINCT media_hash,media_bytes FROM public.pack1_short_posts WHERE media_hash IS NOT NULL');
      if(!rows.length)throw Error('No media.');
      for(const row of rows){
        const bytes=await media(row.media_hash);
        if(bytes.length!==row.media_bytes||digest(bytes)!==row.media_hash)throw Error('Media changed.');
      }
      return;
    }
    const {live,names}=await scheduledAccess({env,query,command});
    const readReceipt=async()=>(await query("SELECT checks->'dailyYoutube' AS proof FROM public.pack1_short_campaigns WHERE checks ? 'dailyYoutube' ORDER BY created_at DESC LIMIT 1")).rows[0]?.proof;
    await runQueue({query,live,names,verifyRevision,providers:{
      discord:discord(env),youtube:youtube(env,fetch,readReceipt),instagram:meta('instagram',env),facebook:meta('facebook',env),
      tiktok:tiktok(env),bluesky:bluesky(env)
    }});
  }finally{await client.end();}
}
if(process.argv[1]===fileURLToPath(import.meta.url))main().catch(()=>{
  console.error('Shorts run incomplete. Review private publishing controls.');process.exitCode=1;
});
