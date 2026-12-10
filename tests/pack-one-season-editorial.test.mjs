import test from 'node:test';
import assert from 'node:assert/strict';
import {seasonResultsDue,midseasonDue,collectSeasonResults,collectMidseasonGuide,SEASON_FEATURED_SQL,summarizeGuideDecisions,guideGameOutcomes,seasonPostMetadata,PERFECT_AWARDS_SQL,CLOSED_SEASON_SQL} from '../scripts/pack-one-season-editorial.mjs';
import {seasonResultsMarkup,midseasonGuideMarkup} from '../scripts/pack-one-season-render.mjs';
import {SEASON_WRAP_SQL,SEASON_PARTICIPATION_SQL,collectSeasonWrap,collectSeasonParticipation,championshipRace} from '../scripts/pack-one-season-wrap.mjs';
import {midseasonGuideContent,seasonGuideReviewMarkup} from '../admin/patreon-season-review.mjs';
import {seasonTrophyMainColors} from '../worker/trophy-decks.mjs';
import {validateSeasonPrepared} from '../weekly-patreon-contract.mjs';
import {FORMATS,addDays} from '../scripts/pack-one-weekly-data.mjs';
const old={id:'fixture',set_id:'fixture',set_name:'Fixture Set',start_date:'2026-11-10',end_date:'2026-12-09',successor_id:'next',successor_start:'2026-12-10',successor_set_id:'next',successor_name:'Next Fixture Set'};
const active={...old,end_date:null};
const enable={enabledFrom:'2026-11-30'};
const now=new Date('2026-12-10T18:00:00Z');
const midtime=new Date('2026-12-05T18:00:00Z');
const gate=midseasonDue(active,midtime);
const brand={logo:'logo',ios:'ios',android:'android'};
test('close is the persisted successor day, after noon Central, with explicit activation and no backfill',()=>{
 assert.equal(seasonResultsDue(old,now,enable).key,'pack-one-season:results:fixture');
 assert.equal(seasonResultsDue(old,now,enable).nextSetName,'Next Fixture Set');
 assert.equal(seasonResultsDue({...old,successor_set_id:'trk',successor_name:'Magic: The Gathering | Star Trek'},now,enable).nextSetName,'Star Trek');
 assert.equal(seasonResultsDue({...old,successor_name:null},now,enable).nextSetName,null);
 assert.equal(seasonResultsDue(old,new Date('2026-12-10T17:59:59Z'),enable),null);
 assert.equal(seasonResultsDue(old,new Date('2026-12-11T18:00:00Z'),enable),null);
 assert.equal(seasonResultsDue(old,now),null);
 assert.equal(seasonResultsDue(old,now,{enabledFrom:'2026-12-11'}),null);
 assert.equal(seasonResultsDue({...old,successor_start:'2026-12-11'},now,enable),null);
 assert.equal(seasonResultsDue({...old,end_date:'2026-12-08'},now,enable),null);
 assert.match(CLOSED_SEASON_SQL,/last_reconciled_day>=next.start_date/);
 assert.match(CLOSED_SEASON_SQL,/next.set_release_date>old.set_release_date/);
});
test('guide is due 25 days after persisted start at noon Central, with no next-set plan or backfill',()=>{
 assert.equal(gate.milestone,'2026-12-05');assert.equal(gate.end,'2026-12-04');assert.equal(gate.key,'pack-one-season:guide:fixture');
 assert.equal(midseasonDue(null,midtime),null);
 assert.equal(midseasonDue(old,midtime),null);
 assert.equal(midseasonDue(active,new Date('2026-12-04T18:00:00Z')),null);
 assert.equal(midseasonDue(active,new Date('2026-12-05T17:59:59Z')),null);
 assert.equal(midseasonDue(active,new Date('2026-12-06T18:00:00Z')),null);
 assert.equal(midseasonDue({...active,start_date:'2026-07-01'},new Date('2026-07-26T17:00:00Z')).milestone,'2026-07-26');
 assert.equal(seasonPostMetadata(gate).title,'Pack One Midseason Set Guide | Fixture Set');
});
test('season collector waits for privacy cutoff and reuses rating, fixed boards, ties and anonymous names',async()=>{
 const auth='11111111-1111-4111-8111-111111111111';
 const user='22222222-2222-4222-8222-222222222222';
 const hidden='33333333-3333-4333-8333-333333333333';
 const tied=[{rank:1,player_id:user,display_name:'Fixture Winner',score:96.5,average_score:98,days:21},
 {rank:1,player_id:hidden,display_name:'Fixture Hidden',score:96.5,average_score:98,days:21}];
 const calls=[];
 const query=async(sql,args=[])=>{
  calls.push({sql,args});
  if(sql===CLOSED_SEASON_SQL)return {rows:[old]};
  if(sql.includes('pack1_results_launch'))return {rows:[{active:true,launch_at:'2026-11-16T15:33:00Z',first_publication_at:'2026-11-30T15:33:00Z'}]};
  if(sql.includes('WITH day_scores'))return {rows:tied};
  if(sql===SEASON_WRAP_SQL)return {rows:[{summary:{players:2,completed:126,perfect:6},scheduled_count:90,formats:FORMATS.map(environment=>({environment,players:2,completed:42,perfect:2,average_score:98})),toughest:[],attendance:[{...tied[0],completed:63,matched:63},{...tied[1],completed:63,matched:63}]}]};
  if(sql===SEASON_PARTICIPATION_SQL)return {rows:[{players:5,completed:150,perfect:8,picks:1200,matches:600,average_score:85.2,invalid_runs:0}]};
  if(sql===PERFECT_AWARDS_SQL)return {rows:[{...tied[0],environment:'latest',perfect_days:3},{...tied[1],environment:'latest',perfect_days:3}]};
  if(sql.includes('SELECT auth_user_id::text AS auth_id FROM account_links'))return {rows:args[0]===user?[{auth_id:auth}]:[]};
  throw Error('unexpected fixture SQL');
 };
 // The privacy helper's exact SQL is stable; keep fixture independent of
 // its SQL string by detecting its returned column aliases.
 const fixtureQuery=async(sql,args)=>sql.includes('first_publication_at')?{rows:[{active:true,launch_at:'2026-11-16T15:33:00Z',first_publication_at:'2026-11-30T15:33:00Z'}]}:query(sql,args);
 const result=await collectSeasonResults(fixtureQuery,{now,enabledFrom:enable.enabledFrom,nameFor:async()=> 'Fixture Winner'});
 assert.deepEqual(result.article.seasonBoards.map(b=>b.environment),FORMATS);
 assert.equal(result.article.seasonBoards[0].rows[1].name,'Anonymous player');
 assert.equal(result.article.perfectAwards.length,2);
 assert.equal(result.article.wrap.participation.completed,150);
 assert.equal(result.article.wrap.participation.matches,600);
 assert.equal(calls.find(c=>c.sql===SEASON_WRAP_SQL).args[3],null);
 assert.equal(result.article.perfectAwards[1].name,'Anonymous player');
 assert.ok(!JSON.stringify(result.article).includes(hidden));assert.ok(!JSON.stringify(result.article).includes('Fixture Hidden'));
 assert.equal(calls.filter(c=>c.sql.includes('WITH day_scores')).length,3);
 assert.ok(calls.filter(c=>c.sql.includes('WITH day_scores')).every(c=>c.args[0]===old.start_date&&c.args[1]===old.end_date&&c.args[8]!=null));
 const html=seasonResultsMarkup(result.article,brand);
 assert.equal(result.article.nextSetName,'Next Fixture Set');
 assert.match(html,/Next Fixture Set is live!/);
 assert.match(html,/Play today&#39;s Next Fixture Set Daily\./);
 assert.ok(html.indexOf('Next Fixture Set is live!')<html.indexOf('class="weekly-footer"'));
 assert.doesNotMatch(seasonResultsMarkup({...result.article,nextSetName:null},brand),/is live!/);
 assert.match(seasonResultsMarkup({...result.article,nextSetName:'Star Trek'},brand),/Star Trek is live! Start playing the new season today.<\/h2><p><a href="https:\/\/packone\.pro\/\?game=draft-run&amp;set=latest&amp;daily=1">Play today&#39;s Star Trek Daily\.<\/a><\/p>/);
 assert.match(seasonResultsMarkup({...result.article,nextSetName:'Set <One>'},brand),/Set &lt;One&gt; is live!/);
 assert.equal((html.match(/class="weekly-winner"/g)||[]).length,6);
 assert.ok(html.indexOf('Draft Run')<html.indexOf('Powered Cube')&&html.indexOf('Powered Cube')<html.indexOf('Latest Set'));
 assert.match(html,/Most Perfect Dailies/);assert.doesNotMatch(html,/Most Dailies Completed|Perfect Attendance/);assert.match(html,/Top Five in All Three/);assert.doesNotMatch(html,/every-Daily club/);assert.doesNotMatch(html,/Fixture Hidden/);
});
const cards=[{id:'a',name:'Fixture A',mana_cost:'{1}{W}',type_line:'Creature',image_url:'https://cards.scryfall.io/normal/front/a/a/a.jpg',rarity:'common',model_probability:.4},
 {id:'b',name:'Fixture B',mana_cost:'{1}{G}',type_line:'Creature',image_url:'https://cards.scryfall.io/normal/front/b/b/b.jpg',rarity:'common',model_probability:.6}];
const rows=Array.from({length:30},(_,i)=>{
 const pick=i%2===0?3:4;
 return {day:addDays(gate.start,Math.floor(i*20/30)),environment:'latest',set_id:'fixture',puzzle_id:'fixture-'+i,pick_number:pick,payload:{historical_pick_id:'a',candidates:cards,prior_picks:Array.from({length:pick-1},()=>({...cards[0],mana_cost:'{1}{U}'}))},votes:{a:60,b:40}};
});
const outcomeRows=['WU','UB','BR','RG','GW','WB','UR','BG','RW','GU'].map((colors,i)=>({colors,games:2000,wins:i===0?1160:i===9?1000:1100}));
const guide={id:'fixture',reviewedAt:'2026-12-04',archetypes:[{colors:'WU',name:'Fixture flyers',plan:'Build an early board.',detail:'Use flying payoffs.'},{colors:'GU',name:'Fixture ramp',plan:'Develop mana.',detail:'Use ramp payoffs.'}],results:{format:'PremierDraft',userGroup:'all',period:'ALL_TIME',splashes:false,colorCount:2,retrievedAt:'2026-12-04',sourceUrl:'https://www.17lands.com/deck_color_data?expansion=FIXTURE&format=PremierDraft&time_period=ALL_TIME&separate_splashes=true',rows:outcomeRows,baseline:{games:20000,wins:10960}}};
const decisionOptions={outcomes:guideGameOutcomes(guide,gate),notes:guide};
test('guide requires broad coverage, reviewed plans and two related real packs, not random examples',()=>{
 const d=summarizeGuideDecisions(rows,gate,decisionOptions);
 assert.equal(d.coverage.decisions,30);assert.equal(d.early.trophyPct,60);assert.equal(d.later.modelPct,40);
 assert.equal(d.insight.shared,'Blue');assert.equal(d.insight.gap,8);
 assert.notEqual(d.examples[0].day,d.examples[1].day);assert.equal(d.examples[0].puzzleId,undefined);
 assert.equal(d.examples[0].comparison.higher,'Fixture A');
 assert.equal(summarizeGuideDecisions(rows,gate),null);
 assert.equal(summarizeGuideDecisions(rows,gate,{...decisionOptions,notes:{...guide,guideStatus:'draft-unpublished'}}),null);
 assert.equal(summarizeGuideDecisions(rows.map(r=>({...r,payload:{...r.payload,prior_picks:r.payload.prior_picks.map(c=>({...c,mana_cost:'{R}'}))}})),gate,decisionOptions),null);
 assert.equal(summarizeGuideDecisions(rows.slice(0,10),gate,decisionOptions),null);
 assert.equal(summarizeGuideDecisions(rows.map(r=>({...r,votes:{a:20,b:20}})),gate,decisionOptions),null);
 assert.equal(summarizeGuideDecisions([...rows,...rows],gate,decisionOptions).coverage.decisions,30);
});
test('outcomes require reviewed recent matched cohort and same-sample baseline',()=>{
 const outcomes=guideGameOutcomes(guide,gate);
 assert.equal(outcomes.baseline.games,20000);assert.equal(outcomes.rows.length,10);
 assert.equal(guideGameOutcomes({...guide,guideStatus:'draft-unpublished'},gate),null);
 assert.equal(guideGameOutcomes({...guide,results:{...guide.results,retrievedAt:'2026-11-12'}},gate),null);
 assert.equal(guideGameOutcomes({...guide,results:{...guide.results,baseline:{games:10000,wins:1}}},gate),null);
 assert.equal(guideGameOutcomes({...guide,results:{...guide.results,userGroup:'top'}},gate),null);
 assert.equal(guideGameOutcomes({...guide,results:{...guide.results,sourceUrl:guide.results.sourceUrl.replace('PremierDraft','TradDraft')}},gate),null);
 const html=midseasonGuideMarkup({kind:'midseason-guide',start:gate.start,end:gate.end,seasonName:gate.name,decisions:summarizeGuideDecisions(rows,gate,decisionOptions),outcomes},brand);
 assert.match(html,/Blue decks: the second color matters/);assert.match(html,/What to do in your next draft/);assert.doesNotMatch(html,/Early Picks vs. Later Picks/);assert.match(html,/Observed Draft Results/);assert.match(html,/Model preference/);assert.match(html,/Trophy pick/);
 assert.doesNotMatch(html,/fixture-0|Fixture Hidden/);
});

test('attendance award recognizes all highest totals, perfect attendance requires all recorded schedules',async()=>{
 const id='11111111-1111-4111-8111-111111111111',params=['2026-12-01','2026-12-30','{mixed,powered-cube,latest}','{fixture}'];
 for(const [scheduled,matched,everyDaily] of [[90,90,true],[90,89,false],[0,0,false],[91,90,false]]){
  const placements=[];
  const query=async(sql)=>{
   if(sql===SEASON_WRAP_SQL)return {rows:[{summary:{players:1,completed:90,perfect:3},scheduled_count:scheduled,formats:FORMATS.map(environment=>({environment,players:1,completed:30,perfect:1,average_score:80})),toughest:[],attendance:[{player_id:id,display_name:'Fixture',rank:1,completed:90,matched}]}]};
   if(sql.includes('account_links'))return {rows:[{auth_id:id}]};
   throw Error('unexpected SQL');
  };
  const wrap=await collectSeasonWrap(query,params,placements,async()=> 'Fixture');
  assert.equal(wrap.attendance.length,everyDaily?1:0);
  if(everyDaily){assert.equal(wrap.attendance[0].everyDaily,true);assert.equal(wrap.attendance[0].completed,90);}
  assert.equal(placements.length,everyDaily?1:0);
 }
});
test('a narrow race uses actual rating rather than falsely claiming a rounded tie',()=>{
 const rows=[{rank:1,rating:94.041},{rank:2,rating:94.029}],admitted=[{rank:1,name:'Fixture',average_score:98,days:30},{rank:2,name:'Other',average_score:97,days:30}];
 assert.equal(championshipRace(rows,admitted).margin,.012);
 assert.equal(championshipRace([{rank:1,rating:94},{rank:1,rating:94}],admitted.map(r=>({...r,rank:1}))).margin,0);
});
test('the owner preview contains the same guide content that will be rendered',()=>{
 const article={kind:'midseason-guide',start:gate.start,end:gate.end,seasonName:gate.name,decisions:summarizeGuideDecisions(rows,gate,decisionOptions),outcomes:decisionOptions.outcomes};
 const markup=midseasonGuideContent(article);
 assert.ok(seasonGuideReviewMarkup({article,title:'Fixture',body:'Fixture caption'}).includes(markup));
 assert.ok(midseasonGuideMarkup(article,brand).includes(markup));
});


// Synthetic independent trophy drafts: enough same-color and off-color
// opportunities for a useful comparison without an external win-rate feed.
const corpusRows=Array.from({length:60},(_,i)=>{
 const early=i%4<2,pick=early?3:4,stay=i%2===0;
 const variants=[{...cards[0],id:'u'+i,name:'Blue fixture '+i,mana_cost:'{1}{U}',model_probability:.7},{...cards[1],id:'g'+i,name:'Green fixture '+i,mana_cost:'{1}{G}',model_probability:.3}];
 return {environment:'latest',set_id:'fixture',day:addDays(gate.start,Math.floor(i/3)),puzzle_id:'corpus-'+i,source_draft_hash:i.toString(16).padStart(32,'0'),pick_number:pick,payload:{historical_pick_id:variants[stay?0:1].id,candidates:variants,prior_picks:Array.from({length:pick-1},()=>({...cards[0],mana_cost:'{U}'}))},votes:{[variants[0].id]:stay?80:55,[variants[1].id]:stay?20:45}};
});
test('corpus-only guide ties sampled decisions to peer preferences and optional linked final deck colors',async()=>{
 const colors=new Map(corpusRows.map(r=>[r.source_draft_hash,'UG']));
 const query=async(sql,args)=>{
  if(sql===SEASON_FEATURED_SQL)return {rows:corpusRows.filter(r=>r.day===args[0])};
  if(sql.includes('FROM draft_run_seasons WHERE end_date IS NULL'))return {rows:[active]};
  throw Error('unexpected fixture query');
 };
 const s=await collectMidseasonGuide(query,{now:midtime,guide:null,loadDeckColors:async()=>colors});
 assert.ok(s);assert.equal(s.article.outcomes,null);assert.equal(s.placements.length,0);
 const {insight,examples}=s.article.decisions;
 assert.equal(insight.theme,'color-commitment');assert.equal(insight.first.sample,30);assert.equal(insight.second.sample,30);
 assert.equal(insight.first.focusPct,80);assert.equal(insight.second.focusPct,55);assert.equal(insight.second.trophyPct,45);assert.equal(insight.second.modelMatchPct,0);
 assert.deepEqual(insight.deckEvidence,{sample:30,cohortSize:30,pickedColorMain:30,priorColorMain:30});
 assert.notEqual(examples[0].day,examples[1].day);
 assert.ok(examples.every(e=>!('sourceHash' in e)&&!('puzzleId' in e)&&!('votes' in e)&&!('deckColors' in e)));
 assert.match(s.body,/17Lands public datasets/);assert.doesNotMatch(s.body,/17Lands source:/);
 const html=midseasonGuideMarkup(s.article,brand);assert.match(html,/What went into the trophy decks/);assert.match(html,/55\.0%/);assert.doesNotMatch(html,/Observed Draft Results|Win rate/);
 assert.ok(validateSeasonPrepared({...s,post_key:s.key,ticket:'fixture',evidence_sha256:'a'.repeat(64)}));
 const missing=await collectMidseasonGuide(query,{now:midtime,loadDeckColors:async()=>new Map()});
 assert.ok(missing);assert.equal(missing.article.decisions.insight.deckEvidence,null);
 assert.equal(summarizeGuideDecisions(corpusRows.map(r=>({...r,source_draft_hash:'a'.repeat(32)})),gate),null);
 assert.equal(summarizeGuideDecisions(corpusRows.map(r=>({...r,votes:Object.fromEntries(Object.keys(r.votes).map(k=>[k,1]))})),gate),null);
});
test('existing deck catalog counts only matched Premier decks observed by cutoff',async()=>{
 const h='a'.repeat(32),future='b'.repeat(32),trad='c'.repeat(32);
 const d={event_type:'PremierDraft',last_game_time:'2026-11-24T12:00:00Z',colors:'UG'};
 const loadCatalog=async()=>({set_id:'fixture',sources:{[h]:0,[future]:1,[trad]:2},decks:[d,{...d,last_game_time:'2026-11-26T12:00:00Z'},{...d,event_type:'TradDraft'}]});
 assert.deepEqual([...await seasonTrophyMainColors('fixture',[h,h,future,trad,'invalid'],'2026-11-24',{loadCatalog})],[[h,'UG']]);
});
test('rarity comparison provides another supported guide when color-context evidence is unavailable',()=>{
 const rarity=corpusRows.map((r,i)=>{
  const cs=r.payload.candidates.map((c,j)=>({...c,rarity:j?'common':'rare'}));
  return {...r,pick_number:3,payload:{...r.payload,candidates:cs,prior_picks:r.payload.prior_picks.slice(0,2).map(c=>({...c,mana_cost:'{1}'}))}};
 });
 // Preserve both early/later coverage; later packs are not used for this theme.
 rarity.forEach((r,i)=>{if(i%4>=2){r.pick_number=4;r.payload.prior_picks.push({...r.payload.prior_picks[0]});}});
 const result=summarizeGuideDecisions(rarity,gate);
 assert.ok(result);assert.equal(result.insight.theme,'rarity-choice');
 assert.equal(result.insight.first.sample,15);assert.equal(result.insight.second.sample,15);
 assert.equal(result.insight.deckEvidence,null);
});

test('participation uses persisted Daily sessions including guests, independent of grading model',async()=>{
 const params=['2026-12-01','2026-12-30','{mixed,powered-cube,latest}',null];
 const row={players:4,completed:10,perfect:2,picks:80,matches:41,average_score:80.2,invalid_runs:0};
 const query=async(sql,args)=>{assert.equal(sql,SEASON_PARTICIPATION_SQL);assert.equal(args.length,3);return {rows:[row]};};
 assert.deepEqual(await collectSeasonParticipation(query,params),{players:4,completed:10,perfect:2,picks:80,matches:41,average:80.2});
 await assert.rejects(()=>collectSeasonParticipation(async()=>({rows:[{...row,invalid_runs:1}]}),params),/season-participation-inconsistent/);
 assert.match(SEASON_PARTICIPATION_SQL,/result_persisted_at IS NOT NULL/);
 assert.match(SEASON_PARTICIPATION_SQL,/NOT coalesce\(measurement_qa,false\)/);
 assert.doesNotMatch(SEASON_PARTICIPATION_SQL,/corpus_version|username_owned/);
 assert.match(SEASON_WRAP_SQL,/\$4::text\[\] IS NULL/);
 assert.match(SEASON_WRAP_SQL,/adm\.role='owner'/);
});

import {EDITORIAL_FORMATS,editorialDay} from '../weekly-native-contract.mjs';
test('desktop presentation uses the same fixed formats without importing private game queries',()=>{
 assert.deepEqual(EDITORIAL_FORMATS,FORMATS);
 assert.equal(editorialDay('2026-12-01'),'2026-12-01');
 for(const day of ['2026-02-30','not-a-day',null])assert.throws(()=>editorialDay(day));
});
