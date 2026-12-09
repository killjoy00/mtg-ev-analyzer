BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='55s';
WITH obs AS MATERIALIZED (
 SELECT a.value->'puzzle'->>'puzzle_id' puzzle_id,a.value->>'selectedId' selected_id,(a.value->>'historicalMatch')::boolean trophy_match,(a.value->>'score')::int historic_score,s.day,s.environment,s.created_at,s.id sid,a.ord,
 coalesce(s.daily_account_id::text,(SELECT min(a.auth_user_id::text) FROM account_links a WHERE a.player_id=s.player_id),'g:'||s.player_id::text) person
 FROM draft_run_sessions s JOIN players p ON p.id=s.player_id CROSS JOIN LATERAL jsonb_array_elements(s.answers) WITH ORDINALITY a(value,ord)
 WHERE s.day BETWEEN '2026-09-16' AND '2026-12-05' AND NOT s.measurement_qa AND NOT coalesce(p.display_name ~* '^(QA([ _-]|$)|Import check$|Production smoke|Release check)',false)
 AND NOT EXISTS (SELECT 1 FROM account_links al JOIN pack1_admins ad ON ad.auth_user_id=al.auth_user_id WHERE al.player_id=s.player_id)
 AND EXISTS(SELECT 1 FROM draft_run_schedules d WHERE d.day=s.day AND d.environment=s.environment AND d.puzzle_ids ? (a.value->'puzzle'->>'puzzle_id'))
), old AS MATERIALIZED (SELECT DISTINCT puzzle_id FROM obs WHERE day >= '2026-09-16' AND day < '2026-12-06'),
mapping AS MATERIALIZED (
 SELECT o.puzzle_id oldid,v.puzzle_id vid,v.set_id,v.source_draft_hash,v.pick_number,v.payload,r.rating,c.policy,r.findability>=.12 AND v.candidate_count>=4 eligible
 FROM old o JOIN draft_run_verified_puzzles h ON h.puzzle_id=o.puzzle_id JOIN draft_run_verified_puzzles v ON v.set_id=h.set_id AND v.source_draft_hash=h.source_draft_hash AND v.pick_number=h.pick_number AND v.pack_number=h.pack_number AND coalesce(v.payload->>'source_event_type','PremierDraft')=coalesce(h.payload->>'source_event_type','PremierDraft') AND v.corpus_version IN ('elite-trophy-colour-stage-v11','traditional-premier-v7-phase2-v1','traditional-premier-v7-p1p6-v1','traditional-cube-p2p7-v7-v1')
 JOIN draft_run_puzzle_ratings r ON r.puzzle_id=v.puzzle_id AND r.difficulty_version='gameplay-risk-v1' JOIN draft_run_v7_difficulty_cuts c ON c.set_id=v.set_id AND c.difficulty_version='gameplay-risk-v1' WHERE true
 AND h.payload->>'historical_pick_id'=v.payload->>'historical_pick_id'
 AND (SELECT array_agg(x->>'id' ORDER BY x->>'id') FROM jsonb_array_elements(h.payload->'candidates') x)=(SELECT array_agg(x->>'id' ORDER BY x->>'id') FROM jsonb_array_elements(v.payload->'candidates') x)
), chosen AS MATERIALIZED (
 SELECT * FROM (SELECT m.*,count(*) over(partition by oldid) matches FROM mapping m) m WHERE matches=1
), ranked AS MATERIALIZED (
 SELECT o.*,m.vid,row_number() over(partition by o.person,m.vid order by o.day,o.created_at,o.sid,o.ord) rn FROM obs o JOIN chosen m ON m.oldid=o.puzzle_id
), activity AS MATERIALIZED (
 SELECT person,count(*) matched_answers FROM ranked WHERE rn=1 GROUP BY person
), counts AS MATERIALIZED (
 SELECT vid,selected_id,environment,case when day<'2026-11-18' then 0 when day<'2026-12-01' then 1 else 2 end period,day,count(*) n,count(*) filter(where trophy_match) tm,min(day) first_day,sum(historic_score) historic_earned,count(*) filter(where a.matched_answers>=40) core_n,count(*) filter(where a.matched_answers>=40 and trophy_match) core_tm FROM ranked r JOIN activity a USING(person) WHERE rn=1 GROUP BY 1,2,3,4,5
), uniq AS MATERIALIZED (SELECT DISTINCT ON(vid) * FROM chosen ORDER BY vid,oldid), cand AS (
 SELECT u.vid,e->>'id' id,e->>'rarity' rarity,e->>'mana_cost' mana,e->>'type_line' type_line, (SELECT coalesce(jsonb_agg(x->>'mana_cost'),'[]'::jsonb) FROM jsonb_array_elements(coalesce(u.payload->'prior_picks','[]'::jsonb)) x) pool,(e->>'id')=(u.payload->>'historical_pick_id') trophy,(e->>'model_probability')::float8 q, (u.policy->'map_b_tau'->>case when u.set_id='powered-cube' then 'powered-cube' else 'regular' end)::float8 tau
 FROM uniq u CROSS JOIN LATERAL jsonb_array_elements(u.payload->'candidates') e
), gr AS MATERIALIZED (
 SELECT vid,id,rarity,mana,type_line,pool,trophy,q,q/sum(q) over(partition by vid) pn,case when trophy then 100 else floor(95*power(least(1,q/max(q) over(partition by vid)),1/tau)+.5) end grade FROM cand
), f AS (
 SELECT vid,sum(pn*grade)/100 expected,max(q) filter(where trophy) findability,coalesce(sum(pn) filter(where grade<50),0) downside,coalesce(max(pn) filter(where grade<50),0) topdown,count(*) filter(where grade>=75 and pn>=.1) good,
 count(*) filter(where not trophy and grade between 30 and 80) normal_count,count(*) filter(where not trophy and grade between 20 and 70) hard_count,
 coalesce(sum(pn) filter(where not trophy and grade between 20 and 70),0) hard_mass,coalesce(sum(pn) filter(where not trophy and grade between 30 and 80),0) normal_mass,
 max(grade) filter(where not trophy) altmax,min(grade) filter(where not trophy) altmin,max(pn) filter(where not trophy) altprob,
 coalesce(sum(pn*grade) filter(where not trophy)/nullif(sum(pn) filter(where not trophy),0),0)/100 alt_expected,
 coalesce(sum(pn) filter(where grade<25),0) severe,coalesce(sum(pn*greatest(0,50-grade)/50),0) continuous,
 (count(*) filter(where grade>=90 and pn>=.1)>=3 and coalesce(sum(pn) filter(where grade>=90 and pn>=.1),0)>=.75) near_tie
 FROM gr GROUP BY vid

), cells AS MATERIALIZED (
 SELECT c.vid,c.environment,c.period,c.day,sum(c.n)::int n,sum(c.tm)::int tm,sum(c.n*g.grade)::int earned,coalesce(sum(c.n) filter(where g.grade<50),0)::int bad,min(c.first_day) d0,sum(c.historic_earned)::int historic_earned,sum(c.core_n)::int core_n,sum(c.core_tm)::int core_tm,sum(c.core_n*g.grade)::int core_earned
 FROM counts c JOIN gr g ON g.vid=c.vid AND g.id=c.selected_id GROUP BY 1,2,3,4
 HAVING sum(c.n)=(SELECT sum(x.n) FROM counts x WHERE x.vid=c.vid AND x.environment=c.environment AND x.period=c.period AND x.day=c.day) AND bool_and(c.tm=CASE WHEN g.trophy THEN c.n ELSE 0 END)
), outcomes AS (
 SELECT vid,sum(n)::int n,sum(tm)::int tm,sum(earned)::int earned,sum(bad)::int bad,sum(historic_earned)::int historic_earned,min(d0) d0,min(period) period,jsonb_agg(jsonb_build_array(environment,period,n,tm,earned,bad,historic_earned,day::text,core_n,core_tm,core_earned) order by day,environment) cells
 FROM cells GROUP BY vid
), card_counts AS MATERIALIZED (
 SELECT c.vid,c.selected_id,jsonb_agg(jsonb_build_array(c.environment,c.period,c.n,c.day::text) ORDER BY c.day,c.environment) cc
 FROM counts c JOIN cells z ON z.vid=c.vid AND z.environment=c.environment AND z.period=c.period AND z.day=c.day GROUP BY 1,2
), arrays AS MATERIALIZED (
 SELECT g.vid,jsonb_agg(jsonb_build_array(g.pn,g.grade,g.trophy,g.rarity,g.mana,g.type_line,coalesce(cc.cc,'[]'::jsonb)) ORDER BY g.id) cards,(array_agg(g.pool))[1] pool
 FROM gr g LEFT JOIN card_counts cc ON cc.vid=g.vid AND cc.selected_id=g.id GROUP BY 1
), panel AS (
 SELECT u.set_id,u.pick_number,u.rating,u.eligible,f.*,o.n,o.tm,o.earned,o.bad,o.historic_earned,o.cells,o.period,min(o.period) over(partition by u.set_id,u.source_draft_hash) source_period,dense_rank() over(order by u.set_id,u.source_draft_hash) source_group
 FROM outcomes o JOIN uniq u USING(vid) JOIN f USING(vid)
),
prior AS MATERIALIZED (SELECT r.person,avg(g.grade) grade FROM ranked r JOIN gr g ON g.vid=r.vid AND g.id=r.selected_id WHERE r.rn=1 AND r.day<'2026-11-01' GROUP BY 1 HAVING count(*)>=20),
tiers AS MATERIALIZED (SELECT person,ntile(3) OVER(ORDER BY grade,person) tier FROM prior),
skill AS MATERIALIZED (SELECT r.vid,r.environment,r.day,count(*) FILTER(WHERE tier=1) ln,coalesce(sum(g.grade) FILTER(WHERE tier=1),0) lg,count(*) FILTER(WHERE tier=3) hn,coalesce(sum(g.grade) FILTER(WHERE tier=3),0) hg FROM ranked r JOIN tiers t USING(person) JOIN gr g ON g.vid=r.vid AND g.id=r.selected_id WHERE r.rn=1 AND r.day>='2026-11-01' GROUP BY 1,2,3),
skill_array AS (SELECT vid,jsonb_agg(jsonb_build_array(environment,day::text,ln,lg,hn,hg)) skill FROM skill GROUP BY 1)
SELECT panel.set_id,(SELECT min(e.release_date)::text FROM draft_run_environment_policy e WHERE e.set_id=panel.set_id) release_date,panel.pick_number,panel.eligible,panel.expected,panel.findability,panel.source_period,panel.source_group,panel.cells,arrays.cards,arrays.pool,coalesce(skill_array.skill,'[]'::jsonb) skill,f.stakes_points,f.credible_count,f.trophy_strength_margin,f.trophy_off_colour
FROM panel JOIN arrays USING(vid) LEFT JOIN skill_array USING(vid) LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=panel.vid AND f.feature_version='stakes-v1' ORDER BY panel.source_group,panel.pick_number,panel.vid;
ROLLBACK;
