import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {adminArea,overviewMarkup,overviewWindow,cohortRate,servingSummary,trendsMarkup,platformsMarkup,activityChart,platformTrendsMarkup,dateLabel} from '../admin/overview.mjs';
import {sanitizeAdminDestination} from '../admin/admin-return.mjs';

test('admin home is the default and every tool has an explicit deep link',()=>{
  assert.equal(adminArea(''),'overview');
  assert.equal(adminArea('?area=unknown'),'overview');
  assert.equal(adminArea('?area=__proto__'),'overview');
  assert.equal(adminArea('?area=puzzle-review'),'overview');
  assert.equal(sanitizeAdminDestination('/admin/?area=puzzle-review'),null);
  for(const area of ['players','growth','publishing','insights','reports','corpus','users','campaign-links','creator-challenges','team']) {
    assert.equal(adminArea('?area='+area),area);
    assert.equal(sanitizeAdminDestination('/admin/?area='+area),'/admin/?area='+area);
  }
  const html=fs.readFileSync('admin/index.html','utf8');
  const nav=html.match(/<nav id="admin-area-nav"[\s\S]*?<\/nav>/)[0];
  assert.match(nav,/id="admin-overview-link" href="\.\/" hidden/);
  assert.doesNotMatch(nav,/\?area=|role="tab"/);
});
test('overview shows section cards, not an Overview tab, and settings are owner-only',()=>{
  const html=overviewMarkup({now:new Date('2026-10-19T02:00:00Z')});
  assert.match(html,/<h1>Overview<\/h1>/);
  assert.doesNotMatch(html,/role="tab|\?area=overview|\?area=team/);
  assert.match(overviewMarkup({role:'owner'}),/id="admin-team-link"/);
  assert.ok(html.indexOf('id="overview-trends-heading"') < html.indexOf('id="overview-retention-heading"'));
  assert.match(html,/<option value="30" selected>/);
  assert.match(html,/<details class="overview-more" id="overview-operations-details">/);
  assert.doesNotMatch(html,/area=puzzle-review/);
  for(const href of ['/?game=draft-run&daily=1','/?game=draft-run&set=powered-cube&daily=1','/?game=draft-run&set=latest&daily=1'])assert.ok(html.includes(href));
  for(const area of ['insights','reports','corpus','users','campaign-links','creator-challenges'])assert.ok(html.includes('?area='+area));
});
test('overview uses Pacific dates including daylight-saving boundaries',()=>{
  assert.deepEqual(overviewWindow(new Date('2026-10-19T02:00:00Z')),{day:'2026-10-18',from:'2026-09-19'});
  assert.equal(overviewWindow(new Date('2026-11-01T08:30:00Z')).day,'2026-11-01');
  assert.equal(overviewWindow(new Date('2026-11-01T09:30:00Z')).day,'2026-11-01');
});
test('return rates weight mature denominators, not cohort percentages',()=>{
  assert.deepEqual(cohortRate([{next_day_returned:1,next_day_mature:2},{next_day_returned:9,next_day_mature:18}],'next_day'),{rate:50,returned:10,mature:20});
  assert.equal(cohortRate([],'next_day').rate,null);
  assert.equal(cohortRate([{next_day_returned:1,next_day_mature:0}],'next_day').rate,null);
  assert.equal(cohortRate([{}],'next_day').rate,null);
});
test('only current verified serving is healthy',()=>{
  assert.equal(servingSummary({ready:true,current:true}).kind,'ready');
  assert.equal(servingSummary({ready:true,current:false}).kind,'unknown');
  assert.equal(servingSummary({state:'failed',current:true}).kind,'warning');
  assert.equal(servingSummary({state:'warming',current:true}).kind,'pending');
  assert.equal(servingSummary({}).kind,'unknown');
});
test('overview is read-only and does not fetch owner membership or cache private data',()=>{
  const js=fs.readFileSync('admin/overview.mjs','utf8');
  assert.doesNotMatch(js,/request\([^\n]*,\s*\{|localStorage|sessionStorage|\/v1\/admin\/team/);
  assert.match(js,/error\?\.status===401\|\|error\?\.status===403/);
});

test('creator summary makes its bounded reporting scope explicit',()=>{
  const js=fs.readFileSync('admin/overview.mjs','utf8');
  assert.ok(js.includes('/v1/admin/creator-challenges?limit=100'));
  assert.ok(js.includes('Most recent 100 challenges.'));
});

test('player activity uses supplied distinct counts rather than adding daily totals',()=>{
  const html=trendsMarkup({weekly:[{label:'current',daily_players:10,daily_completions:18,new_accounts:3},{label:'previous',daily_players:5}],daily:[{label:'2026-12-09',daily_players:7},{label:'2026-12-10',daily_players:8}]});
  assert.match(html,/Daily players · latest day<\/span><strong>8<\/strong>/);
  assert.match(html,/Daily players · 7 days<\/span><strong>10<\/strong>/);
});
test('platform summary keeps exact period-level counts and missing values',()=>{
  const html=platformsMarkup({scope:'daily',from:'2026-11-11',to:'2026-12-10',rows:[{environment:'all',platform:'all',active_player_ids:1234,completing_player_ids:987,run_completions:1500}],adoption:[],transitions:[]});
  assert.match(html,/Active player IDs<\/span><strong>1,234<\/strong>/);
  assert.match(html,/Completing player IDs<\/span><strong>987<\/strong>/);
  const missing=platformsMarkup({scope:'daily',from:'2026-11-11',to:'2026-12-10',rows:[],adoption:[],transitions:[]});
  assert.match(missing,/Active player IDs<\/span><strong>Unavailable<\/strong>/);
});

test('activity chart plots only measured points and formats calendar dates',()=>{
  const points=[{date:'2026-12-01',value:10},{date:'2026-12-02',value:null},{date:'2026-12-03',value:0},{date:'2026-12-04',value:12}];
  const html=activityChart(points);
  assert.equal((html.match(/<rect /g)||[]).length,3);
  assert.match(html,/Dec 3, 2026: 0 Completing player IDs/);
  assert.doesNotMatch(html,/Dec 2, 2026: 0/);
  assert.match(activityChart([{date:'2026-12-01',value:null}]),/No measured periods/);
  assert.equal(dateLabel('2026-12-01'),'Dec 1, 2026');
});
test('period and metric selection use the returned aggregate, not summed daily distinct counts',()=>{
  const data={scope:'daily',rows:[{period:'day',period_start:'2026-12-01',environment:'all',platform:'all',completing_player_ids:12,active_player_ids:13},{period:'week',period_start:'2026-11-30',environment:'all',platform:'all',completing_player_ids:20,active_player_ids:23}]};
  const html=platformTrendsMarkup(data,'all','all','week','active_player_ids');
  assert.match(html,/Nov 30, 2026: 23 Active player IDs/);
  assert.doesNotMatch(html,/Dec 1, 2026: 13/);
  assert.match(html,/Trend data and attribution details/);
});
