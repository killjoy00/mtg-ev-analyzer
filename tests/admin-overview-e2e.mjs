// Included by admin-e2e.mjs so the existing protected E2E workflow runs this.
// Only synthetic local fixtures; no live accounts or production requests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ADMIN_API_VERSION} from '../admin-api-contract.mjs';

export async function runOverviewChecks(browser) {
  const page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[],requests=[];
  let role='owner',sponsorships=false,failTrends=0,holdActivity=false,held=null;
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('pack1-auth-session-v1','synthetic-overview-session'));
  await page.route('**/v1/account/session',route=>route.fulfill({json:{user:{id:'11111111-1111-4111-8111-111111111111',email:'overview@example.invalid'}}}));
  await page.route('**/v1/account/signout',route=>route.fulfill({json:{ok:true}}));
  await page.route(/\/health\?quick=1$/,route=>route.fulfill({headers:{'x-pack1-admin-api-version':String(ADMIN_API_VERSION)},json:{ok:true,admin_api_version:ADMIN_API_VERSION}}));
  await page.route('**/v1/admin/**',async route=>{
    const request=route.request(),url=new URL(request.url()),path=url.pathname;
    requests.push({path,method:request.method(),query:url.search});
    if(path==='/v1/admin/access')return route.fulfill({json:{ok:true,role,sponsorships}});
    if(path==='/v1/admin/overview/trends')return route.fulfill({status:failTrends||200,json:failTrends?{error:'Synthetic trends outage'}:{daily:[{label:'2026-10-23',completed_runs:8,daily_players:7}],weekly:[{label:'current',observed_players:20,completed_runs:28,daily_players:14,daily_completions:20,new_accounts:7,answers:50,trophy_matches:25},{label:'previous',observed_players:10,completed_runs:14,daily_players:7,daily_completions:10,new_accounts:3,answers:40,trophy_matches:16}]}});
    if(path==='/v1/admin/overview/membership-platforms')return route.fulfill({json:{
      stages:[{platform:'all',basis:'all',offer_people:10,click_people:4,checkout_people:3,connection_people:1,connected_people:1,restore_people:1,verification_people:2,cancelled_people:1,failed_people:0}],
      followups:[{platform:'all',basis:'all',offer_cohort:10,mature:5,clicked:3,attempted:2,verification_marker:1,patreon_activation:1,apple_observation:0,play_observation:0,any_provider_observation:1}]
    }});
    if(path==='/v1/admin/overview/platform-cohorts')return route.fulfill({json:{rows:[
      {kind:'first_start',platform:'all',cohort_people:10,conversion_mature:5,conversion_completed:3},
      {kind:'first_start',platform:'web',cohort_people:10,conversion_mature:5,conversion_completed:3},
      {kind:'first_completion',platform:'all',cohort_people:3,next_day_mature:3,next_day_returned:2,seven_day_mature:2,seven_day_returned:1,three_in_seven_mature:2,three_in_seven_reached:1},
      {kind:'first_completion',platform:'ios',cohort_people:3,next_day_mature:3,next_day_returned:2,seven_day_mature:2,seven_day_returned:1,three_in_seven_mature:2,three_in_seven_reached:1},
    ]}});
    if(path==='/v1/admin/overview/sponsor-inventory'&&url.searchParams.get('detail')==='traffic'){
      return route.fulfill({json:{internal_only:true,from:url.searchParams.get('from'),to:url.searchParams.get('to'),
        traffic:{periods:[{current_window:true,views:12345,visitors:1000}],breakdown:[{kind:'country',label:'US',n:100}]},
        visits:[{platform:'all',slot:'home_banner',checks:120,gross:100,reach:40,days:7,visible:60}] }});
    }
    if(path==='/v1/admin/overview/sponsor-inventory')return route.fulfill({json:{from:url.searchParams.get('from'),to:url.searchParams.get('to'),internal_only:true,social:[{channel:'bluesky',status:'not_configured',complete:false,metrics:{}},{channel:'youtube',status:'available',complete:true,publications:4,observed_publications:4,metrics:{views:2,likes:0}}],
      planning:{available:false,reason:'Insufficient coverage'},measured_in_app_slots:['home_banner','presenting_home','leaderboard','format_home:mixed','daily_result:mixed'],rows:[{stage:'presenting_home',environment:'all',platform:'all',opportunities:3,player_ids:3,membership_eligible:2,eligible_player_ids:2,ad_free:1,blocked:0,unknown:0},{stage:'leaderboard',environment:'all',platform:'all',opportunities:2,player_ids:2,membership_eligible:0,eligible_player_ids:0,ad_free:2,blocked:0,unknown:0},{stage:'format_home',environment:'all',platform:'all',opportunities:7,membership_eligible:3,ad_free:1,blocked:1,unknown:2},{stage:'result',environment:'all',platform:'all',opportunities:5,membership_eligible:2,ad_free:1,blocked:1,unknown:1}]}});
    if(path==='/v1/admin/overview/platform-trends')return route.fulfill({json:{rows:[{period:'day',period_start:'2026-10-19',environment:'all',platform:'all',starts:5,completions:4,active_player_ids:3,completing_player_ids:3},{period:'week',period_start:'2026-10-19',environment:'all',platform:'all',starts:5,completions:4,active_player_ids:3,completing_player_ids:3,returning_daily_identities:1}],coverage:{first_start_stamp:'2026-10-20'}}});
    if(path==='/v1/admin/overview/platforms'){
      if(holdActivity)await new Promise(resolve=>{held=resolve;});
      return route.fulfill({json:{from:url.searchParams.get('from'),to:url.searchParams.get('to'),scope:url.searchParams.get('scope'),adoption:[{environment:'all',total_identities:4,web_only_observed:1,native_only_observed:1,web_and_native:1,unknown_only:1,ios_and_android:0,with_unknown:1}],transitions:[],rows:[
      {environment:'all',platform:'all',run_starts:7,run_completions:50,completing_player_ids:24,observed_resumed_runs:2,completed_start_cohort:5,completing_linked_or_guest_identities:4},
      {environment:'all',platform:'web',run_starts:5,run_completions:2,completed_start_cohort:4,completing_linked_or_guest_identities:2},
      {environment:'all',platform:'ios',run_starts:0,run_completions:2,completed_start_cohort:0,completing_linked_or_guest_identities:2},
      {environment:'all',platform:'unknown',run_starts:2,run_completions:1,completed_start_cohort:1,completing_linked_or_guest_identities:1},
      {environment:'mixed',platform:'all',run_starts:4,run_completions:3,completed_start_cohort:3,completing_linked_or_guest_identities:3},
      {environment:'mixed',platform:'web',run_starts:3,run_completions:1,completed_start_cohort:2,completing_linked_or_guest_identities:1},
      {environment:'mixed',platform:'ios',run_starts:0,run_completions:1,completed_start_cohort:0,completing_linked_or_guest_identities:1},
      {environment:'mixed',platform:'unknown',run_starts:1,run_completions:1,completed_start_cohort:1,completing_linked_or_guest_identities:1},
    ]}});}
    if(path==='/v1/admin/overview/health')return route.fulfill({json:{day:'2026-10-24',dailies:['mixed','powered-cube','latest'].map(environment=>({environment,scheduled:true,picks:8})),serving:{cache_current:true,revision:'12'},attention:{failed_publications:1,urgent_reports:1}}});

    if(path==='/v1/admin/player-reports/summary')return route.fulfill({json:{summary:{decisions:{open:3,broken_open:1},profiles:{open:2}}}});
    if(path==='/v1/admin/measurements') {
      if(url.searchParams.get('section')==='pick_delivery')return route.fulfill({json:{pick_delivery:{picks:1000,failures:8,recovered:6,failure_pct:0.8,recovery_pct:75}}});
      return route.fulfill({json:{summary:{players:35,completed_runs:6,runs:9},share_funnel:{arrivals:20,starts:12,start_pct:60}}});
    }
    if(path==='/v1/admin/measurements/habits')return route.fulfill({json:{habit_metrics:{cohorts:[{source:'reddit',campaign:'launch',cohort_people:10,next_day_returned:3,next_day_mature:8,seven_day_returned:2,seven_day_mature:5,three_in_seven_reached:1,three_in_seven_mature:4,ever_three_in_seven_people:3,ever_three_in_seven_rate:30,three_in_seven_immature:6,seven_day_immature:5,next_day_immature:2,next_day_rate:37.5,seven_day_rate:40,three_in_seven_rate:25}],daily_health:[{day:'2026-11-20',people:9}],...(url.searchParams.get('activation')==='1'?{activation:[{source:null,registrations:8,mature:6,unlinked:1,previously_played:1,same_day:1,later_in_week:2,no_observed_first_daily:1}]}:{}),...(url.searchParams.get('audience')==='1'?{audience:{weekly:[{week_start:'2026-11-16',covered_from:'2026-11-16',covered_to:'2026-11-22',players:12,new_players:5,retained_players:4,reactivated_players:3,days_1:5,days_2:3,days_3:2,days_4_plus:2}],cohorts:[{week_start:'2026-11-16',players:5,w1_mature:5,w1_returned:2,w2_mature:0,w2_returned:0,w3_mature:0,w3_returned:0,w4_mature:0,w4_returned:0}]}}:{})}}});
    if(path==='/v1/admin/users')return route.fulfill({json:{summary:{total:100,new_30d:12,active_30d:34,paid:5,username_attention:2},users:[],total_matching:0}});
    if(path==='/v1/admin/campaign-performance')return route.fulfill({json:{rows:[{source:'reddit',campaign:'launch',tracked_arrivals:30,arriving_players:20,new_tracked_players:8,daily_starts:10,daily_completions:7}]}});
    if(path==='/v1/admin/youtube')return route.fulfill({json:{configured:true,retention_points:['3s','9s','15s'],videos:[{title:'Which Would You Draft? A vs B #Shorts',published_at:'2026-11-20',format:'debate',lifetime_views:1002,lifetime_likes:41,views:1000,engaged_views:620,average_view_seconds:13,average_view_pct:65,likes:40,shares:5,subscribers_gained:3,retention:{'3s':92.5,'9s':77.5,'15s':62.5}}]}});
    if(path==='/v1/admin/results')return route.fulfill({json:{counts:{news_on:3,news_off:4,on:5,off:6}}});
    if(path==='/v1/admin/results-campaigns')return route.fulfill({json:{active:true,ready:true,campaigns:[]}});
    if(path==='/v1/admin/corpus')return route.fulfill({json:{sets:[{set_id:'sample',set_name:'Sample Set',status:'Live',regular_run:true,release_date:'2026-01-01'}],readiness:{ready:true,current:true}}});
    if(path==='/v1/admin/creator-challenges')return route.fulfill({json:{challenges:[{status:'published'},{status:'failed'}]}});
    if(path==='/v1/admin/sponsorships')return route.fulfill({json:{campaigns:[],next_offset:null}});
    if(path==='/v1/admin/team')return route.fulfill({json:{members:[],invitations:[],audit:[]}});
    return route.fulfill({status:404,json:{error:'Unexpected synthetic request'}});
  });
  try {
    await page.goto('http://127.0.0.1:4173/admin/');
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    await page.getByRole('heading',{name:'Player activity'}).waitFor();
    assert.equal(await page.locator('#overview-operations-details, #overview-sponsor-details, #overview-campaigns, .overview-tools').count(),0);
    assert.equal(requests.some(r=>['/v1/admin/player-reports/summary','/v1/admin/overview/health','/v1/admin/campaign-performance','/v1/admin/overview/sponsor-inventory','/v1/admin/measurements'].includes(r.path)),false,'Overview requests only player analytics');
    assert.equal(await page.locator('#admin-primary-nav a[href="?area=reports"]').count(),0);
    assert.equal(await page.locator('#overview-platform-days').inputValue(),'30');
    await page.locator('#overview-platform-trends svg[role="img"]').waitFor();
    await page.locator('#overview-trends').getByText('Daily players · 7 days',{exact:true}).waitFor();
    await page.locator('#overview-trends .overview-metric').filter({hasText:'Daily players · 30 days'}).getByText('24',{exact:true}).waitFor();
    await page.locator('#overview-platforms > .scroll').getByText('Native, OS unknown',{exact:true}).waitFor();
    await page.locator('#overview-platform-format').selectOption('mixed');
    await page.locator('#overview-platform-filter').selectOption('ios');
    assert.equal(await page.locator('#overview-platforms > .scroll tbody tr').count(),1);
    await page.locator('#overview-platform-days').selectOption('7');
    await page.locator('#overview-platforms > .scroll tbody tr').waitFor();
    const platformRequest=requests.filter(r=>r.path==='/v1/admin/overview/platforms').at(-1);
    const platformDates=new URLSearchParams(platformRequest.query);
    assert.equal((Date.parse(platformDates.get('to'))-Date.parse(platformDates.get('from')))/86400000,6);
    await page.locator('#overview-platform-format').selectOption('all');
    await page.locator('#overview-platform-filter').selectOption('all');
    await page.locator('#overview-platform-period').selectOption('week');
    await page.locator('#overview-platform-trends svg[role="img"]').waitFor();
    await page.locator('#overview-platform-trends > details > summary').click();
    await page.locator('#overview-platform-trends th').getByText('Oct 19, 2026',{exact:true}).waitFor();
    await page.locator('#overview-platform-days').selectOption('custom');
    await page.locator('#overview-platform-from').fill('2026-10-10');
    await page.locator('#overview-platform-to').fill('2026-10-16');
    await page.waitForFunction(()=>document.querySelector('#overview-platforms')?.textContent.includes('Oct 10, 2026 – Oct 16, 2026'));
    await page.locator('#overview-trends .overview-metric').filter({hasText:'Daily players · 30 days'}).getByText('24',{exact:true}).waitFor();
    await page.getByText('+100.0%',{exact:false}).first().waitFor();
    await page.locator('#overview-retention').getByText('37.5%',{exact:false}).waitFor();
    assert.equal(await page.locator('#admin-primary-nav a[aria-current="page"]').innerText(),'Overview');
    assert.equal(await page.locator('#admin-overview-link').isVisible(),false);
    assert.equal(await page.locator('#admin-area-nav a:visible').count(),0,'Home has no tab bar or redundant Overview link');
    assert.equal(await page.getByRole('link',{name:'Settings',exact:true}).isVisible(),true);
    assert.equal(requests.some(r=>r.path==='/v1/admin/team'),false,'Home never requests owner access records');
    await page.locator('#overview-pick-delivery summary').click();
    await page.locator('#overview-pick-delivery').getByText('8 of 1,000 reported picks failed on the first attempt (0.8%). Players recovered 6 of those picks (75%).',{exact:true}).waitFor();
    assert.ok(requests.every(r=>r.method==='GET'),'Overview makes only read requests');
    await page.locator('#admin-primary-nav a[href="?area=players"]').click();
    await page.getByRole('heading',{name:'Players & Retention'}).waitFor();
    await page.locator('#players-cohorts').getByText('37.5%',{exact:false}).waitFor();
    await page.locator('#players-audience svg[role="img"]').waitFor();
    await page.locator('#players-audience .retention-grid').getByText('40.0%',{exact:false}).waitFor();
    assert.equal(requests.some(r=>r.path==='/v1/admin/measurements/habits'&&new URLSearchParams(r.query).get('audience')==='1'),true);
    await page.locator('#players-days').selectOption('90');
    await page.locator('#players-audience svg[role="img"]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('days'),'90');
    assert.equal(await page.locator('#players-trends, #players-accounts, #players-sources').count(),0);
    assert.equal(requests.some(r=>r.path==='/v1/admin/overview/platform-cohorts'),false,'Platform cohorts load on demand');
    await page.locator('#players-platform-details > summary').click();
    await page.locator('#players-platform-cohorts').getByRole('heading',{name:'First Daily starts'}).waitFor();
    await page.locator('#players-platform-cohorts').getByText('60.0% · 3 of 5 · Small sample',{exact:true}).first().waitFor();
    await page.locator('#players-activity-details > summary').click();
    await page.locator('#players-activity-report #overview-platforms > .scroll tbody tr').first().waitFor();
    await page.locator('#overview-platform-scope').selectOption('practice');
    await page.locator('#overview-platforms').getByText('Practice · All formats',{exact:false}).waitFor();
    await page.locator('#overview-platforms').getByText('Cross-platform play and start/finish matrix').click();
    await page.locator('#overview-platforms').getByText('Both web and native',{exact:true}).waitFor();
    await page.locator('#players-activity-details > summary').click();
    await page.locator('#players-habit-details > summary').click();
    await page.locator('#players-habit-history').getByText('Ever 3-in-7',{exact:true}).waitFor();
    await page.locator('#players-habit-history').getByText('Rolling seven-day activity',{exact:true}).waitFor();
    fs.mkdirSync('artifacts',{recursive:true});
    await page.setViewportSize({width:390,height:900});
    await page.screenshot({path:'artifacts/ui-admin-players-390.png',fullPage:true});
    await page.locator('#admin-primary-nav a[href="?area=growth"]').click();
    await page.getByRole('heading',{name:'Marketing & Growth'}).waitFor();
    assert.equal(await page.locator('#growth-days').inputValue(),'90','Shared period preference');
    await page.locator('#growth-source-quality').getByText('40.0%',{exact:false}).waitFor();
    await page.locator('#growth-source-quality').getByText('reddit',{exact:true}).waitFor();
    await page.locator('#growth-registration-details > summary').click();
    await page.locator('#growth-registration').getByText('All accounts',{exact:true}).waitFor();
    await page.getByText('reddit / launch',{exact:true}).waitFor();
    assert.equal(requests.some(r=>r.path==='/v1/admin/overview/sponsor-inventory'),false);
    await page.locator('#overview-sponsor-details > summary').click();
    await page.locator('#overview-sponsor-report').getByRole('heading',{name:'Daily results opportunities'}).waitFor();
    await page.locator('#overview-sponsor-report').getByText('12,345',{exact:true}).waitFor();
    await page.locator('#inventory-window').selectOption('7');
    await page.locator('#inventory-apply').click();
    await page.locator('#overview-sponsor-report').getByText('Previous 7 days',{exact:true}).waitFor();
    await page.locator('#overview-sponsor-report').getByText('Sponsor-shareable estimate withheld:',{exact:false}).waitFor();
    await page.locator('#overview-sponsor-report').getByRole('heading',{name:'Presenting-partner header checks'}).waitFor();
    await page.locator('#overview-sponsor-report').getByRole('heading',{name:'Leaderboard attribution checks'}).waitFor();
    await page.locator('#overview-sponsor-report').getByRole('heading',{name:'Featured social sponsorship'}).waitFor();
    await page.locator('#overview-sponsor-report').getByText('Not connected',{exact:true}).first().waitFor();
    await page.locator('#overview-sponsor-report').getByText('lifetime views: 2 · likes: 0',{exact:true}).waitFor();
    await page.locator('#overview-sponsor-format').selectOption('mixed');
    assert.equal(await page.locator('#overview-sponsor-report').getByRole('heading',{name:'Leaderboard attribution checks'}).count(),0);
    await page.locator('#overview-sponsor-format').selectOption('all');
    await page.locator('#growth-youtube').getByText('Lifetime views',{exact:true}).waitFor();
    await page.locator('#growth-youtube').getByText('1,002',{exact:true}).waitFor();
    await page.locator('#youtube-full-report > summary').click();
    await page.locator('#youtube-full-report').getByText('92.5%',{exact:true}).waitFor();
    await page.locator('#youtube-full-report').getByText('13s',{exact:true}).waitFor();
    await page.locator('#growth-sources').getByText('2 of 5 came back · Small sample',{exact:true}).waitFor();
    assert.equal(requests.some(r=>r.path==='/v1/admin/overview/membership-platforms'),false,'Membership reports load on demand');
    await page.locator('#growth-membership-details > summary').click();
    await page.locator('#growth-membership-report').getByRole('heading',{name:'Seven-day follow-up after an offer'}).waitFor();
    await page.locator('#growth-membership-report').getByText('60.0% · 3 of 5 · Small sample',{exact:true}).waitFor();
    await page.locator('#growth-share-details > summary').click();
    await page.locator('#growth-share-report').getByText('Tracked visits from result shares').waitFor();
    await page.locator('#growth-share-environment').selectOption('latest');
    await page.locator('#growth-share-report').getByText('Tracked visits from result shares').waitFor();
    const sharing=requests.filter(r=>r.path==='/v1/admin/measurements').map(r=>new URLSearchParams(r.query)).filter(q=>q.has('environment'));
    assert.ok(sharing.length>=2&&sharing.every(q=>q.get('section')==='sharing'&&q.get('corpus')==='all'));
    assert.equal(sharing.at(-1).get('environment'),'latest');
    await page.locator('#growth-order').selectOption('returns');
    await page.screenshot({path:'artifacts/ui-admin-growth-390.png',fullPage:true});
    await page.locator('#growth-sources').getByText('2 of 5 came back · Small sample',{exact:true}).waitFor();
    await page.locator('#admin-primary-nav a[href="?area=publishing"]').click();
    await page.getByRole('heading',{name:'Publishing',exact:true}).waitFor();
    await page.locator('#publishing-optins').getByText('Pack One news on').waitFor();
    assert.equal(await page.locator('#pack-one-lab').count(),0);
    assert.equal(requests.some(r=>r.path.startsWith('/v1/admin/lab')),false);
    await page.locator('#admin-overview-link').click();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();

    fs.mkdirSync('artifacts',{recursive:true});
    await page.locator('#overview-platform-trends svg[role="img"]').waitFor();
    await page.locator('#overview-retention').getByText('37.5%',{exact:false}).waitFor();
    await page.locator('#overview-trends .overview-metric').filter({hasText:'Daily players · 30 days'}).getByText('24',{exact:true}).waitFor();
    for(const width of [320,390,1280]) {
      await page.setViewportSize({width,height:900});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`Overview fits ${width}px`);
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:`artifacts/ui-admin-overview-${width}.png`,fullPage:true});
      if(width===1280){
        const geometry=await page.evaluate(()=>{
          const selectors=['.topbar','main','.admin-context','#admin-area-nav','#admin-primary-nav','#admin-overview','.overview-heading','#overview-trends','#overview-activity-panel','.overview-activity .filters','.overview-activity-layout','.overview-retention-strip'];
          return {viewport:innerHeight,boxes:Object.fromEntries(selectors.map(selector=>{const r=document.querySelector(selector).getBoundingClientRect();return [selector,{top:Math.round(r.top),height:Math.round(r.height),bottom:Math.round(r.bottom)}];}))};
        });
        assert.ok(await page.locator('#admin-overview').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1),'Complete default Overview fits a 1280 × 900 viewport: '+JSON.stringify(geometry));
      }
    }
    await page.locator('#admin-primary-nav a[href="?area=players"]').click();
    await page.getByRole('link',{name:'Account directory',exact:true}).click();
    await page.getByRole('heading',{name:'Users',exact:true}).waitFor();
    assert.equal(await page.locator('#admin-overview-link').getAttribute('href'),'./');
    await page.reload();
    await page.getByRole('heading',{name:'Users',exact:true}).waitFor();
    await page.locator('#admin-overview-link').click();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    await page.goBack();
    await page.getByRole('heading',{name:'Users',exact:true}).waitFor();
    await page.goForward();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    await page.goto('http://127.0.0.1:4173/admin/?area=team');
    await page.getByRole('heading',{name:'Administrator Access',exact:true}).waitFor();
    await page.locator('#admin-overview-link').click();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();

    await page.goto('http://127.0.0.1:4173/admin/?area=puzzle-review');
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    assert.equal(await page.locator('.puzzle-review').count(),0,'Retired experiment falls back to Overview');
    assert.equal(await page.locator('a[href="?area=puzzle-review"]').count(),0);

    sponsorships=true;
    await page.reload();
    await page.locator('#admin-primary-nav a[href="?area=sponsorships"]').click();
    await page.getByRole('heading',{name:'Sponsorships',exact:true}).waitFor();
    await page.getByText('Campaigns loaded.',{exact:true}).waitFor();
    await page.locator('#overview-sponsor-details > summary').click();
    await page.locator('#overview-sponsor-report').getByRole('heading',{name:'Daily results opportunities'}).waitFor();
    await page.locator('#admin-overview-link').click();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    role='admin';failTrends=503;
    await page.reload();
    await page.locator('#overview-trends .overview-metric').filter({hasText:'Daily players · 7 days'}).getByText('Unavailable',{exact:true}).waitFor();
    await page.locator('#overview-platform-trends svg[role="img"]').waitFor();
    assert.equal(await page.getByRole('link',{name:'Settings',exact:true}).count(),0);
    assert.equal(await page.locator('#admin-primary-nav a[href="?area=sponsorships"]').count(),0);
    failTrends=0;
    await page.getByRole('button',{name:'Refresh',exact:true}).click();
    await page.locator('#overview-trends').getByText('+100.0% vs previous 7 days',{exact:true}).waitFor();

    failTrends=401;
    await page.reload();
    await page.getByRole('heading',{name:'Pack One administration',exact:true}).waitFor();
    assert.equal(await page.locator('#admin-overview').count(),0,'Expired access clears private overview');
    assert.equal(await page.locator('#admin-area-nav').isVisible(),false);

    failTrends=0;holdActivity=true;
    await page.reload();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    await page.locator('#overview-trends').getByText('+100.0% vs previous 7 days',{exact:true}).waitFor();
    assert.equal(typeof held,'function','Activity request is still pending');
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await page.getByRole('heading',{name:'Pack One administration',exact:true}).waitFor();
    const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/v1/admin/overview/platforms');
    held();await response;
    assert.equal(await page.locator('#admin-overview').count(),0,'Late summaries never restore a signed-out dashboard');
    assert.deepEqual(errors,[]);
    console.log('PASS: Compact Overview, detailed analytics, direct links, browser history, responsive widths, failure isolation, and stale-response privacy.');
  } finally {held?.();await page.close();}
}
