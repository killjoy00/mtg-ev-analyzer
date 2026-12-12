import test from 'node:test';
import assert from 'node:assert/strict';
import {gatewayLatency,latencyHealth} from '../scripts/gateway-latency.mjs';
import {evaluate,parseGatewayEvent} from '../scripts/launch-alert.mjs';
import {readLatency} from '../scripts/private-gateway-latency.mjs';

const events=(route,count,duration_ms,sample_rate)=>Array.from({length:count},(_,i)=>({
  id:route+'-'+duration_ms+'-'+i,route,duration_ms,sample_rate,status:200,tail_sampling_version:1,
}));
test('inverse sampling weights fast requests and separates Admin from gameplay',()=>{
  const fast=events('draft_pick',90,132,.1),slow=events('draft_read',10,8450,1);
  const data=[...fast,...slow,...slow,...events('admin_report',100,6001,1),...events('other',100,9200,1)];
  const result=gatewayLatency(data);
  assert.deepEqual(result,{gameplay:{p95_ms:132,p99_ms:8450},admin:{p95_ms:6001,p99_ms:6001}});
  const published=evaluate(data,{}).latency_health;
  assert.deepEqual(published,{gameplay:{p95:'within_threshold',p99:'slow'},admin:{p95:'slow',p99:'slow'}});
  assert.doesNotMatch(JSON.stringify(published),/8450|6001|132|draft_pick/);
});
test('small samples and preflights cannot imply healthy latency',()=>{
  const preflight=parseGatewayEvent({$metadata:{id:'local'},source:{event:'gateway_request',method:'OPTIONS',...events('admin_report',1,200,.1)[0]}});
  assert.equal(preflight.preflight,true);
  const data=[preflight,...events('admin_users',19,200,.1),...events('player_session',20,411,.1)];
  assert.deepEqual(latencyHealth(data,5000),{admin:{p95:'insufficient',p99:'insufficient'},gameplay:{p95:'within_threshold',p99:'insufficient'}});
});
test('private percentiles cannot be printed by CI or requested without credentials',async()=>{
  for(const env of [{},{CI:'true',CLOUDFLARE_EDGE_TOKEN:'fixture'},{GITHUB_ACTIONS:'true',CLOUDFLARE_EDGE_TOKEN:'fixture'}])
    await assert.rejects(readLatency({env}),/private operator/);
});
