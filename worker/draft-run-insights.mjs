import {cardDisplayName} from '../card-metadata.mjs';
import {buildDraftingJourney,buildDraftingDNA,buildCardChoiceContext,selectInsightHighlights,publicLockedDecision} from './draft-run-insights-extras.mjs';
// Private My Pack One decision insights. Original stored answer score is authoritative.
const CUSTOM_PRACTICE_PRIOR_SQL="NOT EXISTS (\n    SELECT 1 FROM draft_run_sessions earlier\n    JOIN draft_run_decision_observations prior ON prior.session_id=earlier.id\n    WHERE earlier.player_id=s.player_id AND earlier.practice_filters IS NOT NULL AND prior.observed\n      AND prior.puzzle_id=o.puzzle_id\n      AND (prior.first_seen_at,prior.session_id,prior.revision)<(o.first_seen_at,o.session_id,o.revision)\n  ) AND NOT EXISTS (\n    SELECT 1 FROM draft_run_sessions earlier WHERE earlier.player_id=s.player_id AND earlier.practice_filters IS NOT NULL\n      AND earlier.created_at<s.created_at AND earlier.answers @> jsonb_build_array(jsonb_build_object('puzzle',jsonb_build_object('puzzle_id',o.puzzle_id)))\n  )";
export const INSIGHTS_SQL="WITH recent_sessions AS MATERIALIZED (\n  SELECT s.id,s.player_id,s.created_at,s.environment,s.answers,s.scoring_version,s.selection_version,s.corpus_version,s.difficulty_version\n  FROM draft_run_sessions s JOIN players p ON p.id=s.player_id\n  WHERE s.player_id=$1::uuid AND s.practice_filters IS NULL AND NOT s.measurement_qa\n    AND p.display_name !~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)'\n    AND jsonb_array_length(s.puzzle_ids)=8\n    AND s.selection_version IN ('eight-pick-v3','eight-pick-v4','eight-pick-player-v1')\n  ORDER BY s.created_at DESC,s.id DESC\n  LIMIT 1000\n)\nSELECT s.id::text session_id,s.environment,s.scoring_version,s.selection_version,s.corpus_version,\n       picked.ordinality::int answer_round,\n       picked.answer->>'selectedId' selected_id,picked.answer->>'historicalId' historical_id,\n       picked.answer->>'selectedName' selected_name,picked.answer->>'historicalName' historical_name,\n       picked.answer->'puzzle'->>'set_id' set_id,\n       picked.answer->'puzzle'->>'puzzle_id' puzzle_id,\n       (picked.answer->'puzzle'->>'pick_number')::int pick_number,\n       (picked.answer->>'score')::int score,\n       (picked.answer->>'historicalMatch')::boolean trophy_match,\n       o.answered_at,s.difficulty_version,\n       CASE WHEN s.difficulty_version='player-practice-v1' THEN coalesce(picked.answer#>>'{difficulty,band}','unknown') ELSE COALESCE(r.band,'unknown') END difficulty_band,\n       (SELECT jsonb_agg(jsonb_build_object('id',c->>'id','type_line',c->>'type_line','rarity',c->>'rarity'))\n        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(picked.answer->'puzzle'->'candidates')='array'\n          THEN picked.answer->'puzzle'->'candidates' ELSE '[]'::jsonb END) c) choice_candidates,\n       picked.answer->'ranking' choice_ranking\nFROM recent_sessions s\nCROSS JOIN LATERAL jsonb_array_elements(s.answers) WITH ORDINALITY picked(answer,ordinality)\nJOIN draft_run_decision_observations o\n  ON o.session_id=s.id AND o.round=picked.ordinality::int AND o.outcome='pick'\n  AND o.puzzle_id=(picked.answer->'puzzle'->>'puzzle_id')\nLEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=o.puzzle_id AND r.difficulty_version=CASE WHEN s.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s.difficulty_version END\nWHERE NOT EXISTS (\n    SELECT 1 FROM draft_run_sessions earlier\n    JOIN draft_run_decision_observations prior ON prior.session_id=earlier.id\n    WHERE earlier.player_id=s.player_id AND earlier.practice_filters IS NOT NULL AND prior.observed\n      AND prior.puzzle_id=o.puzzle_id\n      AND (prior.first_seen_at,prior.session_id,prior.revision)<(o.first_seen_at,o.session_id,o.revision)\n  ) AND NOT EXISTS (\n    SELECT 1 FROM draft_run_sessions earlier WHERE earlier.player_id=s.player_id AND earlier.practice_filters IS NOT NULL\n      AND earlier.created_at<s.created_at AND earlier.answers @> jsonb_build_array(jsonb_build_object('puzzle',jsonb_build_object('puzzle_id',o.puzzle_id)))\n  )\n  AND jsonb_typeof(picked.answer->'puzzle')='object'\n  AND picked.answer->>'score' ~ '^(100|[0-9]{1,2})$'\n  AND picked.answer->'puzzle'->>'pick_number' ~ '^[0-9]{1,2}$'\n  AND picked.answer->>'historicalMatch' IN ('true','false')\nORDER BY o.answered_at ASC,s.id,picked.ordinality\nLIMIT 8000";
export const INSIGHTS_SESSION_LIMIT=1000;
export const INSIGHTS_GROUP_MIN=5;
export const INSIGHTS_MONTH_MIN=10;
export const INSIGHTS_UNLOCK_MIN=8;
export const INSIGHTS_COMPARISON_MIN=40;
export const INSIGHTS_OBSERVATION_GAP=10;
export const INSIGHTS_WINDOWS=[40,40];
export const INSIGHTS_ENVIRONMENTS=Object.freeze(['mixed','latest','powered-cube']);
export const INSIGHTS_PERIODS=Object.freeze(['all','90d','365d']);

