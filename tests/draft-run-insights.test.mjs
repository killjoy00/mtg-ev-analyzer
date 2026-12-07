import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DRAFT_RUN_CORPUS_VERSION} from '../draft-run.mjs';
import {
  INSIGHTS_SQL, INSIGHTS_PREVIEW_SQL, INSIGHTS_SESSION_LIMIT, aggregateDraftRunInsights, validateInsightsFilters, loadDraftRunInsights,
} from '../worker/draft-run-insights.mjs';

const now=new Date('2026-12-25T12:00:00Z');
function row(n,{environment='mixed',score=72,pick=1,band='medium',time,puzzle,match=false}={}) {
  return {
    session_id:'session-'+Math.floor(n/8),puzzle_id:puzzle||'puzzle-'+environment+'-'+n,
    environment,pick_number:pick,score,trophy_match:match,
    answered_at:time||new Date(Date.UTC(2026,8,1)+n*86400000).toISOString(),
    difficulty_band:band,scoring_version:'trophy-consensus-v3-linear-v2',
    selection_version:'eight-pick-v4',corpus_version:DRAFT_RUN_CORPUS_VERSION,
  };
}
const result=(rows,filters={})=>aggregateDraftRunInsights(rows,{now,...filters});

test('insights query is bounded, owner-scoped and selects only eight-pick original answers',()=>{
  assert.equal(INSIGHTS_SESSION_LIMIT,1000);
  for(const fragment of [
    /s\.player_id=\$1::uuid/,/NOT s\.measurement_qa/,/p\.display_name !~\*/,
    /jsonb_array_length\(s\.puzzle_ids\)=8/,
    /s\.selection_version IN \('eight-pick-v3','eight-pick-v4','eight-pick-player-v1'\)/,
    /ORDER BY s\.created_at DESC,s\.id DESC\s+LIMIT 1000/,
    /jsonb_array_elements\(s\.answers\) WITH ORDINALITY/,
    /o\.session_id=s\.id AND o\.round=picked\.ordinality::int AND o\.outcome='pick'/,
    /o\.answered_at/,/r\.difficulty_version=CASE WHEN s\.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s\.difficulty_version END/,/LIMIT 8000/,
  ])assert.match(INSIGHTS_SQL,fragment);
  assert.doesNotMatch(INSIGHTS_SQL,/UPDATE |DELETE |INSERT |TRUNCATE /i);
});

test('API rejects invalid filters before issuing any query and never accepts a client player ID',async()=>{
  for(const environment of ['all','cube','?','mixed OR 1=1']){
    assert.throws(()=>validateInsightsFilters({environment}),error=>error.status===400);
  }
  for(const period of ['year','10000d','tomorrow'])assert.throws(()=>validateInsightsFilters({period}),error=>error.status===400);
  let reads=0;
  await assert.rejects(()=>loadDraftRunInsights(async()=>{reads++;return {rows:[]};},'owner',{environment:'wrong'}),error=>error.status===400);
  assert.equal(reads,0);
  const owner='00000000-0000-4000-8000-000000000001';
  const response=await loadDraftRunInsights(async(sql,args)=>{
    assert.equal(sql,INSIGHTS_SQL);assert.deepEqual(args,[owner]);reads++;return {rows:[row(0)]};
  },owner,{environment:'mixed'});
  assert.equal(reads,1);
  assert.equal(response.eligible_decisions,1);
});

test('unlock at eight first-time picks, and group minimum is five with 0 score preserved',()=>{
  const picks=Array.from({length:8},(_,i)=>row(i,{score:i%2?100:0,pick: i<4?2:3,match:i%2!==0}));
  assert.equal(result(picks.slice(0,7)).unlocked,false);
  const full=result(picks);
  assert.equal(full.unlocked,true);
  assert.equal(full.eligible_decisions,8);
  assert.equal(full.pick_depth.length,2);
  assert.equal(full.pick_depth[0].count,4);
  assert.equal(full.pick_depth[0].average_score,null);
  assert.equal(full.pick_depth[1].average_score,null);
  assert.equal(full.formats.find(f=>f.environment==='mixed').average_score,50);
  assert.equal(full.formats.find(f=>f.environment==='mixed').trophy_match_pct,50);
  const five=result(picks.slice(0,5));
  assert.equal(five.pick_depth.find(p=>p.pick_number===2).count,4);
  assert.equal(result(Array.from({length:5},(_,i)=>row(i,{pick:2,score:20}))).pick_depth[0].average_score,20);
});

