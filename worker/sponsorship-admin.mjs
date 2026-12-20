import {randomUUID} from 'node:crypto';
import {sponsorshipReport} from './sponsorship-report.mjs';
import {campaignSocialReport} from './social-sponsorship-report.mjs';
import {normalizeCampaign,previewCreative,campaignStatus} from './sponsorship-policy.mjs';

// Owner-only management. The authenticated dispatcher separately gates this
// feature until schema and release acceptance. Never accept a client role.
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const BASE='/v1/admin/sponsorships';
const fail=(message,status=400,code='invalid_campaign')=>{throw Object.assign(new Error(message),{status,code});};
const ownerCheck="EXISTS(SELECT 1 FROM public.pack1_admins WHERE auth_user_id=$2::uuid AND role='owner')";
const fields='id,state,sponsor,message,cta,destination,logo_path,starts_at,ends_at,inventory,price_cents,presentation';
const record="jsonb_to_record($1::jsonb) AS v(id uuid,state text,sponsor text,message text,cta text,destination text,logo_path text,starts_at timestamptz,ends_at timestamptz,inventory text[],price_cents integer,presentation jsonb)";
const CREATE_SQL=`WITH saved AS (
 INSERT INTO public.pack1_sponsorship_campaigns(${fields})
 SELECT ${fields.split(',').map(x=>'v.'+x).join(',')} FROM ${record}
 WHERE ${ownerCheck}
 ON CONFLICT (id) DO NOTHING RETURNING *
), audit AS (
 INSERT INTO public.pack1_sponsorship_campaign_events(campaign_id,revision,action,owner_id)
 SELECT id,revision,'create',$2::uuid FROM saved
) SELECT to_jsonb(saved) AS campaign FROM saved`;
// Keep the report identity and period stable once a reservation reaches its start.
const termsEditable="(c.state='draft' OR c.starts_at>clock_timestamp())";
const termsUnchanged="(v.state<>'draft' AND (c.sponsor,c.starts_at,c.ends_at)=(v.sponsor,v.starts_at,v.ends_at) AND c.inventory @> v.inventory AND c.inventory <@ v.inventory AND (c.presentation IS NULL)=(v.presentation IS NULL) AND coalesce(c.presentation->'social_channels','[]'::jsonb)=coalesce(v.presentation->'social_channels','[]'::jsonb))";
const updateTarget="c.id=v.id AND c.revision=$3::integer AND c.state<>'archived' AND "+ownerCheck;
const UPDATE_SQL=`WITH saved AS (
 UPDATE public.pack1_sponsorship_campaigns c
 SET ${fields.split(',').filter(x=>x!=='id').map(x=>x+'=v.'+x).join(',')},
     revision=c.revision+1,updated_at=now()
 FROM ${record}
 WHERE ${updateTarget} AND (${termsEditable} OR ${termsUnchanged})
 RETURNING c.*
), audit AS (
 INSERT INTO public.pack1_sponsorship_campaign_events(campaign_id,revision,action,owner_id)
 SELECT id,revision,'update',$2::uuid FROM saved
) SELECT to_jsonb(saved) AS campaign FROM saved
 UNION ALL
 SELECT NULL::jsonb AS campaign FROM public.pack1_sponsorship_campaigns c CROSS JOIN ${record}
 WHERE NOT EXISTS(SELECT 1 FROM saved) AND ${updateTarget}
   AND NOT ${termsEditable} AND NOT ${termsUnchanged}`;
const LIST_SQL=`SELECT to_jsonb(c) AS campaign FROM public.pack1_sponsorship_campaigns c
 WHERE EXISTS(SELECT 1 FROM public.pack1_admins WHERE auth_user_id=$1::uuid AND role='owner')
 ORDER BY updated_at DESC,id LIMIT $2::int OFFSET $3::int`;
const DETAIL_SQL=`SELECT to_jsonb(c) AS campaign FROM public.pack1_sponsorship_campaigns c
 WHERE c.id=$2::uuid AND EXISTS(SELECT 1 FROM public.pack1_admins WHERE auth_user_id=$1::uuid AND role='owner')`;