const LABELS=Object.freeze({mixed:'Mixed',latest:'Latest Set','powered-cube':'Powered Cube'});
const BANDS=Object.freeze(['easy','medium','hard','unknown']);
const monthFormatter=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit'});
const round=n=>Math.round(n*10)/10;

export function validateInsightsFilters({environment='mixed',period='all'}={}) {
  const selected=environment||'mixed',window=period||'all';
  if(!INSIGHTS_ENVIRONMENTS.includes(selected)||!INSIGHTS_PERIODS.includes(window))
    throw Object.assign(new Error('Choose a valid Insights environment and period.'),{status:400});
  return {environment:selected,period:window};
}

function monthKey(value) {
  const parts=monthFormatter.formatToParts(new Date(value));
  return parts.find(x=>x.type==='year').value+'-'+parts.find(x=>x.type==='month').value;
}

function countSummary(rows,minimum=INSIGHTS_GROUP_MIN) {
  const count=rows.length;
  const total=rows.reduce((acc,row)=>acc+row.score,0);
  const trophy=rows.filter(row=>row.trophy_match).length;
  return {count,average_score:count>=minimum?round(total/count):null,
    trophy_match_pct:count>=minimum?round(100*trophy/count):null};
}
const oldestNewest=rows=>rows.length?{
  from:rows.at(-1).answered_at.slice(0,10),to:rows[0].answered_at.slice(0,10),
}:null;

function grouped(rows,key,minimum=INSIGHTS_GROUP_MIN) {
  const groups=new Map();
  for(const row of rows){const k=key(row);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(row);}
  return [...groups].map(([value,items])=>({value,...countSummary(items,minimum)}));
}

