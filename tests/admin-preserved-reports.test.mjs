import test from 'node:test';
import assert from 'node:assert/strict';
import {habitsDetailsMarkup} from '../admin/habits-details.mjs';
import {youtubeReportMarkup} from '../admin/youtube-details.mjs';

test('restores distinct rolling seven-day Daily activity and the lifetime 3-in-7 cohort status',()=>{
 const markup=habitsDetailsMarkup({cohorts:[{
   source:'reddit',campaign:'launch',cohort_people:8,
   next_day_rate:50,next_day_returned:2,next_day_mature:4,next_day_immature:4,
   seven_day_rate:25,seven_day_returned:1,seven_day_mature:4,seven_day_immature:4,
   three_in_seven_rate:25,three_in_seven_reached:1,three_in_seven_mature:4,three_in_seven_immature:4,
   ever_three_in_seven_rate:37.5,ever_three_in_seven_people:3
 }],daily_health:[{day:'2026-11-19',people:9},{day:'2026-11-20',people:11}]});
 for(const term of ['Ever 3-in-7','37.5%','3 of 8 ever reached 3-in-7','4 still waiting','Rolling seven-day activity','2026-11-20','11','three different days'])
  assert.ok(markup.includes(term),term);
 assert.match(markup,/Within 7 days/);
});
test('habits details show empty results without claiming that a missing report is zero',()=>{
 const markup=habitsDetailsMarkup({cohorts:[],daily_health:[]});
 assert.match(markup,/No first-Daily cohorts/);
 assert.match(markup,/No rolling-week data/);
 assert.ok(!markup.includes('0%'));
});
test('habits details safely escape campaign names',()=>{
 const markup=habitsDetailsMarkup({cohorts:[{source:'reddit',campaign:'<img src=x>',cohort_people:1}]});
 assert.ok(!markup.includes('<img src=x>'));
 assert.match(markup,/&lt;img/);
});

test('YouTube detail keeps format, view seconds, retention checkpoints, shares and subscribers',()=>{
 const markup=youtubeReportMarkup({configured:true,generated_at:'2026-11-22T18:00:00Z',
  engaged_views_available:true,retention_points:['3s','9s','15s','end'],
  videos:[{published_at:'2026-11-22',title:'Which Would You Draft?',format:'debate',views:1000,engaged_views:620,
    average_view_seconds:13,average_view_pct:65,likes:40,shares:5,subscribers_gained:3,
    retention:{'3s':92.5,'9s':77.5,'15s':62.5,end:52.5}},
   {title:'72 of 97 missed this pick',format:'narrated',views:5,retention:{'3s':81,'9s':null,end:104.2}}]});
 assert.ok(markup.includes('Narrated Short'));
 assert.match(markup,/<th>Still watching at 15s<\/th><th>Still watching near the end<\/th>/);
 assert.match(markup,/<td>81\.0%<\/td><td>Unavailable<\/td><td>N\/A<\/td><td>104\.2%<\/td>/,'not reported and past the end stay distinct');
 for(const term of ['Debate Short','13s','92.5%','77.5%','62.5%','Subscribers gained','Shares','3','Full YouTube report','2026-11-22','Lifetime views','Analytics views','not a real-time today count'])
  assert.ok(markup.includes(term),term);
});
test('YouTube detail separates Shorts with no retention data from failed requests',()=>{
 const show=(...videos)=>youtubeReportMarkup({configured:true,retention_points:['3s','end'],videos});
 const quiet=show({title:'Few views',views:4,retention:null,retention_status:'not_reported'});
 assert.match(quiet,/<td>Not reported<\/td><td>Not reported<\/td>/);
 assert.doesNotMatch(quiet,/role="alert"/);
 const broken=show({title:'A',retention:null,retention_status:'failed',retention_http_status:403},{title:'B',retention:null,retention_status:'failed',retention_http_status:null});
 assert.match(broken,/<td>Request failed<\/td>/);
 assert.match(broken,/role="alert">Couldn’t load “still watching” data for 2 Shorts \(YouTube error 403\)\./);
});

test('YouTube fallback does not invent engaged views or missing retention',()=>{
 const markup=youtubeReportMarkup({configured:true,engaged_views_available:false,retention_points:['3s'],
  videos:[{title:'Short <script>',format:'daily_generic',views:7,engaged_views:null,average_view_seconds:null,retention:null}]});
 assert.ok(markup.includes('Unavailable'));
 assert.match(markup,/<td>Unavailable<\/td><td>Unavailable<\/td><td>Unavailable<\/td><td>Unavailable<\/td>/);
 assert.ok(!markup.includes('<script>'));
 assert.ok(markup.includes('&lt;script&gt;'));
});
test('YouTube disconnected and empty reports have clear states',()=>{
 assert.match(youtubeReportMarkup({configured:false}),/not connected/);
 assert.match(youtubeReportMarkup({configured:true,videos:[]}),/No Shorts/);
});

test('YouTube quick report uses lifetime statistics, including true zero, independently of delayed Analytics',()=>{
 const markup=youtubeReportMarkup({configured:true,statistics_available:true,analytics_available:true,
 latest_channel_day:{day:'2026-12-09',views:12},generated_at:'2026-12-11T18:00:00Z',since:'2026-10-12',until:'2026-12-11',
 videos:[{title:'New Short',lifetime_views:2,lifetime_likes:0,views:null,likes:null,engaged_views:null,average_view_pct:null}]});
 assert.match(markup,/New Short<\/th><td>2<\/td><td>Unavailable<\/td><td>Unavailable<\/td><td>0<\/td>/);
 assert.match(markup,/Dec 9, 2026 · 12 views/);
 assert.match(markup,/Not a real-time today count/);
 assert.match(markup,/Retrieved Dec 11, 2026/);
});
