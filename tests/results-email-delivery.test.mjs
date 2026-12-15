import test from 'node:test';
import assert from 'node:assert/strict';
import {resultsDeliveryConfiguration,resultsEmailContent,dispatchResultsEmail,resultsEmailRoute,weeklyEmailEngagement} from '../worker/results-email-delivery.mjs';

const env={PACK1_RESULTS_EMAIL_ENABLED:'1',PACK1_RESULTS_RESEND_API_KEY:'re_fixture',PACK1_RATE_LIMIT_SECRET:'fixture-signing-key-at-least-32-characters',
 PACK1_RESULTS_RESEND_WEBHOOK_SECRET:'whsec_fixture',PACK1_RESULTS_SENDER_NAME:'Fixture',PACK1_RESULTS_SENDER_EMAIL:'fixture@example.invalid',PACK1_RESULTS_POSTAL_ADDRESS:'Synthetic postal footer'};
test('delivery requires its own switch, sender, postal footer, provider and signing configuration',async()=>{
 assert.deepEqual(resultsDeliveryConfiguration(env),{ready:true,active:true});
 assert.equal(resultsDeliveryConfiguration({...env,PACK1_RESULTS_EMAIL_ENABLED:'0'}).active,false);
 for(const key of Object.keys(env).filter(k=>k!=='PACK1_RESULTS_EMAIL_ENABLED'))assert.equal(resultsDeliveryConfiguration({...env,[key]:''}).active,false,key);
 assert.deepEqual(await dispatchResultsEmail(()=>{throw Error('must not query');},{env:{}}),{active:false});
});
test('personal digests contain only the recipient numerical standings and preserve weekly/season scoring labels',()=>{
 const campaign={kind:'week',subject:'Your week',start_date:'2026-11-16',end_date:'2026-11-22'};
 const value=resultsEmailContent(campaign,[{environment:'mixed',rank:7,score:68.3,days:4,display_name:'Never include a name',profile_key:'private-profile'}]);
 assert.match(value.text,/#7 · 68.3 weekly score · 4 Dailies/);assert.match(value.text,/best three Dailies/);
 assert.doesNotMatch(value.html+value.text,/Never include a name|private-profile/);
 assert.match(value.text,/Daily reminder setting is separate/);
 assert.equal(resultsEmailContent(campaign,[]),null);
 assert.match(resultsEmailContent({...campaign,kind:'season'},[{environment:'latest',rank:1,score:80,days:20}]).text,/season rating/);
});
test('news is escaped plain text with no HTML or recipient interpolation',()=>{
 const value=resultsEmailContent({kind:'news',subject:'News <title>',body:'<script>bad()</script>\n\nA second paragraph.'});
 assert.doesNotMatch(value.html,/<script>|<title>/);assert.match(value.html,/&lt;script&gt;/);assert.match(value.html,/<p>A second paragraph\.<\/p>/);
});
test('Pack One Weekly links the verified edition and tracks only the site CTA; legacy, season and news content remain separate',()=>{
 const body='https://www.patreon.com/posts/123456';
 const campaign={kind:'week',subject:'Pack One Weekly: Week ending Dec 13, 2026',body,start_date:'2026-12-07',end_date:'2026-12-13'};
 const rows=[{environment:'mixed',rank:7,score:68.3,days:4,display_name:'Never include a name'}];
 const value=resultsEmailContent(campaign,rows);
 assert.match(value.text,/Pack One Weekly/);assert.match(value.text,/Pack One Weekly and season results emails/);assert.match(value.text,/Dec 7, 2026 to Dec 13, 2026/);
 assert.ok(value.text.includes(body));assert.ok(value.html.includes('href="'+body+'"'));
 assert.match(value.text,/utm_source=newsletter&utm_medium=email&utm_campaign=weekly-2026-12-07/);
 assert.match(value.html,/utm_source=newsletter&amp;utm_medium=email&amp;utm_campaign=weekly-2026-12-07/);
 assert.doesNotMatch(value.text+value.html,/Never include a name/);
 assert.equal(resultsEmailContent(campaign,[]),null);
 for(const bad of ['https://evil.example/posts/123','https://www.patreon.com/posts/123?x=1','https://www.patreon.com/posts/123\n'])assert.doesNotMatch(resultsEmailContent({...campaign,body:bad},rows).html,/Read the full weekly recap/);
 assert.doesNotMatch(resultsEmailContent({...campaign,kind:'season'},rows).text,/utm_source|Patreon/);
});
test('weekly generation waits until Monday noon Central, uses Tuesday grace, and never alters 10 a.m. season generation',async()=>{
 const run=async clock=>{
  const seen=[];await dispatchResultsEmail(async(sql,p)=>{seen.push({sql,p});return {rows:sql==='SELECT 1 FROM results_launch WHERE singleton AND launch_at<=now()'?[{}]:sql.includes('RETURNING verified_at')?[{verified_at:'fixture'}]:[]};},{env,clock:Date.parse(clock)});return seen;
 };
 for(const [clock,start,end] of [['2026-11-23T18:00:00Z','2026-11-16','2026-11-22'],['2026-06-15T17:00:00Z','2026-06-08','2026-06-14'],['2026-11-24T06:00:00Z','2026-11-16','2026-11-22']]){
  const seen=await run(clock),week=seen.find(x=>x.sql.includes("SELECT $1,'week','approved'"));
  assert.deepEqual(week.p,['week:'+start,start,end]);
  assert.match(week.sql,/r.started_at/);assert.match(week.sql,/w.week_end=\$3::date AND w.state='verified'/);
  assert.match(week.sql,/w.verified_at<=now\(\)/);assert.match(week.sql,/ON CONFLICT\(campaign_key\) DO NOTHING/);
 }
 for(const clock of ['2026-11-23T17:59:00Z','2026-11-25T18:00:00Z','2026-06-15T16:59:00Z']){
  assert.ok(!(await run(clock)).some(x=>x.sql.includes("SELECT $1,'week','approved'")));
 }
 const skipped=await run('2026-11-25T18:00:00Z');
 assert.deepEqual(skipped.find(x=>x.sql.includes("SELECT $1,'week','cancelled'")).p,['week:2026-11-16','2026-11-16','2026-11-22']);
 assert.match(skipped.find(x=>x.sql.includes("SELECT $1,'week','cancelled'")).sql,/weekly-recap-not-verified/);
 const ten=await run('2026-11-23T16:00:00Z');
 assert.ok(ten.some(x=>x.sql.includes("SELECT 'season:'")));assert.ok(!ten.some(x=>x.sql.includes("SELECT $1,'week','approved'")));
});
test('weekly engagement report is limited to four editions and exposes only aggregate fields',async()=>{
 const rows=[{tracked_visits:12,unsubscribed:1,edition_status:'campaign'}];
 assert.equal(await weeklyEmailEngagement(async sql=>{
  assert.match(sql,/LIMIT 4/);assert.match(sql,/acquisition_touch/);assert.match(sql,/count\(DISTINCT nullif/);assert.match(sql,/session_id/);assert.match(sql,/weekly-recap-not-verified/);assert.doesNotMatch(sql,/returning_players/);
  assert.match(sql,/interval '7 days'/);assert.match(sql,/unsubscribe link/);
  return {rows};
 }),rows);
});
test('the private scheduler refuses absent identity and does not dispatch stale invocations',async()=>{
 const deps={query:()=>{throw Error('must not query');},json:Response.json,readJson:r=>r.json(),trigger:()=>null};
 await assert.rejects(resultsEmailRoute(new Request('https://fixture.invalid/internal/results-email',{method:'POST',body:'{}'}),deps),/identity required/);
 const response=await resultsEmailRoute(new Request('https://fixture.invalid/internal/results-email',{method:'POST',body:'{}'}),{...deps,trigger:()=>({scheduledAt:'2026-01-01T00:00:00Z'})});
 assert.deepEqual(await response.json(),{ok:true,stale:true});
});
