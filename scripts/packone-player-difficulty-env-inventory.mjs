// #1986 bounded inventory test of the existing-player calibration; never a write.
// Exact 33- or 43-feature formula: within-pack centering cancels in softmax.
// The frozen fit is research-only. Latest environment is FRA in snapshot 144.
import {DRAFT_RUN_MAP_B_TAU} from '../map-b.mjs';
import {PRACTICE_THRESHOLDS} from '../worker/player-practice-difficulty.mjs';
import {practiceAgeDays} from '../worker/player-daily-recency.mjs';
export function inventoryChoiceSQL(fit,sets,snapshot=144,cap=480,{latestSet='fra',aggregateOnly=false,recency=null,parityOnly=false,materializeEnvironment=null,practiceOnly=false}={}){
 if(practiceOnly&&(!materializeEnvironment||aggregateOnly||parityOnly||cap!==null||!recency||sets.length!==1))
  throw Error('Practice prediction requires one uncapped set/environment');
 if(practiceOnly&&((sets[0]==='powered-cube')!==(materializeEnvironment==='powered-cube')||
    (materializeEnvironment==='latest'&&sets[0]!==latestSet)))
  throw Error('Invalid Practice prediction environment');
 const dim=recency?43:33;
 if(materializeEnvironment&&(!recency||cap!==null||!['mixed','latest','powered-cube'].includes(materializeEnvironment)))throw Error('Materialization requires uncapped 43-feature scoring');
 if(!sets.length||sets.some(s=>!/^[a-z0-9-]+$/.test(s))||!Number.isInteger(snapshot)||(cap!==null&&(!Number.isInteger(cap)||cap<1))||!/^[a-z0-9-]+$/.test(latestSet)||fit.d!==dim||fit.weights.length!==dim||fit.sd.length!==dim||[...fit.weights,...fit.sd].some(x=>!Number.isFinite(x))||fit.sd.some(x=>x<=0))throw Error("Invalid inventory inputs");
 const f=["l","trophy","grade/100.0","l*l/20","find*trophy","expected*trophy","rare","uncommon","creature","land","spell","fit","fit*stage","off","multi","cmc","stage*l","stage*trophy","cube*l","cube*trophy","cube*rare","cube*land","cube*fit","latest*l","latest*trophy","latest*stage*l","latest*stage*trophy","cube*stage*l","cube*stage*trophy","colorless","colorless*stage","cube*colorless","latest*colorless"];
 let recencyJoin='',recencyFields='';
 if(recency){
  const {day,releaseDates,setReleaseDates}=recency,b=fit.bounds;
  const iso=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(Date.parse(d)).toISOString().slice(0,10)===d;
  if(!iso(day)||!Array.isArray(releaseDates)||!releaseDates.length||releaseDates.some(d=>!iso(d))||!b||!Number.isInteger(b.maxAgeDays)||b.maxAgeDays<0||!Number.isInteger(b.maxRank)||b.maxRank<2)throw Error('Invalid recency SQL context');
  const dates=[...new Set(releaseDates)].sort();
  const regular=sets.filter(k=>k!=='powered-cube');
  for(const k of regular)if(!iso(setReleaseDates?.[k])||setReleaseDates[k]>day||!dates.includes(setReleaseDates[k]))throw Error('Missing or invalid release date for '+k);
  // Practice measures age in whole calendar months; Daily keeps exact days.
  const values=regular.map(k=>"('"+k+"','"+setReleaseDates[k]+"'::date"+(practiceOnly?","+practiceAgeDays(day,setReleaseDates[k]):"")+")").join(',');
  const lookup=regular.length?'(VALUES '+values+')':(practiceOnly?'(SELECT NULL::text,NULL::date,NULL::int WHERE false)':'(SELECT NULL::text,NULL::date WHERE false)');
  const dateArray="ARRAY["+dates.map(d=>"'"+d+"'::date").join(',')+"]";
  recencyJoin=" LEFT JOIN "+lookup+" rel(set_id,release_day"+(practiceOnly?",age_days":"")+") ON rel.set_id=feature1.set_id CROSS JOIN LATERAL (SELECT count(*)::int k FROM unnest("+dateArray+") AS cal(d) WHERE cal.d>rel.release_day AND cal.d<='"+day+"'::date) rank_info";
  recencyFields=",case when cube=1 then 0::float8 else ln(1+least("+b.maxAgeDays+","+(practiceOnly?"rel.age_days":"'"+day+"'::date-rel.release_day")+")/30.0::float8) end age_log,case when cube=1 then 0::float8 else ln(1+least("+b.maxRank+",rank_info.k)::float8) end rank_log,(cube=0 AND rank_info.k=0)::int current_release,(cube=0 AND rank_info.k=1)::int previous_release";
  f.splice(27,0,"age_log*l","age_log*trophy","age_log*stage*l","age_log*stage*trophy","rank_log*l","rank_log*trophy","current_release*l","current_release*trophy","previous_release*l","previous_release*trophy");
 }
 const z=f.map((v,i)=>`(${fit.weights[i]/fit.sd[i]})::float8*(${v})`).join("+");
 const sql=`WITH recent AS MATERIALIZED (
 SELECT p.source_draft_hash,p.pick_number,max(s.day) last_decision
 FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) x(id) JOIN draft_run_verified_puzzles p ON p.puzzle_id=x.id
 WHERE s.day BETWEEN '2026-11-09' AND '2026-12-05' GROUP BY 1,2
), recent_source AS (SELECT source_draft_hash,max(last_decision) last_source FROM recent GROUP BY 1),
recent_easy AS MATERIALIZED (
 SELECT p.set_id||':'||coalesce(f.trophy_card_id,p.payload->>'historical_pick_id') card,max(s.day) last_easy
 FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) z(id)
 JOIN draft_run_verified_puzzles p ON p.puzzle_id=z.id
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version=CASE WHEN s.difficulty_version='legacy' THEN 'support-ratio-v1' ELSE s.difficulty_version END AND r.band='easy'
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1'
 WHERE s.environment IN ('mixed','latest') AND s.day BETWEEN '2026-11-09' AND '2026-12-05' GROUP BY 1
), sampled AS MATERIALIZED (
 ${cap===null?'SELECT i.*':'SELECT * FROM (SELECT i.*,row_number() over(partition by set_id,pick_number order by md5(puzzle_id||\':1986-env-color\')) rk'}
 FROM draft_run_serving_inventory i WHERE snapshot_id=${snapshot} AND set_id IN (${sets.map(s=>"'"+s+"'").join(",")})
 AND pick_number BETWEEN (CASE WHEN set_id='powered-cube' THEN 2 ELSE 1 END) AND (CASE WHEN set_id='powered-cube' THEN ${practiceOnly?11:9} ELSE ${practiceOnly?10:8} END)
 ${cap===null?'':') s WHERE rk<='+cap}
), base AS MATERIALIZED (
${practiceOnly?` SELECT i.set_id,i.pick_number,i.source_draft_hash,p.payload,0 rating,
  '${JSON.stringify({map_b_tau:DRAFT_RUN_MAP_B_TAU})}'::jsonb policy,i.puzzle_id,
  false clear_easy,p.payload->>'historical_pick_id' card,
  i.pick_number-case when i.set_id='powered-cube' then 1 else 0 end round
  FROM sampled i JOIN draft_run_verified_puzzles p ON p.puzzle_id=i.puzzle_id COLLATE "default"`:` SELECT i.set_id,i.pick_number,i.source_draft_hash,p.payload,r.rating,c.policy,p.puzzle_id,
 (r.target_support_ratio>=1 AND f.trophy_strength_margin>=0 AND (i.pick_number<3 OR f.trophy_off_colour IS FALSE)) clear_easy,
 coalesce(f.trophy_card_id,p.payload->>'historical_pick_id') card,
 i.pick_number-case when i.set_id='powered-cube' then 1 else 0 end round
 FROM sampled i JOIN draft_run_verified_puzzles p USING(puzzle_id)
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=p.puzzle_id AND r.difficulty_version='gameplay-risk-v1'
 JOIN draft_run_v7_difficulty_cuts c ON c.set_id=i.set_id AND c.difficulty_version='gameplay-risk-v1'
 LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=p.puzzle_id AND f.feature_version='stakes-v1'
 WHERE (i.set_id='powered-cube' OR ((i.pick_number<5 OR NOT f.trophy_is_land) AND (i.pick_number<4 OR f.trophy_in_main_deck IS TRUE)))
 AND p.candidate_count>=4 AND r.findability>=.12`}
), raw AS MATERIALIZED (
 SELECT b.*,k.pool_w,k.pool_u,k.pool_b,k.pool_r,k.pool_g,k.pool_n,
 e->>'id' cid,(e->>'id'=b.payload->>'historical_pick_id')::int trophy,(e->>'model_probability')::float8 q,
 lower(coalesce(e->>'rarity','')) rarity,lower(coalesce(e->>'type_line','')) typ,coalesce(e->>'mana_cost','') mana
 FROM base b CROSS JOIN LATERAL (
 SELECT count(*) filter(where x->>'mana_cost' ~ '[{][^}]*W[^}]*[}]')::float8 pool_w,
 count(*) filter(where x->>'mana_cost' ~ '[{][^}]*U[^}]*[}]')::float8 pool_u,
 count(*) filter(where x->>'mana_cost' ~ '[{][^}]*B[^}]*[}]')::float8 pool_b,
 count(*) filter(where x->>'mana_cost' ~ '[{][^}]*R[^}]*[}]')::float8 pool_r,
 count(*) filter(where x->>'mana_cost' ~ '[{][^}]*G[^}]*[}]')::float8 pool_g,count(*) pool_n
 FROM jsonb_array_elements(coalesce(b.payload->'prior_picks','[]'::jsonb)) x
 ) k CROSS JOIN LATERAL jsonb_array_elements(b.payload->'candidates') e
), grades AS (
 SELECT *,q/sum(q) over(partition by puzzle_id) pn,
 CASE WHEN trophy=1 THEN 100 ELSE floor(95*power(least(1,q/max(q) over(partition by puzzle_id)),1/((policy->'map_b_tau'->>case when set_id='powered-cube' then 'powered-cube' else 'regular' end)::float8))+.5) END grade,
 (mana ~ '[{][^}]*W[^}]*[}]')::int cw,(mana ~ '[{][^}]*U[^}]*[}]')::int cu,(mana ~ '[{][^}]*B[^}]*[}]')::int cb,(mana ~ '[{][^}]*R[^}]*[}]')::int cr,(mana ~ '[{][^}]*G[^}]*[}]')::int cg
 FROM raw
), feature0 AS (
 SELECT *,ln(greatest(1e-6,pn)) l,max(q) filter(where trophy=1) over(partition by puzzle_id) find,
 sum(pn*grade) over(partition by puzzle_id)/100 expected,(rarity IN ('rare','mythic'))::int rare,(rarity='uncommon')::int uncommon,
 (typ LIKE '%creature%')::int creature,(typ LIKE '%land%')::int land,(typ ~ 'instant|sorcery')::int spell,
 cw+cu+cb+cr+cg nc, greatest(1,pool_w,pool_u,pool_b,pool_r,pool_g) pmax,
 round/8.0 stage,(set_id='powered-cube')::int cube
 FROM grades
), feature1 AS (
 SELECT *,case when nc=0 then .5 else (cw*pool_w+cu*pool_u+cb*pool_b+cr*pool_r+cg*pool_g)/nc/pmax end fit,
 (nc>0 AND pool_n>0 AND cw*pool_w+cu*pool_u+cb*pool_b+cr*pool_r+cg*pool_g=0)::int off,(nc>1)::int multi,(nc=0)::int colorless,
 least(10,coalesce((SELECT sum(case when m[1] ~ '^[0-9]+$' then m[1]::int when m[1]='X' then 0 when m[1] LIKE '2/%' then 2 else 1 end) FROM regexp_matches(mana,'[{]([^}]+)[}]','g') m),0))/5.0 cmc
 FROM feature0
), logits AS (
 SELECT feature1.*,envs.env, (envs.env='latest')::int latest${recencyFields}
 FROM feature1 CROSS JOIN LATERAL (SELECT 'powered-cube' env WHERE cube=1 UNION ALL SELECT 'mixed' WHERE cube=0 UNION ALL SELECT 'latest' WHERE set_id='${latestSet}') envs${recencyJoin}
 ${materializeEnvironment?"WHERE envs.env='"+materializeEnvironment+"'":''}
), z AS (
 SELECT *,${z} logit${parityOnly?',ARRAY['+f.map(v=>'('+v+')::float8').join(',')+'] features':''} FROM logits
), ex AS (
 SELECT *,exp(logit-max(logit) over(partition by puzzle_id,env)) e FROM z
), predictions AS (
 SELECT *,e/sum(e) over(partition by puzzle_id,env) hp FROM ex
), pack AS (
 SELECT set_id,round,env,puzzle_id,source_draft_hash,card,clear_easy,rating,
 max(find) find,max(hp) filter(where trophy=1) t,sum(hp*grade)/100 s,
 count(*) filter(where grade>=75 AND hp>=.15) good,
 max(hp) filter(where trophy=0 AND grade>=75) altgood,
 sum(hp) filter(where grade>=75) goodmass,max(hp) top,
 count(*) filter(where trophy=0 AND grade between 30 and 80) normal_count,
 count(*) filter(where trophy=0 AND grade between 20 and 70) hard_count${practiceOnly?`,\n  (count(*)=count(DISTINCT cid) AND count(*)=count(q) AND count(*) filter(where trophy=1)=1 AND bool_and(cid IS NOT NULL AND q BETWEEN 0 AND 1) AND sum(q)>0) input_valid`:''}
 FROM predictions GROUP BY 1,2,3,4,5,6,7,8
), labels AS (
 SELECT *,case when rating<50 and round<=5 then 'easy' when rating between 50 and 64 then 'split' when rating between 65 and 79 and normal_count>=1 then 'normal' when rating>=80 and round>=6 and hard_count>=2 then 'hard' else 'out' end baseline,
 case when round<=5 and t>=.65 and s>=.80 then 'easy' when round>=2 and t between .20 and .55 and s<=.74 then 'hard' when t between .15 and .55 and s>=.78 and altgood>=.20 and good>=2 and top<=.7 and goodmass>=.75 then 'split' when t between .40 and .76 and s between .75 and .89 then 'normal' else 'out' end combined
 FROM pack
), labeled AS (
 SELECT l.*,a.arm,a.slot,coalesce(r.last_decision-'2026-12-06'::date,-100) d,coalesce(rs.last_source-'2026-12-06'::date,-100) sd,coalesce(re.last_easy-'2026-12-06'::date,-100) ed
 FROM labels l CROSS JOIN LATERAL (VALUES ('baseline',l.baseline),('combined',l.combined)) a(arm,slot)
 LEFT JOIN recent r ON r.source_draft_hash=l.source_draft_hash AND r.pick_number=l.round+case when l.env='powered-cube' then 1 else 0 end
 LEFT JOIN recent_source rs ON rs.source_draft_hash=l.source_draft_hash
 LEFT JOIN recent_easy re ON re.card=l.set_id||':'||l.card
 WHERE a.slot<>'out'
)
SELECT arm,set_id,env,round,slot,count(*) n,count(distinct source_draft_hash) sources,
 jsonb_agg(jsonb_build_array(substr(md5(source_draft_hash),1,16),case when slot='easy' then substr(md5(set_id||':'||card),1,12) else null end,clear_easy,round(t*1000)::int,round(s*1000)::int,d,sd,ed) ORDER BY md5(puzzle_id||':1986-order')) sample
 FROM labeled GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5`;
 if(practiceOnly){
   // Identical candidate logits and frozen awards, different exhaustive label.
   // Invalid packs remain visible as NULL predictions; exact publication counts
   // and NOT NULL constraints must reject them rather than narrowing inventory.
   const q=PRACTICE_THRESHOLDS;
   const label=`CASE WHEN t>=${q.easyTrophy} AND s>=${q.easyScore} THEN 'easy'
    WHEN t<=${q.hardTrophy} AND s<=${q.hardScore} THEN 'hard'
    WHEN t<=${q.splitTrophy} AND s>=${q.splitScore} AND coalesce(altgood,0)>=${q.splitAlternative}
     AND good>=${q.splitGoodChoices} AND top<=${q.splitTop} AND goodmass>=${q.splitGoodMass} THEN 'medium-split'
    ELSE 'medium-normal' END`;
   return sql.split("), labels AS (")[0]+`) SELECT puzzle_id,set_id,env,round,
    CASE WHEN input_valid THEN ${label} END slot,
    CASE WHEN input_valid THEN t END trophy,
    CASE WHEN input_valid THEN CASE WHEN s<t AND s>=t-1e-12 THEN t WHEN s>1 AND s<=1+1e-12 THEN 1 ELSE s END END score
    FROM pack`;
  }
  // Correct only floating-point roundoff at the mathematical score bounds.
 if(materializeEnvironment)return sql.split("), labeled AS (")[0]+") SELECT puzzle_id,round,combined slot,t trophy,CASE WHEN s<t AND s>=t-1e-12 THEN t WHEN s>1 AND s<=1+1e-12 THEN 1 ELSE s END score FROM labels";
 if(parityOnly)return sql.split("), labeled AS (")[0]+`), parity AS (SELECT puzzle_id,set_id,round,env,
 jsonb_build_object('historical_pick_id',max(cid) filter(where trophy=1),'prior_picks',(array_agg(payload->'prior_picks'))[1],'candidates',jsonb_agg(jsonb_build_object('id',cid,'model_probability',q,'rarity',rarity,'type_line',typ,'mana_cost',mana) ORDER BY cid)) payload,
 jsonb_agg(jsonb_build_object('id',cid,'grade',grade,'probability',hp,'features',features) ORDER BY cid) cards
 FROM predictions GROUP BY puzzle_id,set_id,round,env) SELECT p.set_id,p.round,p.env,p.payload,p.cards,l.t,l.s,l.combined slot FROM parity p JOIN labels l USING(puzzle_id,env) ORDER BY p.set_id,p.round,p.env,p.puzzle_id`;
 if(!aggregateOnly)return sql;
 return sql.split("), labeled AS (")[0]+`) SELECT set_id,env,round,a.arm,a.slot,count(*)::int n,count(distinct source_draft_hash)::int sources
 FROM labels CROSS JOIN LATERAL (VALUES ('baseline',baseline),('combined',combined)) a(arm,slot)
 GROUP BY 1,2,3,4,5 ORDER BY 1,2,3,4,5`;
}

