import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=path=>readFileSync(path,'utf8');

test('admin subpage styles are scoped and do not alter the Overview renderer',()=>{
  const html=read('admin/index.html');
  const css=read('admin/subpages.css');
  assert.match(html,/subpages\.css\?v=/);
  for(const cls of ['admin-insights','admin-corpus','campaign-link-builder','player-reports','admin-team','admin-players','admin-growth','admin-publishing'])
    assert.ok(css.includes('.'+cls),cls);
  assert.doesNotMatch(css,/\.admin-overview\s*\{/);
  assert.match(read('admin/overview.mjs'),/Current game-date activity/);
});

test('Puzzle Performance is focused on picks and keeps its existing filters',()=>{
  const js=read('admin/admin.mjs');
  assert.match(js,/Performance/);
  assert.match(js,/Puzzle Performance/);
  assert.doesNotMatch(js,/id="habit-cohorts"|id="youtube-shorts"/);
  assert.match(js,/insights-breakdown/);
  assert.match(js,/\['difficulty','pick'\]\.includes\(dimension\)/);
  for(const id of ['filters','csv','reviews','status'])
    assert.ok(js.includes('id="'+id+'"'),id);
  assert.match(js,/First answers/);
  assert.match(js,/Current corpus/);
});

test('Corpus distinguishes health from serving and avoids presenting unavailable cache as zero',()=>{
  const js=read('admin/corpus.mjs');
  assert.match(js,/serving_cache_current===false/);
  assert.match(js,/servingTotal=servingUnavailable\?'Unavailable'/);
  assert.match(js,/Live sets needing quality attention/);
  assert.match(js,/Serving decisions · all sets/);
  assert.match(js,/Serving snapshot passed, but check is no longer current/);
  for(const id of ['corpus-readiness','corpus-rows','corpus-detail','corpus-status'])
    assert.ok(js.includes('id="'+id+'"'),id);
});

test('Publishing pages distinguish ready tracking links from unpublished vanity previews',()=>{
  const js=read('admin/campaign-links.mjs');
  assert.match(js,/usable immediately with no publishing/);
  assert.match(js,/only ready to distribute after the Publish step/);
  assert.match(js,/Open live vanity URL/);
  assert.match(js,/encodeURIComponent\(entry\.slug\)/);
  assert.match(js,/No forced tracking/);
  for(const id of ['campaign-link-form','tracked-url','vanity-url','publish-campaign','creator-source-form','publish-creator'])
    assert.ok(js.includes('id="'+id+'"'),id);
});

test('Creator listings show performance separately from publication health',()=>{
  const js=read('admin/campaign-links.mjs');
  assert.match(js,/creator-challenge-metrics/);
  assert.match(js,/creatorSummary\.replaceChildren/);
  assert.match(js,/Needs publication attention/);
  assert.match(js,/challenge\.completions\?\?challenge\.attempts\?\?0/);
  assert.match(js,/most recent 100 challenges/);
  assert.match(js,/Detailed results and publication dates/);
  for(const action of ['data-resume-publish','data-resume-retire','data-copy-public','data-copy-tracked','data-show-kit','data-retire'])
    assert.ok(js.includes(action),action);
});

test('Moderation foregrounds report evidence and keeps technical details available',()=>{
  const js=read('admin/player-reports.mjs');
  assert.match(js,/player-report-primary/);
  assert.match(js,/player-report-technical/);
  assert.match(js,/Reports on this decision/);
  assert.match(js,/Technical details and scoring evidence/);
  assert.match(js,/Reports to review/);
  assert.match(js,/Hide public identity/);
  assert.match(js,/expected_status:prior/);
});

test('Owner Settings summarizes genuine access records and preserves invitation safeguards',()=>{
  const js=read('admin/team.mjs');
  assert.match(js,/invitations\.filter\(inv=>state\(inv\)==='Pending'\)/);
  assert.match(js,/Administrators \(including Owner\)/);
  assert.match(js,/No email is sent/);
  assert.match(js,/See who can manage Pack One/);
  assert.match(js,/Email verified/);
  assert.match(js,/Access history/);
  for(const selector of ['admin-invite-form','admin-invite-result','team-status','data-revoke-invite','data-revoke-member'])
    assert.ok(js.includes(selector),selector);
});

test('admin startup does not wait on guest migrations and exposes its loading stage',()=>{
  const js=read('admin/admin.mjs');
  assert.match(js,/async function adminAccountSession\(\)/);
  assert.match(js,/growthBase\+'\/v1\/account\/session'/);
  assert.match(js,/AbortSignal\.timeout\(12000\)/);
  assert.match(js,/session=await adminAccountSession\(\)/);
  assert.match(js,/showLoading\(area==='insights'\?'Loading Insights…'/);
  assert.match(js,/code:'admin_session_timeout'/);
});

test('Insights bounds the initial history window without overriding explicit dates',()=>{
  const source=read('admin/admin.mjs');
  assert.match(source,/function defaultInsightsRange\(\)/);
  assert.match(source,/params\.has\('from'\)\|\|params\.has\('to'\)/);
  assert.match(source,/timeZone:'America\/Los_Angeles'/);
  assert.match(source,/date\.setUTCDate\(date\.getUTCDate\(\)-6\)/);
  assert.match(source,/Change the dates or other filters/);
});

test('Insights replaces impossible disagreement boolean with a full trophy-support distribution',()=>{
  const js=read('admin/admin.mjs');
  assert.match(js,/How strongly the model supports the trophy pick/);
  assert.match(js,/TROPHY_SUPPORT_BRACKETS=\['20–39','40–59','60–79','80–100'\]/);
  assert.match(js,/supportBracketRows\(report\.groups\.filter/);
  assert.match(js,/trophy card’s model-implied credit/);
  assert.doesNotMatch(js,/When the model questions the trophy pick/);
});

test('dedicated admin pages reuse existing authorized reports without private telemetry',()=>{
  const players=read('admin/players.mjs'),growth=read('admin/growth.mjs'),publishing=read('admin/publishing.mjs');
  const root=read('admin/admin.mjs'),overview=read('admin/overview.mjs');
  for(const area of ['players','growth','publishing'])assert.ok(root.includes("area==='"+area+"'"));
  assert.match(read('admin/index.html'),/id="admin-primary-nav"/);
  assert.match(overview,/overview-retention-heading/);
  assert.match(overview,/First-time Daily players/);
  assert.match(players,/next_day_mature|next_day/);
  assert.match(players,/seven_day_mature|seven_day/);
  assert.match(players,/First completed Daily/);
  assert.match(growth,/campaign-performance/);
  assert.match(read('admin/campaign-retention.mjs'),/seven_day_mature/);
  assert.match(growth,/YouTube Shorts/);
  assert.match(read('admin/youtube-details.mjs'),/average_view_seconds|subscribers_gained/);
  assert.match(read('admin/share-funnel-view.mjs'),/share_pct|dated_arrivals|completion_pct/);
  assert.match(read('admin/habits-details.mjs'),/ever_three_in_seven_people|daily_health/);
  assert.match(publishing,/renderResultsEmailCampaigns/);
  assert.match(publishing,/Pack One news on/);
  assert.doesNotMatch(players+growth+publishing,/localStorage|sessionStorage/);
});

// Copy-only changes must not strip controls or introduce a second reporting system.
test('admin presentation keeps working reports and puts existing status first',()=>{
 const overview=read('admin/overview.mjs'),growth=read('admin/growth.mjs');
 const publishing=read('admin/publishing.mjs'),corpus=read('admin/corpus.mjs');
 assert.match(overview,/overview-trends-heading/);
 assert.match(growth,/How these numbers are counted/);
 assert.doesNotMatch(growth,/<h2>Promotion tools<\/h2>/);
 assert.match(publishing,/<h2>Channels<\/h2>/);
 assert.doesNotMatch(publishing,/What is publishing\?|renderLab|pack-one-lab/);
 assert.match(corpus,/inventorySection.before\(summarySection\)/);
 for(const id of ['corpus-rows','corpus-readiness','corpus-detail'])assert.ok(corpus.includes(id));
 assert.doesNotMatch(overview+growth+publishing+corpus,/\/v1\/admin\/player-lifecycle/);
});
