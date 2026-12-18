import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {publishPilot} from '../scripts/shorts-v2/buffer-tiktok-publish-pilot.mjs';
import {caption} from '../scripts/shorts-v2/buffer-tiktok-pilot.mjs';
const clip=Buffer.from('pilot fixture');
const digest=createHash('sha256').update(clip).digest('hex');
const link='https://www.tiktok.com/@pack.one46/video/12345';
const asset='https://buffer-media-uploads.s3.amazonaws.com/org/asset';
function simulate({sent=false,altered=false,wrongLabel=false}={}){
 let changed=sent; const steps=[];
 const post=()=>({id:'draft-1',text:caption,channelId:'channel',status:changed?'sent':'draft',externalLink:changed?link:null,schedulingType:'automatic',assets:[{id:'asset',type:'video',source:asset}],metadata:{__typename:'TiktokPostMetadata',isAiGenerated:!wrongLabel,isBrandOrganic:true,isBrandedContent:false}});
 const network=async(url,req)=>{
   if(url===asset){ steps.push('compare');assert(!req.headers);return new Response(altered?Buffer.from('different'):clip); }
   assert.equal(url,'https://api.buffer.com');
   const {query,variables}=JSON.parse(req.body);
   const name=query.split(/[ (]/)[1];steps.push(name);
   if(name==='PilotAccount')return Response.json({data:{account:{organizations:[{id:'org'}]}}});
   if(name==='PilotChannels')return Response.json({data:{channels:[{id:'channel',name:'@pack.one46',service:'tiktok',isLocked:false,isDisconnected:false}]}});
   if(name==='PilotPosts')return Response.json({data:{posts:{edges:[{node:post()}],pageInfo:{hasNextPage:false}}}});
   assert.equal(name,'PilotPublish');
   assert.deepEqual(variables.input,{id:'draft-1',mode:'shareNow',saveToDraft:false,schedulingType:'automatic'});
   assert(!changed);
   changed=true;
   return Response.json({data:{editPost:{__typename:'PostActionSuccess',post:post()}}});
 };
 return {network,steps};
}
test('releases only the existing byte-identical draft once and confirms its public link',async()=>{
 const {network,steps}=simulate();
 assert.equal(await publishPilot('fixture',{network,digest}),link);
 assert.deepEqual(steps,['PilotAccount','PilotChannels','PilotPosts','compare','PilotPublish','PilotPosts']);
});
test('does not mutate for a mismatch or missing disclosure',async()=>{
 const bad=simulate({altered:true});
 await assert.rejects(publishPilot('fixture',{network:bad.network,digest}),/does not match/);
 assert(!bad.steps.includes('PilotPublish'));
 const label=simulate({wrongLabel:true});
 await assert.rejects(publishPilot('fixture',{network:label.network,digest}),/disclosure/);
 assert(!label.steps.includes('PilotPublish'));
});
test('a confirmed sent post is never submitted again',async()=>{
 const {network,steps}=simulate({sent:true});
 assert.equal(await publishPilot('fixture',{network,digest}),link);
 assert(!steps.includes('PilotPublish'));
});
test('read-only mode cannot release an existing draft',async()=>{
 const {network,steps}=simulate();
 await assert.rejects(publishPilot('fixture',{network,digest,verifyOnly:true}),/still a draft/);
 assert(!steps.includes('PilotPublish'));
 assert(!steps.includes('compare'));
});
