// Private operator bridge. No database credentials or direct network access.
// Only use with the owner's existing authorized Pack One database connection.
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {campaignStatements} from '../worker/sponsorship-admin.mjs';
import {normalizeCampaign} from '../worker/sponsorship-policy.mjs';
import {SPONSOR_REPORT_SQL,sponsorshipReport} from '../worker/sponsorship-report.mjs';

const validID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const check=(ok,message)=>{if(!ok)throw Error(message);};
const signature=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
// Never splice untrusted text into SQL. Use one UTF-8 hex expression for
// the normalized object. The connector only supports single SQL strings.
const literal=v=>"convert_from(decode('"+Buffer.from(v,'utf8').toString('hex')+"','hex'),'UTF8')";
const owner="(SELECT CASE WHEN count(*)=1 AND current_user='pack1_owner' AND current_database()='pack1' THEN min(auth_user_id::text)::uuid END FROM public.pack1_admins WHERE role='owner')";
const bind=(statement,params)=>'/* pack-one sponsorship agent */ '+statement.replace(/\$(\d+)\b/g,(_,n)=>{
 const value=params[Number(n)-1];check(typeof value==='string','Missing binding.');return value;
});
export function planCampaign(input){
 check(input&&Object.keys(input).every(k=>['operation','campaign','id','expected_revision'].includes(k)),'Unexpected request fields.');
 const {operation,campaign,expected_revision:revision}=input;
 check(['create','update','schedule','pause','archive'].includes(operation),'Unknown campaign operation.');
 check(campaign&&typeof campaign==='object'&&!Array.isArray(campaign)&&!Object.hasOwn(campaign,'id'),'Provide campaign fields without an ID.');
 const id=operation==='create'&&input.id===undefined?randomUUID():input.id;
 check(typeof id==='string'&&validID.test(id),'Invalid campaign ID.');
 if(operation==='create')check(revision===undefined&&campaign.state==='draft','Create a draft first.');
 else check(Number.isSafeInteger(revision)&&revision>0&&revision<2147483647,'Read the current campaign revision first.');
 const states={schedule:'scheduled',pause:'paused',archive:'archived'};
 if(operation==='update')check(['paused','draft'].includes(campaign.state),'Use schedule to change a scheduled campaign.');
 if(states[operation])check(campaign.state===states[operation],'Operation and state do not match.');
 const normalized=normalizeCampaign({...campaign,id});
 const plan={operation,id,expected_revision:revision,campaign:normalized};
 return {...plan,confirmation:signature(plan)};
}
export function campaignStatement(input,confirmation){
 const p=planCampaign(input);
 check(p.confirmation===confirmation,'The approved plan changed. Review the current fields.');
 const create=p.operation==='create';
 return bind(create?campaignStatements.create:campaignStatements.update,
   [literal(JSON.stringify(p.campaign)),owner,String(p.expected_revision)]);
}
export function readStatement(operation,value){
 if(operation==='preflight')return "SELECT current_database()='pack1' AND "+owner+" IS NOT NULL AS authorized,has_table_privilege('public.pack1_sponsorship_campaigns','INSERT') AND has_table_privilege('public.pack1_sponsorship_campaigns','UPDATE') AND has_table_privilege('public.pack1_sponsorship_campaign_events','INSERT') AS can_manage,(SELECT count(*) FROM public.pack1_sponsorship_campaigns WHERE state='scheduled' AND ends_at>now()) AS reservations";
 if(operation==='list'){
   check(/^\d{1,5}$/.test(String(value??0))&&Number(value??0)<=50000,'Invalid offset.');
   return bind(campaignStatements.list,[owner,'100',String(Number(value??0))]);
 }
 check(typeof value==='string'&&validID.test(value),'Invalid campaign ID.');
 if(operation==='read')return bind(campaignStatements.read,[owner,literal(value)]);
 if(operation==='report')return bind(SPONSOR_REPORT_SQL,[literal(value),owner]);
 throw Error('Unknown read operation.');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [mode,value,confirmation]=process.argv.slice(2);
 const input=()=>JSON.parse(readFileSync(0,'utf8'));
 if(mode==='plan'){
   const p=planCampaign(input()),{id,...campaign}=p.campaign;
   console.log(JSON.stringify({request:{operation:p.operation,id,expected_revision:p.expected_revision,campaign},confirmation:p.confirmation}));
 }else if(mode==='emit'){
   const plan=input();
   console.log(campaignStatement(plan.request,value));
 }else if(mode==='export'){
   const rows=input();
   check(Array.isArray(rows)&&rows.length===1,'Expected a single private report row.');
   const result=await sponsorshipReport(async()=>({rows}),null,null);
   console.log(JSON.stringify(result.shareable));
 }else{
   check(!confirmation,'Unexpected argument.');
   console.log(readStatement(mode,value));
 }
}