export function normaliseInsightsRows(rows) {
  const seen=new Set(),answers=[];
  // Query is ascending by locked-answer time, so the first occurrence wins,
  // even if it came from a now-merged practice/creator/duplicate Daily.
  const sorted=[...rows].sort((a,b)=>{
    const t=x=>x.answered_at==null?Infinity:new Date(x.answered_at).getTime();
    const ta=t(a),tb=t(b);
    return (Number.isFinite(ta)?ta:Infinity)-(Number.isFinite(tb)?tb:Infinity)||
      String(a.session_id).localeCompare(String(b.session_id));
  });
  for(const row of sorted){
    const id=String(row.puzzle_id||'');
    const score=Number(row.score),pick=Number(row.pick_number),when=row.answered_at==null?NaN:new Date(row.answered_at).getTime();
    if(!id||!Number.isInteger(score)||score<0||score>100||!Number.isInteger(pick)||pick<1||pick>11||
      !Number.isFinite(when)||!INSIGHTS_ENVIRONMENTS.includes(row.environment)||
      ![true,false,'true','false','t','f'].includes(row.trophy_match)||seen.has(id))continue;
    seen.add(id);
    answers.push({
      puzzle_id:id,session_id:String(row.session_id),environment:row.environment,
      round:Number(row.answer_round),selected_id:String(row.selected_id||''),
      historical_id:String(row.historical_id||''),
      selected_name:cardDisplayName(String(row.selected_name||''),row.set_id),
      historical_name:cardDisplayName(String(row.historical_name||''),row.set_id),
      set_id:String(row.set_id||''),
      score,pick_number:pick,trophy_match:row.trophy_match===true||row.trophy_match==='true'||row.trophy_match==='t',
      difficulty_band:BANDS.includes(row.difficulty_band)?row.difficulty_band:'unknown',
      difficulty_version:row.difficulty_version==='legacy'?'support-ratio-v1':String(row.difficulty_version||'unversioned'),
      answered_at:new Date(when).toISOString(),
      scoring_version:String(row.scoring_version||''),selection_version:String(row.selection_version||''),
      corpus_version:String(row.corpus_version||''),
      choice_candidates:row.choice_candidates||[],choice_ranking:row.choice_ranking||[],
    });
  }
  return answers.sort((a,b)=>b.answered_at.localeCompare(a.answered_at)||a.session_id.localeCompare(b.session_id));
}

function comparison(rows,labelA,labelB,a,b,id,note='',groups=[]) {
  if(a.count<INSIGHTS_COMPARISON_MIN||b.count<INSIGHTS_COMPARISON_MIN||
    a.average_score===null||b.average_score===null)return null;
  const gap=round(a.average_score-b.average_score);
  if(Math.abs(gap)<INSIGHTS_OBSERVATION_GAP)return null;
  return {id,count:Math.min(a.count,b.count),gap:Math.abs(gap),
    groups:groups.map((group,index)=>({...group,relation:(index===0)===(gap>0)?'higher':'lower'})),
    text:labelA+' averaged '+Math.abs(gap).toFixed(1)+' points '+(gap>0?'higher':'lower')+
    ' than '+labelB+' ('+a.count+' vs '+b.count+' picks).'+(note?' '+note:'')};
}

