import test from 'node:test';
import assert from 'node:assert/strict';
import {planCampaign,campaignStatement,readStatement} from '../scripts/sponsorship-agent.mjs';
const draft={operation:'create',campaign:{state:'draft',sponsor:"Fixture's $2 cards",message:'',cta:'Visit store',
  destination:'https://example.com/',logo_path:'/assets/sponsors/example.png',
  starts_at:'2030-01-01T08:00:00Z',ends_at:'2030-01-31T08:00:00Z',inventory:['home_banner'],price_cents:5000}};
test('operator requires reviewed normalized draft and stable campaign ID',()=>{
 const p=planCampaign(draft);
 const input={...draft,id:p.id};
 const sql=campaignStatement(input,p.confirmation);
 assert.match(sql,/current_user='pack1_owner'/);
 assert.match(sql,/current_database\(\)='pack1'/);
 assert.match(sql,/count\(\*\)=1/);
 assert.match(sql,/pack1_sponsorship_campaign_events/);
 assert.match(sql,/ON CONFLICT \(id\) DO NOTHING/);
 assert.doesNotMatch(sql,/Fixture|example\.com|\$[123]/);
 assert.throws(()=>campaignStatement({...input,campaign:{...draft.campaign,price_cents:1}},p.confirmation));
 assert.throws(()=>planCampaign({...input,campaign:{...draft.campaign,state:'scheduled'}}));
 assert.throws(()=>planCampaign({...input,owner:'arbitrary'}));
 assert.throws(()=>planCampaign({...input,id:'invalid'}));
});
test('operator scheduling uses the existing revision, archive and locked-term checks',()=>{
 const id=planCampaign(draft).id;
 for(const [operation,state] of [['schedule','scheduled'],['update','draft'],['pause','paused'],['archive','archived']]){
  const input={operation,id,campaign:{...draft.campaign,state},expected_revision:4};
  const p=planCampaign(input),sql=campaignStatement(input,p.confirmation);
  assert.match(sql,/c.revision=4::integer/);
  assert.match(sql,/c.state<>'archived'/);
  assert.match(sql,/c.starts_at>clock_timestamp/);
  assert.throws(()=>planCampaign({...input,expected_revision:0}));
  assert.throws(()=>campaignStatement({...input,expected_revision:5},p.confirmation));
 }
});
test('operator read modes cannot target other tables or accept SQL expressions',()=>{
 const id=planCampaign(draft).id;
 for(const mode of ['preflight','read','list','report']){
  const sql=readStatement(mode,mode==='list'?0:id);
  assert.match(sql,/role='owner'/);
  assert.doesNotMatch(sql,/\$[123]|DELETE FROM|UPDATE public|INSERT INTO/);
 }
 assert.throws(()=>readStatement('list','2.5'));
 assert.throws(()=>readStatement('report',id+"'"));
 assert.throws(()=>readStatement('delete',id));
});
