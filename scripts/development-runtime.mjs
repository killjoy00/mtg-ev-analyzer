// Rebuild only the three QA services. Keep their settings aligned with the
// protected release. No caller-supplied branch, source or arbitrary env.
import {spawnSync} from 'node:child_process';
import {createHmac} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {DEVELOPMENT_BRANCH as dev, PRODUCTION_BRANCH as prod, PROJECT_ID} from './development-auth-settings.mjs';
import {readPlayerDailyRelease,readPlayerDailyContentRelease} from './player-daily-release-control.mjs';
import {readPlayerPracticeRelease} from './player-practice-release-control.mjs';
import {readSponsorshipRelease} from './sponsorship-release-control.mjs';
import {verifyResultsEmailDevelopment} from './verify-results-email-release.mjs';
import {appleConfigured} from '../worker/apple-auth.mjs';
import {reminderReadiness} from '../worker/daily-reminders.mjs';

const slugs=['draftrunapi','pack1growth','pack1api'];
class GuardError extends Error {}
function requireState(ok,reason){if(!ok)throw new GuardError(reason);}
export function checkBranches(rows){
  const branch=rows.find(b=>b.id===dev);
  requireState(branch?.parent_id===prod&&!branch.default&&!branch.protected&&rows.some(b=>b.id===prod&&b.default),
    'Expected an unprotected development child of the serving branch.');
  requireState(!rows.some(b=>b.parent_id===dev),'Development has child branches. Wait for their owners.');
}
export function modes(root='.'){
  return {daily:readPlayerDailyRelease(root),content:readPlayerDailyContentRelease(root),
    practice:readPlayerPracticeRelease(root),sponsors:readSponsorshipRelease(root).delivery};
}

