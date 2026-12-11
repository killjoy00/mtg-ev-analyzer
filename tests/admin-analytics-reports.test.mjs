import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {audienceMarkup,cohortGrid,acquisitionSourceRows,acquisitionSourceMarkup,validPeriod,reportPeriod,reportRange,registrationActivationMarkup,calibrationMarkup} from '../admin/analytics-reports.mjs';
import {AUDIENCE_METRICS_SQL} from '../worker/measurement-admin.mjs';
test('audience and habit reports have identical eligible population and exclude incomplete today',()=>{
 const source=readFileSync(new URL('../worker/measurement-admin.mjs',import.meta.url),'utf8');
 const old=source.match(/const HABIT_METRICS_SQL=\x60([\s\S]*?)\x60;/)[1];
 assert.equal(AUDIENCE_METRICS_SQL.split(', bounds AS (')[0],old.split(', cohort_first_daily AS (')[0]);
 assert.match(AUDIENCE_METRICS_SQL,/observed_through/);
 assert.match(AUDIENCE_METRICS_SQL,/f\.first_day\+34<=b\.observed_through/);
 assert.match(AUDIENCE_METRICS_SQL,/h\.previous_week IS DISTINCT FROM k\.week_start-7/);
 assert.match(source,/searchParams\.get\('audience'\)==='1'/);
});
test('unavailable and immature retention cells are not zero and malformed counts are rejected',()=>{
 assert.match(audienceMarkup(undefined),/unavailable/);
 const cohorts=[{week_start:'2026-11-09',players:20,w1_mature:15,w1_returned:6,w2_mature:0,w2_returned:0,w3_mature:5,w3_returned:0,w4_mature:3,w4_returned:4}];
 const html=cohortGrid(cohorts);assert.match(html,/40\.0%/);assert.match(html,/6 \/ 15/);assert.match(html,/Not ready/);assert.match(html,/0\.0%/);assert.match(html,/Unavailable/);
 const weekly=[{week_start:'2026-11-09',covered_from:'2026-11-09',covered_to:'2026-11-15',players:5,new_players:2,retained_players:2,reactivated_players:1,days_1:1,days_2:2,days_3:1,days_4_plus:1}];
 assert.match(audienceMarkup({cohorts,weekly}),/latest complete week/);
 assert.match(audienceMarkup({cohorts,weekly:[{...weekly[0],retained_players:3}]}),/could not be reconciled/);
});
test('source acquisition includes cohort-only sources and uses summed denominators, not percentages',()=>{
 const cohorts=[{source:'reddit',cohort_people:10,seven_day_mature:4,seven_day_returned:2,three_in_seven_mature:6,three_in_seven_reached:3},{source:'reddit',cohort_people:40,seven_day_mature:20,seven_day_returned:5,three_in_seven_mature:20,three_in_seven_reached:8},{source:'<img>',cohort_people:2,seven_day_mature:0,seven_day_returned:0}];
 const rows=acquisitionSourceRows(cohorts);assert.equal(rows[0].cohort_people,50);assert.equal(rows[0].seven_day_returned,7);assert.equal(rows[0].seven_day_mature,24);
 const html=acquisitionSourceMarkup(cohorts);assert.match(html,/29\.2%/);assert.match(html,/&lt;img&gt;/);assert.doesNotMatch(html,/<img>/);assert.match(html,/Unavailable/);
});
test('period preference accepts only supported presets, with Pacific ranges',()=>{
 assert.equal(validPeriod('90'),90);assert.equal(validPeriod('1000'),null);assert.equal(reportPeriod('?days=7'),7);assert.equal(reportPeriod('?days=bad',30),30);
 assert.deepEqual(reportRange(7,new Date('2026-12-11T02:00:00Z')),{from:'2026-12-04',to:'2026-12-10'});
});

test('account follow-up preserves unknown attribution and reconciles mature categories',()=>{
 const row={source:'unknown',registrations:10,mature:8,unlinked:2,previously_played:1,same_day:2,later_in_week:1,no_observed_first_daily:2};
 assert.match(registrationActivationMarkup([row]),/Unknown/);assert.match(registrationActivationMarkup([row]),/Same-day play does not prove/);
 assert.match(registrationActivationMarkup([{...row,mature:7}]),/could not be reconciled/);
 assert.match(registrationActivationMarkup(null),/unavailable/);
});
test('historical prediction display shows matched coverage and explicit differences',()=>{
 const row={environment:'mixed',slot:'normal',model_version:'fixture',policy_version:'fixture-policy',model_hash:'123456789',calendar_hash:'abcdefghij',answers:20,expected_trophy_pct:60,measured_trophy_pct:50,expected_grade:80,measured_grade:75};
 const html=calibrationMarkup({eligible_answers:40,matched_answers:20,rows:[row]});assert.match(html,/20 of 40/);assert.match(html,/60\.0% → 50\.0%/);assert.match(html,/-10\.0 pp/);assert.match(html,/80\.0 → 75\.0/);assert.match(html,/Small sample/);
 assert.match(calibrationMarkup({eligible_answers:40,matched_answers:21,rows:[row]}),/could not be reconciled/);
 assert.match(calibrationMarkup(undefined),/unavailable/);
});