function plain(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function envelope(value,allowed){
  if(!plain(value)||Object.keys(value).some(key=>!allowed.includes(key)))fail('Invalid sponsorship request.');
}
function serialize(row,now){
  let raw=row?.campaign;
  if(typeof raw==='string')raw=JSON.parse(raw);
  if(!plain(raw))fail('Campaign data unavailable.',500,'campaign_data_unavailable');
  const input=Object.fromEntries(fields.split(',').map(field=>[field,raw[field]]));
  const campaign=normalizeCampaign(input);
  if(!Number.isSafeInteger(Number(raw.revision))||Number(raw.revision)<1)fail('Campaign revision unavailable.',500,'campaign_data_unavailable');
  return {...campaign,revision:Number(raw.revision),status:campaignStatus(campaign,now),
    terms_locked:campaign.state!=='draft' && Date.parse(campaign.starts_at)<=now,
    created_at:raw.created_at,updated_at:raw.updated_at,
    previews:campaign.inventory.map(slot=>previewCreative(campaign,slot))};
}
async function write(query,sql,params,now){
  let result;
  try{result=await query(sql,params);}
  catch(error){
    // PostgreSQL exclusion violation, not a check-then-write race. Do not
    // leak database errors, private campaign values, or query parameters.
    if((error?.pgCode||error?.code)==='23P01')fail('A selected placement is already booked for part of this period.',409,'sponsorship_overlap');
    throw error;
  }
  if(!result.rows.length)fail('Campaign could not be saved. Refresh and try again.',409,'sponsorship_revision_conflict');
  if(result.rows[0].campaign===null)fail('The booking has started. Copy it as a new draft to change the sponsor, dates, or placements.',409,'sponsorship_terms_locked');
  return {campaign:serialize(result.rows[0],now)};
}
export async function handleSponsorshipAdmin(request,query,readJson,ownerId,role,{clock=Date.now,newId=randomUUID}={}){
  if(role!=='owner'||typeof ownerId!=='string'||!UUID.test(ownerId))fail('Owner access required.',403,'OWNER_REQUIRED');
  const url=new URL(request.url),path=url.pathname,method=request.method,now=clock();
  if(path===BASE&&method==='GET'){
    const offset=url.searchParams.get('offset')||'0';
    if(!/^\d{1,5}$/.test(offset)||Number(offset)>50000)fail('Invalid campaign page.');
    const rows=(await query(LIST_SQL,[ownerId,101,Number(offset)])).rows;
    return {campaigns:rows.slice(0,100).map(row=>serialize(row,now)),next_offset:rows.length>100?Number(offset)+100:null};
  }
  if(path===BASE&&method==='POST'){
    const body=await readJson(request);envelope(body,['campaign']);
    if(!plain(body.campaign)||Object.hasOwn(body.campaign,'id'))fail('Invalid campaign details.');
    const c=normalizeCampaign({...body.campaign,id:newId()});
    // Draft first: creation never schedules inventory accidentally.
    if(c.state!=='draft')fail('Create a draft campaign before scheduling it.');
    return write(query,CREATE_SQL,[JSON.stringify(c),ownerId],now);
  }
  const reportId=path.startsWith(BASE+'/')&&path.endsWith('/report')?path.slice(BASE.length+1,-7):'';
  if(UUID.test(reportId)&&method==='GET'){
    const row=(await query(DETAIL_SQL,[ownerId,reportId])).rows[0];if(!row)fail('Campaign not found.',404,'campaign_not_found');
    const campaign=serialize(row,now);
    const [activity,social]=await Promise.all([sponsorshipReport(query,reportId,ownerId),campaignSocialReport(campaign,{now:new Date(now)})]);
    return {...activity,social,shareable:activity.shareable?{...activity.shareable,social:social.shareable}:null};
  }
  const id=path.startsWith(BASE+'/')?path.slice(BASE.length+1):'';
  if(UUID.test(id)&&method==='GET'){
    const row=(await query(DETAIL_SQL,[ownerId,id])).rows[0];
    if(!row)fail('Campaign not found.',404,'campaign_not_found');
    return {campaign:serialize(row,now)};
  }
  if(UUID.test(id)&&method==='POST'){
    const body=await readJson(request);envelope(body,['campaign','expected_revision']);
    if(!plain(body.campaign)||Object.hasOwn(body.campaign,'id')||!Number.isSafeInteger(body.expected_revision)||body.expected_revision<1||body.expected_revision>=2147483647)fail('Invalid campaign revision or details.');
    const c=normalizeCampaign({...body.campaign,id});
    return write(query,UPDATE_SQL,[JSON.stringify(c),ownerId,body.expected_revision],now);
  }
  fail('Not found.',404);
}

// Server-side statement templates for the private operator CLI. No additional
// HTTP route, alternate session type or change to the web dispatcher.
export const campaignStatements=Object.freeze({create:CREATE_SQL,update:UPDATE_SQL,read:DETAIL_SQL,list:LIST_SQL});