export function developmentConfig(env,m){
  const secret=env.PACK1_RATE_LIMIT_SECRET;
  requireState(secret?.length>=32&&env.PACK1_DELETION_ADMIN_EMAIL?.includes('@')&&
    env.PACK1_DELETION_ADMIN_PASSWORD?.length>=16,'Missing development account settings.');
  requireState(appleConfigured(env),'Incomplete Apple sign-in configuration.');
  const proof=createHmac('sha256',secret).update('pack-one:platform-attribution:v1').digest('hex');
  const common={PACK1_ATTRIBUTION_SECRET:proof,PACK1_PLAYER_DAILY_SELECTION:m.daily};
  const growth={...common,PACK1_RATE_LIMIT_SECRET:secret,
    PACK1_DELETION_ADMIN_EMAIL:env.PACK1_DELETION_ADMIN_EMAIL,PACK1_DELETION_ADMIN_PASSWORD:env.PACK1_DELETION_ADMIN_PASSWORD,
    PACK1_ACCOUNT_DELETION_ENABLED:'1',PACK1_VERIFICATION_SWEEP_ENABLED:'1',PACK1_RESULTS_EMAIL_ENABLED:'0',
    PACK1_RESULTS_SENDER_NAME:'',PACK1_RESULTS_SENDER_EMAIL:'',PACK1_RESULTS_POSTAL_ADDRESS:'',
    PACK1_RESULTS_RESEND_API_KEY:'',PACK1_RESULTS_RESEND_WEBHOOK_SECRET:'',PACKONE_WEEKLY_PATREON_READ_TOKEN:''};
  for(const key of ['APPLE_TEAM_ID','APPLE_SIGN_IN_KEY_ID','APPLE_SIGN_IN_KEY_P8','APPLE_TOKEN_ENCRYPTION_KEY_V1',
    'PACK1_REMINDER_TOKEN_KEY','PACK1_REMINDER_RESEND_WEBHOOK_SECRET','PACK1_REMINDER_RESEND_API_KEY','PACK1_EXPO_PUSH_ACCESS_TOKEN']){
    if(env[key])growth[key]=env[key];
  }
  for(const channel of ['EMAIL','PUSH']){
    const approval=env['PACK1_REMINDER_'+channel+'_APPROVED']||'0';
    requireState(['0','1'].includes(approval),'Unexpected reminder approval.');
    growth['PACK1_REMINDER_'+channel+'_ENABLED']=approval;
  }
  if(growth.PACK1_REMINDER_EMAIL_ENABLED==='1'&&!growth.PACK1_REMINDER_RESEND_API_KEY)
    growth.PACK1_REMINDER_RESEND_API_KEY=env.PACK1_ACCOUNT_DELETE_RESEND_API_KEY;
  const ready=reminderReadiness(growth);
  requireState(growth.PACK1_REMINDER_EMAIL_ENABLED==='0'||ready.emailReady,'Missing approved reminder email settings.');
  requireState(growth.PACK1_REMINDER_PUSH_ENABLED==='0'||ready.pushReady,'Missing approved reminder push settings.');
  return {draftrunapi:{...common,PACK1_PLAYER_PRACTICE_DIFFICULTY:m.practice,PACK1_DAILY_CONTENT_CANDIDATE:m.content,
    PACK1_SPONSORSHIP_ADMIN_ENABLED:'1',PACK1_SPONSORSHIP_DELIVERY_ENABLED:m.sponsors},pack1growth:growth,pack1api:{}};
}
export function verifyHealth(health,commit,m,config){
  const ready=reminderReadiness(config.pack1growth);
  const expected={pack1api:{},draftrunapi:{
    sponsorship_admin_enabled:true,sponsorship_delivery_enabled:m.sponsors!=='0',
    sponsorship_delivery_mode:m.sponsors==='1'?'all-platforms':m.sponsors==='web-only'?'web-only':'off',
    player_daily_selection_enabled:m.daily==='on',player_daily_content_enabled:m.content==='on',
    player_practice_difficulty_mode:m.practice},
    pack1growth:{apple_sign_in_configured:true,account_deletion_enabled:true,verification_sweep_enabled:true,
      reminder_delivery_ready:ready.emailReady,reminder_push_ready:ready.pushReady,
      reminder_email_active:ready.emailActive,reminder_push_active:ready.pushActive,
      results_email_ready:false,results_email_enabled:false,deletion_email_configured:false,
      launch_watcher_recovery_configured:false,campaign_link_publish_configured:false,google_play_maintenance_configured:false}};
  for(const slug of slugs)for(const [key,value] of Object.entries({ok:true,release_commit:commit,...expected[slug]}))
    requireState(health[slug]?.[key]===value,'Development health mismatch in '+slug+' / '+key);
}
async function health(branch,slug){
  const res=await fetch('https://'+branch+'-'+slug+'.compute.c-5.us-east-2.aws.neon.tech/health?quick=1',
    {redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
  requireState(res.ok,'Unavailable function health for '+slug);
  return res.json();
}
function privateCommand(cmd,args,label,opts={}){
  // Never print argv, exceptions or provider responses containing credentials.
  const result=spawnSync(cmd,args,{encoding:'utf8',timeout:300000,...opts});
  requireState(result.status===0,label+' failed.');
  return result.stdout.trim();
}
export function deployArgs(slug,folder,config,connection){
  requireState(slugs.includes(slug)&&connection,'Invalid development deployment.');
  return ['functions','deploy',slug,'--src',path.join(folder,slug),'--no-bundle','--project-id',PROJECT_ID,
    '--branch',dev,'--runtime','nodejs24','--wait',...Object.entries({DATABASE_URL:connection,...config[slug]})
      .flatMap(([key,value])=>['--env',key+'='+value])];
}
async function main(operation,env){
  const commit=env.RELEASE_COMMIT;
  requireState(env.GITHUB_REF==='refs/heads/main'&&env.GITHUB_EVENT_NAME==='workflow_dispatch'&&
    env.DEVELOPMENT_BRANCH===dev&&env.PRODUCTION_BRANCH===prod&&env.PROJECT_ID===PROJECT_ID&&
    /^[a-f0-9]{40}$/.test(commit),'Invalid development restore target.');
  const temp=env.RUNNER_TEMP,folder=path.join(temp,'pack1-bundles');
  const m=modes();
  requireState(JSON.stringify(m)===JSON.stringify(modes(path.join(temp,'release'))),'Release settings changed.');
  const config=developmentConfig(env,m);
  const current={};
  for(const slug of slugs){
    requireState(fs.existsSync(path.join(folder,slug,'index.mjs')),'Missing verified bundle.');
    const live=await health(prod,slug);
    requireState(live.ok===true&&live.release_commit===commit,'Production revision changed.');
    if(operation==='verify'||(operation==='prepare'&&env.CONFIRM!=='restore functions'))current[slug]=await health(dev,slug);
  }
  if(Object.keys(current).length)verifyHealth(current,commit,m,config);
  if(operation==='verify')return verifyResultsEmailDevelopment({branch:dev,commit});
  requireState(['prepare','deploy'].includes(operation),'Unknown operation.');
  const neon=(args,label)=>privateCommand(path.join(temp,'edge-tools/node_modules/.bin/neon'),args,label,
    {env:{PATH:env.PATH,HOME:env.HOME,CI:'true',NEON_API_KEY:env.NEON_API_KEY}});
  const rows=JSON.parse(neon(['branches','list','--project-id',PROJECT_ID,'--output','json'],'Branch inspection'));
  checkBranches(rows.branches||rows);
  const connection=neon(['connection-string',dev,'--project-id',PROJECT_ID,'--database-name','pack1','--role-name','pack1_owner','--pooled'],'Development binding');
  const db=new URL(connection);
  requireState(db.username==='pack1_owner'&&db.pathname==='/pack1','Invalid database role.');
  const bound=privateCommand('psql',['-X','-v','ON_ERROR_STOP=1','-d',connection,'-Atc',
    "SELECT current_user='pack1_owner' AND current_database()='pack1' AND EXISTS (SELECT 1 FROM public.settings WHERE key='mobile_minimum_supported_versions_v1')"+
    (m.sponsors!=='0'?" AND NOT EXISTS (SELECT 1 FROM public.pack1_sponsorship_campaigns WHERE state='scheduled')":"")],
    'Development policy check',{env:{PATH:env.PATH,PGCONNECT_TIMEOUT:'20'}});
  requireState(bound==='t','Invalid development policy or sponsorship inventory.');
  const checkSchema=file=>privateCommand(process.execPath,['scripts/'+file],file,
    {cwd:path.join(temp,'release'),env:{PATH:env.PATH,DATABASE_URL:connection}});
  checkSchema('verify-neon-schema.mjs');
  if(m.practice!=='off')checkSchema('verify-player-practice-schema.mjs');
  if(operation==='prepare'){
    fs.appendFileSync(env.GITHUB_ENV,'DAILY='+m.daily+'\nCONTENT='+m.content+'\nPRACTICE='+m.practice+'\nSPONSORS='+m.sponsors+'\n');
    return;
  }
  requireState(['reset development','restore functions'].includes(env.CONFIRM),'Deployment requires explicit confirmation.');
  for(const slug of slugs)neon(deployArgs(slug,folder,config,connection),'Development deployment for '+slug);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main(process.argv[2],process.env).catch(error=>{
    console.error(error instanceof GuardError?error.message:'Development verification failed.');
    process.exitCode=1;
  });
}