// Chart-ready, private, bounded aggregation. No raw decision rows leave the server.
export function aggregateDraftRunInsights(source,{environment='mixed',period='all',page=1,now=new Date()}={}) {
  const filter=validateInsightsFilters({environment,period});
  const all=normaliseInsightsRows(Array.isArray(source)?source:[]);
  const current=now instanceof Date?now:new Date(now);
  const maxAge=period==='90d'?90:period==='365d'?365:Infinity;
  const cutoff=Number.isFinite(maxAge)?current.getTime()-maxAge*86400000:-Infinity;
  const eligible=all.filter(row=>new Date(row.answered_at).getTime()>=cutoff);
  const selected=eligible.filter(row=>row.environment===filter.environment);
  const total=selected.length;
  const depth=grouped(selected,r=>r.pick_number).sort((a,b)=>a.value-b.value)
    .map(({value,...result})=>({pick_number:value,label:'P1P'+value,...result}));
  const versionsOfDifficulty=[...new Set(selected.map(r=>r.difficulty_version))];
  const difficulty_by_version=versionsOfDifficulty.map(version=>{
    const rows=selected.filter(r=>r.difficulty_version===version);
    return {version,count:rows.length,unknown_difficulty:rows.filter(r=>r.difficulty_band==='unknown').length,
      bands:BANDS.map(band=>({band,...countSummary(rows.filter(r=>r.difficulty_band===band))})).filter(row=>row.count>0)};
  });
  // Installed legacy clients have the old definition of Hard. Never send
  // calibrated Practice labels under that definition or pool different scales.
  const legacyDifficulty=difficulty_by_version.find(g=>g.version!=='player-practice-v1');
  const difficulty=legacyDifficulty?.bands||[];
  const months=grouped(selected,row=>monthKey(row.answered_at),INSIGHTS_MONTH_MIN)
    .filter(row=>row.count>=INSIGHTS_MONTH_MIN)
    .sort((a,b)=>a.value.localeCompare(b.value))
    .map(({value,...rest})=>({month:value,...rest}));
  const formats=INSIGHTS_ENVIRONMENTS.map(value=>({environment:value,label:LABELS[value],
    ...countSummary(eligible.filter(r=>r.environment===value))}));
  const recent=selected.slice(0,40),prior=selected.slice(40,80);
  // An 80-pick comparison requires the same original scoring and source revision
  // on both sides; a score delta across different systems is not interpretable.
  const progress_compatible=selected.length<80||new Set(selected.slice(0,80).map(r=>
    [r.scoring_version,r.selection_version,r.corpus_version].join('|'))).size===1;
  const progress=prior.length===40&&progress_compatible?{
    recent:{...countSummary(recent,40),...oldestNewest(recent)},
    previous:{...countSummary(prior,40),...oldestNewest(prior)},
    delta:round(countSummary(recent,40).average_score-countSummary(prior,40).average_score),
  }:null;
  const proposals=[];
  if(progress) {
    const result=comparison(selected,'Recent 40 picks','previous 40 picks',
      progress.recent,progress.previous,'progress','Recorded scores describe picks, not causation.',[
        {label:'the recent 40 picks',puzzle_ids:recent.map(r=>r.puzzle_id)},
        {label:'the previous 40 picks',puzzle_ids:prior.map(r=>r.puzzle_id)}]);
    if(result)proposals.push(result);
  }
  // Only comparisons within a single scoring, selection and corpus revision
  // may become pick-position headlines. Mixed versions still appear in
  // descriptive charts, never in a blended claim about the player.
  const cohorts=new Map();
  for(const pick of selected){
    const key=[pick.scoring_version,pick.selection_version,pick.corpus_version].join('|');
    if(!cohorts.has(key))cohorts.set(key,[]);
    cohorts.get(key).push(pick);
  }
  for(const [cohortKey,cohort] of cohorts){
    const positions=grouped(cohort,r=>r.pick_number).filter(p=>p.count>=INSIGHTS_COMPARISON_MIN);
    if(positions.length<2)continue;
    const higher=[...positions].sort((a,b)=>b.average_score-a.average_score||a.value-b.value)[0];
    const lower=[...positions].sort((a,b)=>a.average_score-b.average_score||a.value-b.value)[0];
    if(higher.value===lower.value)continue;
    const result=comparison(cohort,'P1P'+higher.value+' source picks','P1P'+lower.value+' source picks',
      higher,lower,'pick-depth','Source draft positions, not eight-question game rounds.',[
        {label:'P1P'+higher.value+' source picks',pick_number:higher.value,cohort:cohortKey},
        {label:'P1P'+lower.value+' source picks',pick_number:lower.value,cohort:cohortKey}]);
    if(result)proposals.push(result);
  }
  // Difficulty measures closeness of model support, not measured human
  // difficulty. Formats have distinct card pools. Neither is a headline.
  proposals.sort((a,b)=>b.count-a.count||b.gap-a.gap||a.id.localeCompare(b.id));
  const observations=proposals.slice(0,3).map(({id,text})=>({id,text}));
  // DNA uses the complete bounded first-encounter history, not chart filters.
  const drafting_dna=buildDraftingDNA(all);
  const card_choices=buildCardChoiceContext(all);
  const journey={...buildDraftingJourney(selected),progress_compatible};
  const proposed=proposals[0]||null;
  // Qualify the comparison and its ranking strategy from page one, regardless
  // of the requested page. Page two must not change sorting and repeat cards.
  const firstPage=selectInsightHighlights(selected,{page:1,finding:proposed});
  const examples=[...firstPage.best.slice(0,3),...firstPage.misses.slice(0,3)];
  // The headline accompanies both visible example tabs. Avoid implying that
  // unrelated picks illustrate the comparison if either tab must be padded.
  const featured=proposed&&examples.length>0&&examples.every(example=>example.finding_context)?proposed:null;
  const highlights=page===1&&(featured||!proposed)?firstPage:
    selectInsightHighlights(selected,{page,finding:featured});
  const leading_finding=featured?{id:featured.id,text:featured.text,
    compared_groups:featured.groups.map(({label,relation})=>({label,relation}))}:null;
  const versions={
    scoring:[...new Set(selected.map(r=>r.scoring_version))].sort(),
    selection:[...new Set(selected.map(r=>r.selection_version))].sort(),
    corpus:[...new Set(selected.map(r=>r.corpus_version))].sort(),
  };
  return {
    environment:filter.environment,period:filter.period,environment_label:LABELS[environment],
    comparison_contract:'compatible-source-groups-v1',
    eligible_decisions:total,unlocked:total>=INSIGHTS_UNLOCK_MIN,unlock_at:INSIGHTS_UNLOCK_MIN,
    total_eligible_decisions:eligible.length,unknown_difficulty:legacyDifficulty?.unknown_difficulty||0,
    pick_depth:depth,difficulty,difficulty_by_version,months,formats,progress,observations,versions,
    drafting_dna,card_choices,journey,highlights,leading_finding,
    default_environment:all[0]?.environment||'mixed',
    range:oldestNewest(selected),session_limit:INSIGHTS_SESSION_LIMIT,
    methodology:'Only your first included answer to each puzzle counts. We use scored picks from up to 1,000 recent eight-pick runs, excluding test runs. '+
      'Pick positions come from the source draft, not the eight questions. Averages need 5 picks (monthly groups need 10). '+
      'Comparisons need at least 40 in each group and a 10-point gap within compatible versions. '+
      (difficulty_by_version.some(g=>g.version==='player-practice-v1')
        ?'Easy, Medium and Hard stats keep earlier model-based ratings separate from Practice ratings that estimate both trophy matches and earned points.'
        :'“Hard” means the model rated two or more cards similarly. That doesn’t necessarily mean players found the pick difficult.'),
  };
}

