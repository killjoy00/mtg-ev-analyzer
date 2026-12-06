import test from 'node:test';
import assert from 'node:assert/strict';
import {planPlayerDaily,choosePlayerDaily,summarizePlayerDaily} from '../worker/player-daily-shadow.mjs';
const metadata=['fra','hob','msh','sos','tmt'].map((set_id,i)=>({set_id,set_name:set_id,release_date:'2026-0'+(9-i)+'-01',status:'Live',regular_run:true}));
const context={metadata,day:'2026-12-06'};
const slot={easy:'easy',hard:'hard','medium-normal':'normal','medium-split':'split'};
const candidate=(plan,set,round,kind,index)=>({env:plan.environment,set_id:set,round,slot:kind,
 puzzle_id:[set,round,kind,index].join(':'),source_draft_hash:[set,round,kind,index].join('-'),
 card:[set,round,index].join(':'),clear_easy:index===0,t:.45,s:.72,d:-30,sd:-8,ed:-30});
function fixtures(plan){return [...new Set(plan.sets)].flatMap(set=>plan.bands.flatMap((band,i)=>[0,1,2].map(j=>candidate(plan,set,i+1,slot[band],j))))}
test('200 deterministic plans preserve Daily composition, wider Hard placement, and set allocation',()=>{
 const hardRounds=new Set,splitCounts=new Set;
 for(let i=0;i<200;i++){
  const seed='plan-'+i,plan=planPlayerDaily({...context,seed,environment:'mixed'});
  assert.deepEqual(plan,planPlayerDaily({...context,seed,environment:'mixed'}));
  assert.equal(plan.bands.length,8);
  assert.equal(plan.bands.filter(b=>b==='easy').length,2);
  assert.equal(plan.bands.filter(b=>b==='hard').length,1);
  assert.ok(plan.bands.slice(5).every(b=>b!=='easy'));
  assert.ok(plan.bands.indexOf('hard')>=1);
  hardRounds.add(plan.bands.indexOf('hard')+1);
  splitCounts.add(plan.bands.filter(b=>b==='medium-split').length);
  assert.deepEqual(plan.sets.slice(0,2),['fra','fra']);
  assert.ok(plan.sets.slice(2,6).every(s=>['hob','msh','sos'].includes(s)));
 }
 assert.equal(hardRounds.size,7);assert.equal(splitCounts.size,2);
});
test('three environments select exact plans with distinct sources and no identifiers in report',()=>{
 const used=new Set;
 for(const environment of ['mixed','latest','powered-cube']){
  const plan=planPlayerDaily({...context,seed:'fixture:'+environment,environment}),rows=fixtures(plan);
  const selected=choosePlayerDaily(plan,rows,{excludeSources:used});
  assert.equal(selected.length,8);
  assert.deepEqual(selected.map(r=>r.set_id).sort(),[...plan.sets].sort());
  assert.deepEqual(selected.map(r=>r.slot),plan.bands.map(b=>slot[b]));
  assert.equal(new Set(selected.map(r=>r.source_draft_hash)).size,8);
  for(const r of selected){assert.ok(!used.has(r.source_draft_hash));used.add(r.source_draft_hash);}
  const report=summarizePlayerDaily(plan,selected);
  assert.equal(report.fallbacks,0);assert.equal(report.uniqueSources,8);
  assert.ok(!JSON.stringify(report).includes('source_draft_hash'));assert.ok(!JSON.stringify(report).includes('puzzle_id'));
 }
 assert.equal(used.size,24);
});
test('source, decision and easy-answer protections are enforced',()=>{
 const plan=planPlayerDaily({...context,seed:'repeat',environment:'latest'}),rows=fixtures(plan);
 const round=plan.bands.indexOf('easy')+1;
 const easy=rows.filter(r=>r.round===round);
 easy[0].ed=-5;easy[1].clear_easy=true;easy[2].clear_easy=false;
 const excluded=rows.find(r=>r.round!==round);
 const selected=choosePlayerDaily(plan,rows,{excludeSources:[excluded.source_draft_hash]});
 assert.equal(selected[round-1].puzzle_id,easy[1].puzzle_id);
 assert.ok(!selected.some(r=>r.source_draft_hash===excluded.source_draft_hash));
 const d=rows.find(r=>r.round!==round&&r.source_draft_hash!==excluded.source_draft_hash);
 const rerun=choosePlayerDaily(plan,rows,{excludeSources:[excluded.source_draft_hash],excludeDecisions:[d.source_draft_hash+':'+d.round]});
 assert.ok(!rerun.some(r=>r.puzzle_id===d.puzzle_id));
});
test('missing Hard fails closed rather than weakening the mix',()=>{
 const plan=planPlayerDaily({...context,seed:'no-hard',environment:'latest'});
 assert.throws(()=>choosePlayerDaily(plan,fixtures(plan).filter(r=>r.slot!=='hard')),/complete Daily|eligible candidate/);
});