test('per-puzzle first encountered answer wins across environments, rerolls and duplicate joins are excluded',()=>{
  const first=row(1,{puzzle:'repeat',score:18,time:'2026-10-01T05:00:00Z'});
  const retry=row(2,{puzzle:'repeat',score:99,time:'2026-10-02T05:00:00Z',environment:'latest'});
  const badTime=row(3,{time:undefined,puzzle:'bad-time',score:98});badTime.answered_at=null;
  const badScore=row(4,{puzzle:'bad-score',score:120});
  const missingMatch=row(5,{puzzle:'bad-match'});missingMatch.trophy_match=null;
  const resultRow=result([retry,badTime,badScore,missingMatch,first,first]);
  assert.equal(resultRow.total_eligible_decisions,1);
  assert.equal(resultRow.eligible_decisions,1);
  assert.equal(resultRow.formats.find(x=>x.environment==='latest').count,0);
  assert.equal(resultRow.formats.find(x=>x.environment==='mixed').count,1);
  assert.equal(resultRow.range.from,'2026-10-01');
});

test('source pick number is used literally, including Powered Cube P1P2 and P1P9',()=>{
  const cube=Array.from({length:8},(_,i)=>row(i,{environment:'powered-cube',pick:i+2,score:75}));
  const got=result(cube,{environment:'powered-cube'});
  assert.deepEqual(got.pick_depth.map(x=>x.label),['P1P2','P1P3','P1P4','P1P5','P1P6','P1P7','P1P8','P1P9']);
  assert.equal(got.unlocked,true);
  assert.equal(result(cube,{environment:'mixed'}).unlocked,false);
  const historicalPractice=result([row(10,{pick:10}),row(11,{pick:11})],{environment:'mixed'});
  assert.deepEqual(historicalPractice.pick_depth.map(x=>x.pick_number),[10,11]);
});

test('a Pacific month requires ten counted decisions and marks smaller groups insufficient',()=>{
  const items=Array.from({length:10},(_,i)=>row(i,{time:'2026-10-'+String(i+1).padStart(2,'0')+'T12:00:00Z',score:80}));
  assert.equal(result(items.slice(0,9)).months.length,0,'under-sampled month is absent from the progress chart');
  assert.equal(result(items).months[0].average_score,80);
  assert.equal(result(items).months[0].count,10);
  const boundary=row(12,{time:'2026-11-01T03:15:00Z'});
  assert.equal(result([...items,boundary]).months[0].count,11,'UTC November 1 is still October in Pacific time');
});

test('progress requires 80 picks and uses latest 40 vs preceding 40 with dates',()=>{
  const items=Array.from({length:80},(_,i)=>row(i,{score:i<40?65:80}));
  assert.equal(result(items.slice(0,79)).progress,null);
  const p=result(items).progress;
  assert.ok(p);
  assert.equal(p.previous.count,40);
  assert.equal(p.recent.count,40);
  assert.equal(p.previous.average_score,65);
  assert.equal(p.recent.average_score,80);
  assert.equal(p.delta,15);
  assert.match(p.previous.from,/^2026-/);
  assert.match(p.recent.to,/^2026-/);
  assert.ok(result(items).observations.some(x=>x.id==='progress'));
});

test('observation requires 40 on each side and a gap of at least ten; maximum three',()=>{
  const sample=(a,b)=>[...Array.from({length:a},(_,i)=>row(i,{pick:2,score:60,band:'easy'})),
    ...Array.from({length:b},(_,i)=>row(100+i,{pick:7,score:70,band:'hard'}))];
  assert.equal(result(sample(39,40)).observations.length,0);
  assert.ok(result(sample(40,40)).observations.some(x=>x.id==='pick-depth'));
  const justNine=[...Array.from({length:40},(_,i)=>row(i,{pick:2,score:60})),
    ...Array.from({length:40},(_,i)=>row(100+i,{pick:7,score:69}))];
  assert.equal(result(justNine).observations.length,0,'nine points is too small for a written comparison');
  const many=[...sample(45,45),...Array.from({length:48},(_,i)=>row(200+i,{environment:'latest',score:95}))];
  assert.ok(result(many).observations.length<=3);
});