// Bounded preview retrieval: at most twelve cards' source sessions, from
// this owner only. Candidate lists are never exposed through the summary.
export const INSIGHTS_PREVIEW_SQL=`SELECT id::text session_id,answers
FROM draft_run_sessions WHERE player_id=$1::uuid AND id=ANY($2::uuid[])
  AND NOT measurement_qa AND jsonb_array_length(puzzle_ids)=8
  AND selection_version IN ('eight-pick-v3','eight-pick-v4','eight-pick-player-v1') LIMIT 12`;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function asAnswers(value) {
  if(Array.isArray(value))return value;
  try{return JSON.parse(value||'[]');}catch{return [];}
}
export async function loadDraftRunInsights(query,owner,filters={}) {
  const clean=validateInsightsFilters(filters);
  const page=filters.page===undefined?1:Number(filters.page);
  if(!Number.isInteger(page)||page<1||page>2)
    throw Object.assign(new Error('Only the first two highlight pages are available.'),{status:400});
  const rows=await query(INSIGHTS_SQL,[owner]);
  const result=aggregateDraftRunInsights(rows.rows,{...clean,page});
  const list=[...result.highlights.best,...result.highlights.misses];
  const ids=[...new Set(list.map(r=>r.session_id).filter(s=>UUID.test(s)))].slice(0,12);
  if(ids.length) {
    // Neon query parameter binding uses a Postgres array literal for ANY(uuid[]).
    // Every member was already validated as a UUID above.
    const selected=await query(INSIGHTS_PREVIEW_SQL,[owner,'{'+ids.join(',')+'}']);
    const indexed=new Map((selected.rows||[]).map(row=>[row.session_id,asAnswers(row.answers)]));
    for(const item of list) {
      const answer=indexed.get(item.session_id)?.[item.round-1];
      if(answer?.puzzle?.puzzle_id!==item.puzzle_id)continue;
      const decision=publicLockedDecision(answer);
      if(!decision)continue;
      item.preview={selected:decision.selected,trophy:decision.trophy};
    }
  }
  return result;
}

