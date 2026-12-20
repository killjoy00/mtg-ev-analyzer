// Default-off social creative delivery. Public reporting is independent.
import {createHash} from 'node:crypto';
import {readFileSync,appendFileSync} from 'node:fs';
import {featureSocialSponsorRows} from './generate-featured-pick.mjs';
import {graphemes,BLUESKY_LIMIT} from './featured-debate.mjs';
import {sponsorSocialCredit} from '../worker/social-sponsorship-report.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CHANNELS=['bluesky','youtube'];
const safeName=value=>typeof value==='string'&&value.length>=1&&value.length<=80&&value.trim()===value&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value);
// A separate reviewed social release when the existing repository variable
// is unset. Explicit operator settings (including an emergency stop) win.
export function socialReleaseSetting(value,override){
 if(override)return override==='true';
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid social release setting.');
 if(value.enabled===false&&Object.keys(value).length===1)return false;
 if(value.enabled===true&&Object.keys(value).sort().join(',')==='approval,enabled'&&
    typeof value.approval==='string'&&value.approval.trim()&&value.approval.length<=300)return true;
 throw Error('Social delivery requires separate owner approval.');
}
// Both publishers resolve the same reviewed setting before choosing a channel.
// The public workflow receives only a boolean, never a booking or sponsor name.
export function configureSocialDelivery(env=process.env){
 const value=JSON.parse(readFileSync('.github/social-sponsorship.json','utf8'));
 const enabled=socialReleaseSetting(value,env.PACKONE_SOCIAL_SPONSORSHIP_ENABLED);
 appendFileSync(env.GITHUB_OUTPUT,'enabled='+enabled+'\n');
 appendFileSync(env.GITHUB_ENV,'PACKONE_SOCIAL_SPONSORSHIP_ENABLED='+enabled+'\n');
}
export function socialSponsorshipRequested(env=process.env){
 return env.PACKONE_SOCIAL_SPONSORSHIP_ENABLED==='true';
}
export function selectSocialSponsor(rows,now=new Date()){
 if(!Array.isArray(rows)||rows.length>1)throw Error('Ambiguous social sponsorship reservation.');
 if(!rows.length)return null;
 const r=rows[0],at=now.getTime();
 if(!UUID.test(r.id||'')||!Number.isSafeInteger(Number(r.revision))||Number(r.revision)<1||
    !safeName(r.sponsor)||!Number.isFinite(at)||!(Date.parse(r.starts_at)<=at&&at<Date.parse(r.ends_at))||
    !Array.isArray(r.channels)||!r.channels.length||new Set(r.channels).size!==r.channels.length||
    r.channels.some(c=>!CHANNELS.includes(c)))throw Error('Invalid active social sponsorship reservation.');
 const channels=CHANNELS.filter(c=>r.channels.includes(c));
 const credit=sponsorSocialCredit(r.sponsor);
 // Bind retries to the same private campaign revision and scope. The
 // non-secret ledger contains only a combined publication digest.
 const digest=createHash('sha256').update(JSON.stringify([r.id,Number(r.revision),credit,channels])).digest('hex');
 return Object.freeze({digest,channels:Object.freeze(channels),credit});
}
export async function readSocialSponsor({env=process.env,now=new Date(),fetcher=fetch,rowsFor=featureSocialSponsorRows}={}){
 if(!socialSponsorshipRequested(env))return null;
 if(env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_REPOSITORY!=='killjoy00/mtg-ev-analyzer'||
    !(env.GITHUB_EVENT_NAME==='schedule'||env.MANUAL_LIVE==='true'))throw Error('Social sponsorship requires a live reviewed main trigger.');
 // Social approval and the current channel reservation are independent of website and app delivery.
 try{return selectSocialSponsor(await rowsFor(now.toISOString(),{apiKey:env.NEON_API_KEY,fetcher}),now);}
 catch{throw Error('Active social sponsorship could not be verified.');}
}
export const socialCreditFor=(sponsor,channel)=>sponsor?.channels.includes(channel)?sponsor.credit:null;
export function creditedQuestion(plan,sponsor){
 const credit=socialCreditFor(sponsor,'bluesky');
 if(!credit)return plan.morning;
 // The exact choices and context are retained in the question image and
 // accessible alt text. Keep the editorial hook, question, and reveal cue
 // in copy even when the sponsorship disclosure requires a shorter variant.
 const variants=[plan.morning,
  [plan.where,plan.headline+' '+plan.question,'What are you taking, and why? Results later today.','#MTG #MTGDraft'].join('\n\n'),
  [plan.where,plan.question,'Results later today.','#MTG #MTGDraft'].join('\n\n')];
 const text=variants.map(base=>credit+'\n\n'+base).find(s=>graphemes(s)<=BLUESKY_LIMIT);
 if(!text)throw Error('Sponsored Bluesky question exceeds the platform limit.');
 return text;
}
export function creditedYoutubeMetadata(metadata,sponsor){
 const credit=socialCreditFor(sponsor,'youtube');
 if(!credit)return metadata;
 const description=credit+'\n\n'+metadata.snippet.description;
 if(new TextEncoder().encode(description).length>5000)throw Error('Sponsored YouTube description exceeds the platform limit.');
 return {...metadata,snippet:{...metadata.snippet,description},paidProductPlacementDetails:{hasPaidProductPlacement:true}};
}
export function matchesQuestionCopy(actual,plan,{sponsored=false}={}){
 if(!sponsored)return actual===plan.morning;
 if(typeof actual!=='string')return false;
 const credit=actual.split('\n\n')[0];
 if(!credit.startsWith('Sponsored by ')||!safeName(credit.slice('Sponsored by '.length)))return false;
 try{return actual===creditedQuestion(plan,{channels:['bluesky'],credit});}catch{return false;}
}