test('format cohorts and windows use selected environment and period, with unknown difficulty honest',()=>{
  const sample=[...Array.from({length:8},(_,i)=>row(i,{band:'unknown',score:88})),
    ...Array.from({length:9},(_,i)=>row(100+i,{environment:'latest',score:80}))];
  const r=result(sample,{environment:'mixed',period:'all'});
  assert.equal(r.unknown_difficulty,8);
  assert.equal(r.difficulty[0].band,'unknown');
  assert.equal(r.formats.find(f=>f.environment==='latest').count,9);
  assert.equal(r.formats.find(f=>f.environment==='powered-cube').average_score,null);
  assert.equal(result(sample,{environment:'mixed',period:'90d'}).eligible_decisions,0);
  assert.match(r.methodology,/1,000 recent/);
});

test('no public exposure or disabled old local-tab paths',()=>{
  const worker=fs.readFileSync('worker/growth-function.js','utf8');
  const gateway=fs.readFileSync('edge/gateway.mjs','utf8');
  assert.match(worker,/handleMyInsights\(request,\{mobile:true\}\)/);
  assert.match(worker,/authenticatedProfilePlayer\(request,\{mobile\}\)/);
  assert.match(worker,/url\.pathname === '\/v1\/profile\/insights'/);
  assert.match(gateway,/\/v1\/profile\/insights/);
  assert.match(gateway,/\/v1\/mobile\/profile\/insights/);
  assert.doesNotMatch(worker,/handlePublicProfile\([^)]*insights/);
});

test('Highlights pages fail closed beyond two and preview at most twelve owner sessions per request',async()=>{
 const owner='ffffffff-ffff-4fff-8fff-ffffffffffff';
 const history=Array.from({length:100},(_,n)=>({
   ...row(n,{score:n%5===0?100:n%5===1?95:n%5===2?10:85,
     match:n%5===0,band:n%5===0?'hard':'medium'}),
   session_id:'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0'),
   answer_round:n%8+1,selected_id:'synthetic-card',historical_id:'synthetic-trophy',
   selected_name:'Synthetic Card',historical_name:'Trophy Card',set_id:'neo',
 }));
 const previews=[],reads=[];
 const query=async(sql,args)=>{
   reads.push(sql);
   if(sql===INSIGHTS_SQL){assert.deepEqual(args,[owner]);return {rows:history};}
   assert.equal(sql,INSIGHTS_PREVIEW_SQL);
   const sessions=args[1].slice(1,-1).split(',');
   assert.ok(sessions.length<=12,'at most twelve owner previews per request');
   assert.equal(new Set(sessions).size,sessions.length);
   previews.push(sessions);return {rows:[]};
 };
 const first=await loadDraftRunInsights(query,owner,{environment:'mixed',page:1});
 const second=await loadDraftRunInsights(query,owner,{environment:'mixed',page:2});
 assert.equal(first.highlights.page,1);assert.equal(second.highlights.page,2);
 assert.deepEqual(first.highlights.has_more,{best:true,misses:true});
 assert.equal(reads.filter(q=>q===INSIGHTS_SQL).length,2);
 assert.equal(previews.length,2);
 const all=[...first.highlights.best,...first.highlights.misses,
   ...second.highlights.best,...second.highlights.misses];
 assert.equal(new Set(all.map(x=>x.puzzle_id)).size,all.length);
 const before=reads.length;
 for(const page of [0,3,-1,'nonsense',2.25])
   await assert.rejects(loadDraftRunInsights(query,owner,{page}),e=>e.status===400);
 assert.equal(reads.length,before,'invalid pages are rejected before DB access');
});

test('aggregated pagination retains first-page qualification and disjoint picks',()=>{
  // Forty compatible picks per source group but only five qualifying review
  // examples each; page two cannot re-rank by dropping the comparison.
  const records=[
    ...Array.from({length:40},(_,n)=>row(n,{pick:2,score:n<5?92:70})),
    ...Array.from({length:40},(_,n)=>row(n+40,{pick:7,score:n<5?35:65})),
    ...Array.from({length:25},(_,n)=>row(n+80,{pick:9,score:n%2?45:90})),
  ].map((item,n)=>({...item,
    session_id:'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0'),
    answer_round:n%8+1,selected_id:'selected-'+n,historical_id:'trophy-'+n,
    selected_name:'Selected '+n,historical_name:'Trophy '+n,set_id:'neo',
  }));
  const first=result(records,{page:1});
  const second=result(records,{page:2});
  assert.equal(first.leading_finding?.id,'pick-depth');
  assert.equal(second.leading_finding?.id,first.leading_finding?.id,
    'second page cannot disqualify the first-page selection strategy');
  assert.deepEqual(first.highlights.has_more,{best:true,misses:true});
  const all=[...first.highlights.best,...first.highlights.misses,
    ...second.highlights.best,...second.highlights.misses];
  assert.equal(new Set(all.map(x=>x.puzzle_id)).size,all.length,
    'unchanged history cannot repeat picks across highlight pages');
});

