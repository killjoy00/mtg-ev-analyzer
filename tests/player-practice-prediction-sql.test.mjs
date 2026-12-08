import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inventoryChoiceSQL} from '../scripts/packone-player-difficulty-env-inventory.mjs';
const artifact=JSON.parse(readFileSync(new URL('../research/player-calibration-rank-age-env-43-fit.json',import.meta.url)));
const recency={day:'2026-12-06',releaseDates:artifact.trainingReleaseDates,setReleaseDates:{fra:'2026-10-02'}};
const sql=(opts={})=>inventoryChoiceSQL(artifact.fit,['fra'],144,null,{recency,materializeEnvironment:'mixed',...opts});
test('Practice projection extends domain and removes Daily-only eligibility and rating joins',()=>{
 const q=sql({practiceOnly:true});
 assert.match(q,/THEN 11 ELSE 10 END/);
 const base=q.slice(q.indexOf('), base AS MATERIALIZED ('),q.indexOf('), raw AS MATERIALIZED ('));
 assert.doesNotMatch(base,/draft_run_puzzle_ratings|draft_run_v7_difficulty_cuts|findability|trophy_in_main_deck|trophy_is_land/);
 assert.match(q,/round\/8\.0 stage/);
 assert.match(q,/input_valid/);
 assert.match(q,/medium-split/);
 assert.match(q,/ELSE 'medium-normal'/);
 assert.doesNotMatch(q,/combined slot/);
});
test('default Daily projection remains restricted and independent',()=>{
 const q=sql();
 assert.match(q,/THEN 9 ELSE 8 END/);
 assert.match(q,/r\.findability>=\.12/);
 assert.match(q,/trophy_in_main_deck/);
 assert.match(q,/combined slot/);
 assert.doesNotMatch(q,/input_valid/);
});
test('Practice SQL rejects capped/mismatched scoring scopes',()=>{
 assert.throws(()=>inventoryChoiceSQL(artifact.fit,['fra'],144,10,{recency,materializeEnvironment:'mixed',practiceOnly:true}));
 assert.throws(()=>sql({practiceOnly:true,materializeEnvironment:'powered-cube'}));
 assert.throws(()=>sql({practiceOnly:true,materializeEnvironment:'latest',latestSet:'other'}));
 assert.throws(()=>sql({practiceOnly:true,aggregateOnly:true}));
});

test('Practice SQL uses whole-month age; Daily SQL keeps exact day age',()=>{
 const practice=sql({practiceOnly:true}),daily=sql();
 assert.match(practice,/\('fra','2026-10-02'::date,60\)/);
 assert.match(practice,/rel\(set_id,release_day,age_days\)/);
 assert.match(practice,/least\(\d+,rel\.age_days\)/);
 assert.doesNotMatch(daily,/age_days/);
 assert.match(daily,/least\(\d+,'2026-12-06'::date-rel\.release_day\)/);
});
