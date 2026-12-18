import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { caption, draftPilot } from '../scripts/shorts-v2/buffer-tiktok-pilot.mjs';
const video = Buffer.from('source fixture');
const expectedDigest = createHash('sha256').update(video).digest('hex');
const existing = { text: caption, status:'draft', channelId: 'channel', assets:[{id:'asset',type:'video'}], metadata:{__typename:'TiktokPostMetadata',isAiGenerated:true,isBrandOrganic:true,isBrandedContent:false} };
function server({ duplicate = undefined, wrong = false, wrongStatus = false, failUpload = false } = {}) {
  const calls=[];
  const network = async (url, req) => {
    assert.equal(req.redirect,'error');
    assert.equal(req.headers.Authorization,'Bearer fixture');
    if (url === 'https://uploads.buffer.com/uploads') {
      calls.push('upload');
      assert.deepEqual(req.body,video);
      return Response.json({id:'asset',type:'video',status:'ready'},{status:failUpload?403:201});
    }
    assert.equal(url,'https://api.buffer.com');
    const {query,variables}=JSON.parse(req.body);
    const name=query.split(/[ (]/)[1];
    calls.push(name);
    if(name==='PilotAccount')return Response.json({data:{account:{organizations:[{id:'org'}]}}});
    if(name==='PilotChannels')return Response.json({data:{channels:[{id:'channel',name:wrong?'other':'@pack.one46',service:'tiktok',isDisconnected:false,isLocked:false}]}});
    if(name==='PilotPosts')return Response.json({data:{posts:{edges:duplicate?[{node:duplicate}]:[],pageInfo:{hasNextPage:false}}}});
    if(name==='PilotAsset')return Response.json({data:{assets:{edges:[{node:{id:'asset',type:'video',status:'ready',mimeType:'video/mp4'}}]}}});
    assert.equal(name,'PilotDraft');
    assert.equal(variables.input.saveToDraft,true);
    assert.equal(variables.input.schedulingType,'automatic');
    assert.equal(variables.input.dueAt,undefined);
    assert.equal(variables.input.needsApproval,false);
    assert.deepEqual(variables.input.metadata.tiktok,{isAiGenerated:true,isBrandOrganic:true,isBrandedContent:false});
    return Response.json({data:{createPost:{__typename:'PostActionSuccess',post:{...existing,status:wrongStatus?'scheduled':'draft'}}}});
  };
  return { network, calls };
}
test('runs upload, readback and draft-only mutation for exact target',async()=>{
  const { network,calls }=server();
  assert.match(await draftPilot(video,'fixture',{network,expectedDigest}),/Nothing published/);
  assert.deepEqual(calls,['PilotAccount','PilotChannels','PilotPosts','upload','PilotAsset','PilotDraft']);
});
test('repeat confirms an existing draft without uploading again',async()=>{
  const {network,calls}=server({duplicate:existing});
  assert.match(await draftPilot(video,'fixture',{network,expectedDigest}),/no duplicate/);
  assert(!calls.includes('upload'));
});
test('wrong channel and corrupted source stop before mutation',async()=>{
  const {network,calls}=server({wrong:true});
  await assert.rejects(draftPilot(video,'fixture',{network}),/integrity/);
  assert.equal(calls.length,0);
  await assert.rejects(draftPilot(video,'fixture',{network,expectedDigest}),/active Pack One/);
  assert(!calls.includes('upload'));
});
test('does not claim success for scheduled readback or missing asset permission',async()=>{
  let {network}=server({wrongStatus:true});
  await assert.rejects(draftPilot(video,'fixture',{network,expectedDigest}),/did not confirm/);
  const missing=server({failUpload:true});
  await assert.rejects(draftPilot(video,'fixture',{network:missing.network,expectedDigest}),/HTTP 403/);
  assert(!missing.calls.includes('PilotDraft'));
});