test('Source-pick positions are the headline comparison, not game round',()=>{
 const items=[...Array.from({length:40},(_,n)=>row(n,{score:95,pick:2})),
   ...Array.from({length:40},(_,n)=>row(n+100,{score:50,pick:8}))];
 const view=result(items);
 assert.equal(view.leading_finding,null,'no headline without a reviewable saved example');
 assert.ok(view.observations.some(x=>x.id==='pick-depth'));
 assert.match(view.observations.find(x=>x.id==='pick-depth').text,/P1P2 source picks/);
 assert.match(view.observations.find(x=>x.id==='pick-depth').text,/not eight-question game rounds/i);
 assert.match(view.methodology,/Hard|hard/);
});

test('all Insights SQL paths retain the explicit standard eight-pick selection-version allowlist',async()=>{
 const {INSIGHTS_DECISION_ELIGIBILITY_SQL,INSIGHTS_DECISION_SQL}=await import('../worker/draft-run-insights.mjs');
 for(const sql of [INSIGHTS_SQL,INSIGHTS_PREVIEW_SQL,INSIGHTS_DECISION_ELIGIBILITY_SQL,INSIGHTS_DECISION_SQL]){
   assert.match(sql,/selection_version IN \('eight-pick-v3','eight-pick-v4','eight-pick-player-v1'\)/);
   assert.doesNotMatch(sql,/filtered-eight-pick-v1/);
 }
});

test('difficulty scales stay separate and legacy clients never receive calibrated labels',()=>{
  const source=[...Array.from({length:8},(_,i)=>({...row(i,{band:'hard'}),difficulty_version:'gameplay-risk-v1'})),
    ...Array.from({length:8},(_,i)=>({...row(i+8,{band:'easy'}),difficulty_version:'player-practice-v1'}))];
  const data=result(source);
  assert.equal(data.eligible_decisions,16);
  assert.deepEqual(data.difficulty.map(r=>[r.band,r.count]),[['hard',8]]);
  assert.deepEqual(data.difficulty_by_version.map(g=>[g.version,g.bands[0].band,g.count]),[['player-practice-v1','easy',8],['gameplay-risk-v1','hard',8]]);
  assert.match(INSIGHTS_SQL,/earlier\.practice_filters IS NOT NULL/);
  assert.match(INSIGHTS_SQL,/picked\.answer#>>'\{difficulty,band\}'/);
});

test('difficulty explanation follows recorded groups, not deployment mode',async()=>{
 const {difficultyMarkup}=await import('../my-pack-insights.mjs');
 const rows=Array.from({length:8},(_,i)=>({...row(i,{band:'hard'}),difficulty_version:'gameplay-risk-v1'}));
 const dormant=result(rows);
 assert.match(dormant.methodology,/rated two or more cards similarly/);
 assert.doesNotMatch(dormant.methodology,/Practice ratings that estimate/);
 assert.match(difficultyMarkup(dormant),/rated two or more cards similarly/);
 assert.doesNotMatch(difficultyMarkup(dormant),/Practice ratings estimate/);
 const calibrated=result(rows.map(r=>({...r,difficulty_version:'player-practice-v1'})));
 assert.match(difficultyMarkup(calibrated),/Practice ratings estimate/);
 assert.doesNotMatch(difficultyMarkup(calibrated),/rated two or more cards similarly/);
 const mixed=result([...rows,...rows.map((r,i)=>({...r,puzzle_id:'new-'+i,difficulty_version:'player-practice-v1'}))]);
 assert.match(difficultyMarkup(mixed),/Practice ratings estimate/);
 assert.match(difficultyMarkup(mixed),/rated two or more cards similarly/);
 assert.match(difficultyMarkup({difficulty:dormant.difficulty}),/rated two or more cards similarly/);
});
