import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {adminArea,overviewMarkup,overviewWindow,cohortRate,servingSummary,trendsMarkup,platformsMarkup,activityChart,platformTrendsMarkup,dateLabel,activityMarkup,overviewCounts,compactPlatformMarkup} from '../admin/overview.mjs';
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
test('overview contains only the three activity blocks and no duplicate tool navigation',()=>{
  const html=overviewMarkup();
  assert.match(html,/<h1>Overview<\/h1>/);
  assert.ok(html.indexOf('id="overview-trends-heading"') < html.indexOf('id="overview-retention-heading"'));
  assert.match(html,/id="overview-activity-panel"/);
  assert.doesNotMatch(html,/overview-operations-details|overview-sponsor-details|overview-campaigns|overview-tools|area=puzzle-review|area=team/);
  const activity=activityMarkup();
  assert.match(activity,/<option value="30" selected>/);
  assert.doesNotMatch(activity,/overview-platform-scope|overview-platform-measure/);
  assert.match(activityMarkup({detailed:true}),/overview-platform-scope/);
  assert.match(activityMarkup({detailed:true}),/overview-platform-measure/);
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

test('Overview requests no redundant operational or acquisition summaries',()=>{
  const js=fs.readFileSync('admin/overview.mjs','utf8').split('export async function renderOverview')[1];
  assert.doesNotMatch(js,/player-reports\/summary|\/overview\/health|creator-challenges|campaign-performance|summary_only|sponsor-inventory/);
});
test('fixed player totals and compact platform rows use exact distinct aggregate counts',()=>{
  const trends={weekly:[{label:'current',daily_players:10},{label:'previous',daily_players:5}],daily:[{label:'2026-12-09',daily_players:7},{label:'2026-12-10',daily_players:8}]};
  const data={from:'2026-11-11',to:'2026-12-10',rows:[{environment:'all',platform:'all',completing_player_ids:24,run_completions:50},{environment:'all',platform:'web',completing_player_ids:20},{environment:'all',platform:'ios',completing_player_ids:12}]};
  const html=overviewCounts(trends,data);
  assert.match(html,/Daily players · 30 days<\/span><strong>24<\/strong>/);
  assert.match(html,/Daily players · 7 days<\/span><strong>10<\/strong>/);
  assert.match(html,/\+100\.0% vs previous 7 days/);
  assert.match(overviewCounts(trends,null),/Daily players · 30 days<\/span><strong>Unavailable<\/strong>/);
  const compact=compactPlatformMarkup(data);
  assert.match(compact,/<th scope="row">Total<\/th><td>24<\/td>/);
  assert.match(compact,/<th scope="row">Unknown<\/th><td>Unavailable<\/td>/);
  assert.doesNotMatch(compact,/Cross-platform play|attribution|Starts, completion/);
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

test('delivery reporting distinguishes missing measurements, empty populations and no failures',async()=>{
  const {pickDeliveryText}=await import('../admin/overview.mjs');
  assert.match(pickDeliveryText(null),/unavailable/);
  assert.match(pickDeliveryText({picks:'0'}),/No picks/);
  assert.equal(pickDeliveryText({picks:'2057',failures:'0',failure_pct:'0',recovery_pct:null}),'0 of 2,057 reported picks failed on the first attempt (0%).');
});

test('placement forecasts withhold sparse data, handle bookings and escape acquisition labels',async()=>{
 const {inventoryForecast,trafficMarkup,durationLabel}=await import('../admin/overview.mjs');
 assert.equal(durationLabel(null),'Unavailable');
 assert.equal(durationLabel(0),'0 sec');
 assert.equal(durationLabel(45.4),'45 sec');
 assert.equal(durationLabel(93),'1 min 33 sec');
 assert.equal(durationLabel(120),'2 min');
 assert.equal(durationLabel(3900),'1 hr 5 min');
 const row={slot:'home_banner',platform:'web',gross:140,visible:70,reach:21,days:7,reserved:5,daily:Array.from({length:7},()=>({day:'2026-12-01',visible:10}))};
 const bookedOnly={slot:'format_home:mixed',platform:'all',checks:null,gross:null,visible:null,reach:null,days:null,reserved:12,daily:[]};
 assert.deepEqual(inventoryForecast(row,7),{projected:600,available:500,cautious:250});
 assert.equal(inventoryForecast({...row,days:6},7),null);
 assert.equal(inventoryForecast({...row,reach:9},7),null);
 const html=trafficMarkup({
  from:'2026-12-01',to:'2026-12-07',internal_only:true,
  visits:[row,bookedOnly],
  traffic:{
   periods:[
    {current_window:true,views:350,screen_visits:50,visitors:100,repeat_visitors:50,sessions:150,seconds:142.35,games:80,browser_games:60,starts:100,finishes:80},
    {current_window:false,views:200,screen_visits:0,visitors:100,repeat_visitors:40,sessions:100,seconds:90,games:80,browser_games:60,starts:100,finishes:70},
   ],
   breakdown:[{kind:'source',label:'<img>',n:20}],
  },
 },'all','web');
 assert.match(html,/&lt;img&gt;/);
 assert.match(html,/600/);
 assert.match(html,/350/);
 assert.match(html,/Page views \(web\)/);
 assert.match(html,/Active time per measured session \(web\)<\/th><td>2 min 22 sec<\/td><td>1 min 30 sec<\/td><td>\+58\.2%<\/td>/);
 assert.match(html,/Returning visitors \(web\)<\/th><td>50%<\/td><td>40%<\/td><td>\+10\.0 pp<\/td>/);
 assert.match(html,/Home, result and leaderboard screen visits<\/th><td>50<\/td><td>0<\/td><td>New activity<\/td>/);
 assert.match(html,/Regular home<\/th><td>Unavailable<\/td><td>Unavailable<\/td><td>12<\/td>/);
 assert.doesNotMatch(html,/NaN|<img>|Infinity/);
});
