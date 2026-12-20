import {randomUUID} from 'node:crypto';
import {accountIdentity} from './account-identity.mjs';
import {membershipAdvertisingSnapshot} from './patreon.mjs';
import {consumePlayerLimit} from './request-limits.mjs';
import {trustedAttribution} from './platform-attribution.mjs';
import {INVENTORY,ALL_INVENTORY,PRESENTING_LAYOUT,PRESENTING_HOME,LEADERBOARD,selectSponsorCreatives} from './sponsorship-policy.mjs';
const BASE='/v1/sponsorships';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PLATFORMS=['web','ios','android','native_unknown','unknown'];
const KINDS=Object.freeze({rendered:'sponsor_rendered',viewable:'sponsor_viewable',click:'sponsor_click'});
const FIELDS=['id','state','sponsor','message','cta','destination','logo_path','starts_at','ends_at','inventory','price_cents','presentation'];
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status});};
const parse=v=>typeof v==='string'?JSON.parse(v):v;
const truth=v=>v===true||v==='t'||v==='true';
const QA_SQL="NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false) AND NOT EXISTS(SELECT 1 FROM draft_run_sessions s WHERE s.player_id=p.id AND s.measurement_qa) AND NOT EXISTS(SELECT 1 FROM account_links l JOIN pack1_admins a ON a.auth_user_id=l.auth_user_id WHERE l.player_id=p.id)";
export function sponsorshipPlatform(request,env=process.env){
  if(!trustedAttribution(request,env))return 'unknown';
  const value=request.headers.get('x-pack1-sponsor-platform');
  return PLATFORMS.includes(value)?value:'unknown';
}
export function sponsorshipMode(env=process.env){
  const flag=env.PACK1_SPONSORSHIP_DELIVERY_ENABLED;
  return flag==='1'?'all-platforms':flag==='web-only'?'web-only':'off';
}
export function adsEligible(membership){
  return membership?.ads_allowed===true&&membership.ad_free===false&&
    Array.isArray(membership.account_capabilities)&&!membership.account_capabilities.some(c=>c==='unlimited_cube_practice'||c==='custom_corpus');
}
// Use the exact membership result already evaluated for the actual placement.
// Classification is descriptive; adsEligible remains the serving authority.
export function sponsorshipPlacementState(membership){
  if(adsEligible(membership))return 'eligible';
  if(membership?.ad_free===true||membership?.google_play_subscription_active===true||
    (Array.isArray(membership?.account_capabilities)&&['custom_corpus','unlimited_cube_practice'].every(c=>membership.account_capabilities.includes(c))))return 'ad_free';
  return membership&&typeof membership.ads_allowed==='boolean'&&typeof membership.ad_free==='boolean'&&
    Array.isArray(membership.account_capabilities)?'blocked':'unknown';
}
async function eligibility(request,query,player,options){
  const owner=await player(request,true,{readOnly:request.method==='GET'});
  const account=await accountIdentity(request,query,owner);
  const hasAccountHint=request.headers.has('x-pack1-mobile-account')||request.headers.has('x-pack1-auth-session')||
    /(?:^|;\s*)__Host-pack1_account=/.test(request.headers.get('cookie')||'');
  if(!account&&hasAccountHint)return null;
  const membership=account?await options.membership(query,account.auth_user_id):null;
  const allowed=!account||adsEligible(membership);
  if(!allowed&&request.method!=='GET')return null;
  const row=(await query("SELECT "+QA_SQL+" AS eligible FROM players p WHERE id=$1::uuid",[owner])).rows[0];
  return truth(row?.eligible)?{owner,allowed,state:account?sponsorshipPlacementState(membership):'eligible'}:null;
}
function requestSlots(url,{allowVisit=false}={}){
  const keys=[...url.searchParams.keys()];
  const allowed=allowVisit?['surface','run_id','layout','visit']:['surface','run_id','layout'];
  if(keys.some(k=>!allowed.includes(k))||new Set(keys).size!==keys.length)fail('Invalid sponsorship surface.');
  const surface=url.searchParams.get('surface'),run=url.searchParams.get('run_id'),layout=url.searchParams.get('layout'),visit=allowVisit?url.searchParams.get('visit'):null;
  if(layout!==null&&layout!==PRESENTING_LAYOUT)fail('Invalid sponsorship layout.');
  if(visit!==null&&!UUID.test(visit))fail('Invalid observation.');
  const presenting=layout===PRESENTING_LAYOUT;
  if(surface==='home'&&!run)return {surface,run:null,presenting,visit};
  if(surface==='leaderboard'&&!run&&presenting)return {surface,run:null,presenting,visit};
  if(surface==='result'&&UUID.test(run||''))return {surface,run,presenting,visit};
  fail('Invalid sponsorship surface.');
}
async function allowedSlots(query,owner,scope){
  if(scope.surface==='home')return [...INVENTORY.filter(s=>s==='home_banner'||s.startsWith('format_home:')),...(scope.presenting?[PRESENTING_HOME]:[])];
  if(scope.surface==='leaderboard')return [LEADERBOARD];
  const row=(await query("SELECT environment FROM draft_run_sessions WHERE id=$1::uuid AND player_id=$2::uuid AND day IS NOT NULL AND challenge_id IS NULL AND creator_challenge_id IS NULL AND score IS NOT NULL AND jsonb_array_length(answers)=jsonb_array_length(puzzle_ids) AND NOT measurement_qa",[scope.run,owner])).rows[0];
  return row&&INVENTORY.includes('daily_result:'+row.environment)?['daily_result:'+row.environment]:[];
}
const ACTIVE_SQL="SELECT to_jsonb(c) AS campaign FROM public.pack1_sponsorship_campaigns c WHERE state='scheduled' AND starts_at<=now() AND ends_at>now() AND inventory && ARRAY(SELECT jsonb_array_elements_text($1::jsonb)) ORDER BY id LIMIT 10";
// Keep issuance on the verified revision if an Admin edit races the campaign start.
const ISSUE_SQL="WITH requested AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS r(campaign_id uuid,revision int,placement text,view_id uuid,platform text)), issued AS (INSERT INTO analytics_events(player_id,event_name,event_props) SELECT $1::uuid,'sponsor_eligible',jsonb_build_object('campaign_id',r.campaign_id::text,'revision',r.revision,'placement',r.placement,'view_id',r.view_id::text,'platform',r.platform) FROM requested r JOIN public.pack1_sponsorship_campaigns c ON c.id=r.campaign_id AND c.revision=r.revision AND r.placement=ANY(c.inventory) WHERE c.state='scheduled' AND c.starts_at<=now() AND c.ends_at>now() FOR SHARE OF c ON CONFLICT DO NOTHING RETURNING event_props->>'view_id' view_id) SELECT view_id FROM issued";
const RECORD_SQL="WITH issued AS (SELECT e.event_props FROM analytics_events e JOIN public.pack1_sponsorship_campaigns c ON c.id::text=e.event_props->>'campaign_id' AND c.revision::text=e.event_props->>'revision' AND (e.event_props->>'placement')=ANY(c.inventory) WHERE e.player_id=$1::uuid AND e.event_name='sponsor_eligible' AND (NOT $4::boolean OR e.event_props->>'platform'='web') AND e.event_props->>'view_id'=$2 AND e.created_at>=now()-interval '5 minutes' AND c.state='scheduled' AND c.starts_at<=now() AND c.ends_at>now() LIMIT 1), accepted AS (INSERT INTO analytics_events(player_id,event_name,event_props) SELECT $1::uuid,$3,issued.event_props FROM issued WHERE ($3='sponsor_rendered' OR EXISTS(SELECT 1 FROM analytics_events e WHERE e.player_id=$1::uuid AND e.event_name='sponsor_rendered' AND e.event_props->>'view_id'=$2)) ON CONFLICT DO NOTHING RETURNING id) SELECT EXISTS(SELECT 1 FROM accepted) recorded";
export async function handleSponsorshipServing(request,{query,player,readJson,env=process.env,clock=Date.now,membership=membershipAdvertisingSnapshot,uuid=randomUUID,limit=consumePlayerLimit}){
  const url=new URL(request.url),method=request.method;
  // A measurement request can never select, issue or acknowledge a creative.
  const passive=method==='GET'&&url.pathname===BASE&&url.searchParams.has('observe');
  const empty={enabled:false,creatives:{}};
  if(passive){
    if(env.PACK1_INVENTORY_DISABLED==='1')return empty;
    const visit=url.searchParams.get('observe'), visible=url.searchParams.get('visible');
    if(!UUID.test(visit)||url.searchParams.getAll('observe').length!==1||url.searchParams.getAll('visible').length>1||url.searchParams.has('visit'))fail('Invalid observation.');
    url.searchParams.delete('observe');url.searchParams.delete('visible');
    const scope=requestSlots(url);
    const check=await eligibility(request,query,player,{membership});
    if(!check)return empty;
    await limit(query,check.owner,'sponsor_observe',{limit:60,seconds:60});
    const slots=await allowedSlots(query,check.owner,scope);
    const selected=visible===null?slots:[...new Set(visible.split(','))];
    if(!selected.length||selected.some(x=>!slots.includes(x))||(visible!==null&&!check.allowed))return empty;
    await query(`INSERT INTO analytics_events(player_id,event_name,event_props)
      SELECT $1::uuid,'sponsor_placement_checked',jsonb_build_object('placement',slot,'platform',$3::text,
        'eligibility',$4::text,'visit',$5::text,'observation',$6::text)
      FROM jsonb_array_elements_text($2::jsonb) AS slots(slot)`,
      [check.owner,JSON.stringify(selected),sponsorshipPlatform(request,env),check.state,visit,visible===null?'visit':'visible']);
    return empty;
  }
  // Only gateway-proven browser traffic may request creative or report events
  // during an independent web release. Unknown and direct requests fail closed.
  const mode=sponsorshipMode(env);
  if(mode==='off'||(mode==='web-only'&&sponsorshipPlatform(request,env)!=='web'))return empty;
  if(!((url.pathname===BASE&&method==='GET')||(url.pathname===BASE+'/event'&&method==='POST')))fail('Not found.',404);
  const decision=await eligibility(request,query,player,{membership});
  if(!decision)return {enabled:true,creatives:{},recorded:false};
  const {owner,allowed,state}=decision;
  if(method==='GET'){
    const scope=requestSlots(url,{allowVisit:true}),slots=await allowedSlots(query,owner,scope);
    if(!slots.length)return {enabled:true,creatives:{}};
    await limit(query,owner,'sponsor_delivery',{limit:30,seconds:60});
    // Only the existing, authenticated ad-placement request measures this
    // outcome. No lifecycle lookup, client event, new identity, or campaign
    // required. A failed optional measurement never authorizes an ad or
    // interferes with gameplay/creative selection.
    const platform=sponsorshipPlatform(request,env);
    try {
      if(scope.visit&&env.PACK1_INVENTORY_DISABLED!=='1'){
        await query("INSERT INTO analytics_events(player_id,event_name,event_props) SELECT $1::uuid,'sponsor_placement_checked',jsonb_build_object('placement',slot,'platform',$3::text,'eligibility',$4::text,'visit',$5::text,'observation','visit') FROM jsonb_array_elements_text($2::jsonb) AS slots(slot)",
          [owner,JSON.stringify(slots),platform,state,scope.visit]);
      }else{
        await query("INSERT INTO analytics_events(player_id,event_name,event_props) SELECT $1::uuid,'sponsor_placement_checked',jsonb_build_object('placement',slot,'platform',$3::text,'eligibility',$4::text) FROM jsonb_array_elements_text($2::jsonb) AS slots(slot)",
          [owner,JSON.stringify(slots),platform,state]);
      }
    } catch { console.warn('Sponsorship placement measurement unavailable'); }
    if(!allowed)return {enabled:true,creatives:{},recorded:false};
    // Check all reservations for the exclusive layout, not just the requested surface.
    const rows=(await query(ACTIVE_SQL,[JSON.stringify(scope.presenting?ALL_INVENTORY:slots)])).rows.map(row=>parse(row.campaign));
    const campaigns=rows.map(row=>Object.fromEntries(FIELDS.map(k=>[k,row[k]])));
    const now=clock(),selected=selectSponsorCreatives(campaigns,{enabled:true,adsAllowed:true,now,presenting:scope.presenting});
    const result={},issuances=[];
    for(const slot of slots){
      const creative=selected[slot];if(!creative)continue;
      const row=rows.find(c=>c.id===creative.campaign_id);
      if(!Number.isSafeInteger(Number(row.revision))||Number(row.revision)<1)continue;
      const view_id=uuid(),expires_at=new Date(Math.min(now+300000,Date.parse(row.ends_at))).toISOString();
      issuances.push({campaign_id:creative.campaign_id,revision:Number(row.revision),placement:slot,view_id,platform});
      result[slot]={...creative,view_id,expires_at};
    }
    if(!issuances.length)return {enabled:true,creatives:{}};
    const issued=new Set((await query(ISSUE_SQL,[owner,JSON.stringify(issuances)])).rows.map(row=>row.view_id));
    const creatives=Object.fromEntries(Object.entries(result).filter(([,c])=>issued.has(c.view_id)));
    if(scope.surface==='home'&&scope.presenting&&(!creatives[PRESENTING_HOME]||!creatives.home_banner||creatives[PRESENTING_HOME].campaign_id!==creatives.home_banner.campaign_id)){
      delete creatives[PRESENTING_HOME];
      if(creatives.home_banner)delete creatives.home_banner.presentation;
    }
    return {enabled:true,creatives};
  }
  if(!allowed)return {enabled:true,creatives:{},recorded:false};
  const data=await readJson(request);
  if(!data||Object.keys(data).some(k=>!['view_id','kind'].includes(k))||!UUID.test(data.view_id||'')||!Object.hasOwn(KINDS,data.kind))fail('Invalid sponsorship event.');
  await limit(query,owner,'sponsor_event',{limit:120,seconds:60});
  const row=(await query(RECORD_SQL,[owner,data.view_id,KINDS[data.kind],mode==='web-only'])).rows[0];
  return {enabled:true,recorded:truth(row?.recorded)};
}