// This targeted query uses the exact bounded 1,000-recent-session CTE.
// Eight-pick v3/v4 sessions persist at most eight answers, so 1,000 x 8 =
// 8,000 maximum candidate rows (the full query's LIMIT 8000 is non-truncating).
// Pick observations are unique per session/round/puzzle. A puzzle-specific
// earliest timestamp, session ID, ordinal check equals normalise()'s winner.
const INSIGHTS_RECENT_CTE=INSIGHTS_SQL.slice(0,INSIGHTS_SQL.indexOf('\nSELECT s.id::text session_id'));
export const INSIGHTS_DECISION_ELIGIBILITY_SQL=INSIGHTS_RECENT_CTE+`
SELECT s.id::text session_id,picked.ordinality::int answer_round,
       picked.answer->'puzzle'->>'puzzle_id' puzzle_id
FROM recent_sessions s
CROSS JOIN LATERAL jsonb_array_elements(s.answers) WITH ORDINALITY picked(answer,ordinality)
JOIN draft_run_decision_observations o
  ON o.session_id=s.id AND o.round=picked.ordinality::int AND o.outcome='pick'
  AND o.puzzle_id=picked.answer->'puzzle'->>'puzzle_id'
WHERE picked.answer->'puzzle'->>'puzzle_id'=$2
  AND jsonb_typeof(picked.answer->'puzzle')='object'
  AND picked.answer->>'score' ~ '^(100|[0-9]{1,2})$'
  AND picked.answer->'puzzle'->>'pick_number' ~ '^[0-9]{1,2}$'
  AND CASE WHEN picked.answer->'puzzle'->>'pick_number' ~ '^[0-9]{1,2}$'
    THEN (picked.answer->'puzzle'->>'pick_number')::int BETWEEN 1 AND 11 ELSE false END
  AND picked.answer->>'historicalMatch' IN ('true','false')
  AND o.answered_at IS NOT NULL
  AND s.environment IN ('mixed','latest','powered-cube')
  AND ${CUSTOM_PRACTICE_PRIOR_SQL}
ORDER BY o.answered_at ASC,s.id,picked.ordinality
LIMIT 1`;

export const INSIGHTS_DECISION_SQL=`SELECT picked.answer,o.answered_at,s.scoring_version,s.corpus_version
FROM draft_run_sessions s
CROSS JOIN LATERAL jsonb_array_elements(s.answers) WITH ORDINALITY picked(answer,ordinality)
JOIN draft_run_decision_observations o
  ON o.session_id=s.id AND o.round=picked.ordinality::int AND o.outcome='pick'
  AND o.puzzle_id=picked.answer->'puzzle'->>'puzzle_id'
WHERE s.player_id=$1::uuid AND s.id=$2::uuid AND picked.ordinality=$3::int
  AND picked.answer->'puzzle'->>'puzzle_id'=$4
  AND s.practice_filters IS NULL AND NOT s.measurement_qa AND jsonb_array_length(s.puzzle_ids)=8
  AND s.selection_version IN ('eight-pick-v3','eight-pick-v4','eight-pick-player-v1')
LIMIT 1`;
export async function loadDraftRunInsightDecision(query,owner,params={}) {
  const id=String(params.session_id||''),round=Number(params.round),puzzle=String(params.puzzle_id||'');
  if(!UUID.test(id)||!Number.isInteger(round)||round<1||round>8||
    !/^[a-zA-Z0-9._:-]{1,160}$/.test(puzzle))
    throw Object.assign(new Error('Invalid saved decision.'),{status:400});
  // Only the first eligible answer to this puzzle for the signed-in owner.
  const eligible=(await query(INSIGHTS_DECISION_ELIGIBILITY_SQL,[owner,puzzle])).rows?.[0];
  if(!eligible||eligible.session_id!==id||Number(eligible.answer_round)!==round||eligible.puzzle_id!==puzzle)
    throw Object.assign(new Error('Saved decision unavailable.'),{status:404});
  const found=await query(INSIGHTS_DECISION_SQL,[owner,id,round,puzzle]);
  const row=found.rows?.[0];
  if(!row)throw Object.assign(new Error('Saved decision unavailable.'),{status:404});
  const answer=typeof row.answer==='string'?JSON.parse(row.answer):row.answer;
  const detail=publicLockedDecision(answer,{
    answered_at:new Date(row.answered_at).toISOString(),scoring_version:row.scoring_version,
    corpus_version:row.corpus_version,
  });
  if(!detail||answer.puzzle.puzzle_id!==puzzle)
    throw Object.assign(new Error('Saved decision unavailable.'),{status:404});
  return detail;
}
