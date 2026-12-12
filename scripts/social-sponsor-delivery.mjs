// Default-off social creative delivery. Public reporting is independent.
import {createHash} from 'node:crypto';
import {readSponsorshipRelease} from './sponsorship-release-control.mjs';
import {featureSocialSponsorRows} from './generate-featured-pick.mjs';
import {graphemes,BLUESKY_LIMIT} from './featured-debate.mjs';
import {sponsorSocialCredit} from '../worker/social-sponsorship-report.mjs';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CHANNELS=['bluesky','youtube'];
const safeName=value=>typeof value==='string'&&value.length>=1&&value.length<=80&&value.trim()===value&&!/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value);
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
 // non-secret ledger contains only this digest and the channel bitmask.
 const digest=createHash('sha256').update(JSON.stringify([r.id,Number(r.revision),credit,channels])).digest('hex');
 return Object.freeze({digest,channels:Object.freeze(channels),credit});
}
export async function readSocialSponsor({env=process.env,now=new Date(),fetcher=fetch,rowsFor=featureSocialSponsorRows,release=readSponsorshipRelease}={}){
 if(!socialSponsorshipRequested(env))return null;
 if(env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_REPOSITORY!=='killjoy00/mtg-ev-analyzer'||
    !(env.GITHUB_EVENT_NAME==='schedule'||env.MANUAL_LIVE==='true'))throw Error('Social sponsorship requires a live reviewed main trigger.');
 // The existing separately approved all-platforms release remains mandatory.
 if(release().delivery!=='1')throw Error('Social sponsorship delivery has not been authorized.');
 try{return selectSocialSponsor(await rowsFor(now.toISOString(),{apiKey:env.NEON_API_KEY,fetcher}),now);}
 catch{throw Error('Active social sponsorship could not be verified.');}
}
export const socialCreditFor=(sponsor,channel)=>sponsor?.channels.includes(channel)?sponsor.credit:null;
export function creditedQuestion(base,sponsor){
 const credit=socialCreditFor(sponsor,'bluesky');
 if(!credit)return base;
 const text=credit+'\n\n'+base;
 if(graphemes(text)>BLUESKY_LIMIT)throw Error('Sponsored Bluesky question exceeds the platform limit.');
 return text;
}
export function creditedYoutubeMetadata(metadata,sponsor){
 const credit=socialCreditFor(sponsor,'youtube');
 if(!credit)return metadata;
 const description=credit+'\n\n'+metadata.snippet.description;
 if(new TextEncoder().encode(description).length>5000)throw Error('Sponsored YouTube description exceeds the platform limit.');
 return {...metadata,snippet:{...metadata.snippet,description},paidProductPlacementDetails:{hasPaidProductPlacement:true}};
}
export function socialCreditMask(sponsor){
 return sponsor?(sponsor.channels.includes('bluesky')?'b':'')+(sponsor.channels.includes('youtube')?'y':''):'';
}
export function matchesQuestionCopy(actual,base,{sponsored=false}={}){
 if(!sponsored)return actual===base;
 if(typeof actual!=='string'||!actual.endsWith('\n\n'+base))return false;
 const credit=actual.slice(0,-(base.length+2));
 return credit.startsWith('Sponsored by ')&&safeName(credit.slice('Sponsored by '.length))&&graphemes(actual)<=BLUESKY_LIMIT;
}
