import test from 'node:test';
import assert from 'node:assert/strict';
import {shareFunnelMarkup} from '../admin/share-funnel-view.mjs';
test('preserves the full existing result-share funnel rather than just the two Overview figures',()=>{
 const html=shareFunnelMarkup({share_funnel:{share_cohort:'web',finishers:50,sharers:10,share_pct:20,arrivals:18,visitors:14,
   starts:9,completions:6,dated_arrivals:4,start_pct:50,completion_pct:66.7,image_shares:3}});
 for(const text of ['50','20.0%','18','14','9','6','4','66.7%','Image shares','Website Daily finishers','App copies','App share attempts','Android can confirm copies'])
   assert.ok(html.includes(text),text);
});
test('unavailable sharing metrics are not reported as zero',()=>{
 assert.match(shareFunnelMarkup({}),/unavailable/);
 assert.match(shareFunnelMarkup({share_funnel:{arrivals:0}}),/0/);
 assert.match(shareFunnelMarkup({share_funnel:{arrivals:0}}),/Unavailable/);
});

test('old mixed-platform rates remain unavailable during a staggered deployment',()=>{
 const old=shareFunnelMarkup({share_funnel:{finishers:40,sharers:2,share_pct:5}});
 assert.doesNotMatch(old,/5.0%/);
 assert.match(old,/Website sharing rate<\/span><strong>Unavailable/);
 const current=shareFunnelMarkup({share_funnel:{share_cohort:'web',app_copies:0,app_share_attempts:5}});
 assert.match(current,/App copies<\/span><strong>0/);
 assert.match(current,/App share attempts<\/span><strong>5/);
});

test('first starts, matched visits and mature return cohorts use independent denominators',()=>{
 const html=shareFunnelMarkup({share_funnel:{arrivals:19,visitors:8,first_daily_players:6,converted_visitors:4,first_daily_finishes:3,
   week_eligible:0,week_returns:0,next_day_eligible:2,next_day_returns:0,android_chooser_opens:3,ios_shares:0,
   share_paths:[{origin:'latest',destination:'mixed',scope:'all_three',attempts:10}]}});
 for(const value of ['4 of 8 (50.0%)','3 of 6 (50.0%)','0 of 2 (0.0%)','All three from Latest Set → Regular','prove delivery'])assert.ok(html.includes(value),value);
 assert.match(html,/within 7 days<\/span><strong>Unavailable/);
 assert.doesNotMatch(html,/0 of 0|all_three|NaN|Infinity/);
});