// Planned-set shadow candidates, with actual IDs kept inside the private
// runner. No cap by default; the optional post-classification cap is only for
// a bounded connector smoke, never a production selection mechanism.
export function shadowCandidateSQL(fit,sets,snapshot,{environment,day,latestSet='fra',postClassCap=null,recency=null}){
 if(!['mixed','latest','powered-cube'].includes(environment)||! /^\d{4}-\d{2}-\d{2}$/.test(day)||
    !Number.isFinite(Date.parse(day))||(postClassCap!==null&&(!Number.isInteger(postClassCap)||postClassCap<1)))
  throw Error('Invalid shadow query context');
 if(recency&&recency.day!==day)throw Error('Recency must use scheduled day');
 const base=inventoryChoiceSQL(fit,sets,snapshot,null,{latestSet,recency});
 const marker='\nSELECT arm,set_id,env,round,slot,count(*) n';
 const i=base.indexOf(marker);if(i<0)throw Error('Shadow inventory SQL structure changed');
 const ctes=base.slice(0,i)
  .replaceAll("'2026-11-09' AND '2026-12-05'","'"+day+"'::date-27 AND '"+day+"'::date")
  .replaceAll("'2026-12-06'::date","'"+day+"'::date");
 const columns='puzzle_id,source_draft_hash,set_id,env,round,slot,card,clear_easy,t,s,d,sd,ed';
 const eligible="SELECT "+columns+" FROM labeled WHERE arm='combined' AND env='"+environment+"' AND sd < -6 AND d < -27";
 if(postClassCap===null)return ctes+'\n'+eligible+' ORDER BY set_id,round,slot,puzzle_id COLLATE "C"';
 return ctes+', shadow_sample AS (SELECT *,row_number() OVER(PARTITION BY set_id,round,slot ORDER BY md5(puzzle_id||\':shadow-smoke\')) AS sample_rank FROM ('+eligible+') e) SELECT '+columns+' FROM shadow_sample WHERE sample_rank<='+postClassCap+' ORDER BY set_id,round,slot,puzzle_id COLLATE "C"';
}
