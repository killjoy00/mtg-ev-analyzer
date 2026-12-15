import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [migration, worker, bootstrap, api, product, growth, myPack] = await Promise.all([
  readFile(new URL('../migrations/0003_player_profiles.sql', import.meta.url), 'utf8'),
  readFile(new URL('../worker/growth-function.js', import.meta.url), 'utf8'),
  readFile(new URL('../bootstrap.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../growth-api.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../profile-product.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../growth.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../my-pack-one.mjs', import.meta.url), 'utf8'),
]);

test('identity merge preserves authoritative Daily attempt and moves guest history', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION merge_pack1_player/);
  assert.match(migration, /ON CONFLICT \(player_id, challenge_date, set_id, mode\) DO NOTHING/);
  assert.match(migration, /DELETE FROM game_results WHERE player_id = source_player/);
  assert.match(migration, /UPDATE share_challenges SET player_id = target_player/);
  assert.match(migration, /UPDATE analytics_events SET player_id = target_player/);
  assert.match(worker, /SELECT merge_pack1_player\(\$1::uuid,\$2::uuid\)/);
  assert.match(worker, /merged = true/);
});

test('public profile is opt-in and profile API supports history and lookup', () => {
  assert.match(migration, /profile_public boolean NOT NULL DEFAULT false/);
  assert.match(migration, /profile_key text/);
  assert.match(worker, /\/v1\/profile\/me/);
  assert.match(worker, /\/v1\/profile\/history/);
  assert.match(worker, /\/v1\/profile-lookup/);
  assert.match(worker, /profile_public=true/);
  assert.match(api, /loadPublicProfile/);
  assert.match(api, /loadProfileHistory/);
  assert.match(api, /lookupPublicProfiles/);
  assert.match(api, /displayName/);
  assert.match(worker, /leaderboard_name_changed/);
  assert.match(product, /Display name/);
});

test('linked accounts with no owned display name get a persistent actionable warning', () => {
  assert.match(worker, /username_owned/);
  assert.match(myPack, /Display name needs attention/);
  assert.match(myPack, /Choose a display name to join Daily leaderboards/);
  assert.match(myPack, /profile-username-fix/);
  assert.match(product, /Shown on Daily leaderboards and your public profile/);
});

test('signed-in progression uses My Pack One Stats, Insights and Settings tabs', async () => {
  assert.match(bootstrap, /renderAccount\(\{source:'nav'\}\)/);
  assert.match(product, /myPackOneMarkup/);
  assert.match(product, /id = 'account-nav'/);
  assert.doesNotMatch(product, /id = 'profile-nav'/);
  assert.doesNotMatch(growth, /id='stats-nav'/);
  assert.match(myPack, /My Pack One/);
  assert.match(myPack, /profile-stats-tab/);
  assert.match(myPack, /profile-account-tab/);
  assert.match(myPack, /my-pack-one-grid/);
  assert.match(myPack, /data-profile-panel="account"/);
  assert.match(myPack, /liveEnvironmentProgress/);
  assert.match(product, /liveEnvironmentProgress/);
  assert.doesNotMatch(myPack, /environmentProgress\(catalog/);
  assert.match(worker, /SELECT set_id FROM draft_run_environment_policy WHERE status='Live'/);
  assert.doesNotMatch(worker, /loadCatalog\(/);
  assert.match(worker, /by_set: visibleBySet/);
  assert.match(worker, /environment_total: environmentTotal/);
  assert.match(myPack, /data-share-achievement/);
  assert.match(myPack, /data-share-daily/);
  assert.match(product, /profile-account/);
  assert.match(myPack, />Settings<\/button><\/div>/);
  assert.doesNotMatch(myPack, />Account settings<\/button>/);
  assert.match(product, /Shared challenges played/);
  assert.match(myPack, /Your results from playing other people’s shared runs/);
  assert.match(product, /Results from playing other people’s shared runs/);
  const achievements=await readFile(new URL('../worker/account-achievements.mjs',import.meta.url),'utf8');
  assert.match(achievements, /Beat the target score in five challenges/);
  assert.match(achievements, /Beat the target score in twenty-five challenges/);
  assert.match(myPack, /Welcome to My Pack One/);
  assert.match(myPack, /No scores yet\. Play a Daily to get started\./);
  assert.doesNotMatch(myPack, /Empty data is not treated as a zero score/);
  // Elite from any source is shown even when Patreon itself is unavailable.
  assert.match(myPack, /membershipLabel=elite\?'Elite':patreon\?\.configured!==true\?'Status unavailable'/);
  assert.doesNotMatch(myPack, /elite\?'Elite':'Free'/);
  assert.match(product, /Play a Daily to start tracking your scores/);
  assert.doesNotMatch(product, /One account prompt is enough|instead of filling an empty record with zeroes/);
  assert.match(product, /Sign in or create account/);
  assert.doesNotMatch(product, /Back to game/);
});

test('Your record leads with four numbers and keeps achievements and Daily finishes visible', async () => {
  const { myPackOneMarkup } = await import('../my-pack-one.mjs');
  const profile = (summary) => ({
    player:{display_name:'Player',claimed:true}, achievements:[], by_set:[], recent:[], daily_history:[], trend:[],
    summary:{games:3,average_score:70,best_score:90,current_streak:1,...summary},
  });
  const many = myPackOneMarkup(profile({challenge_wins:8,challenge_losses:3,challenge_ties:1,daily_games:186,best_streak:41}), {sets:[]}, {settingsMarkup:''});
  assert.match(many, /<h2>Your record<\/h2>/);
  assert.doesNotMatch(many, /Career Snapshot|Recent Performance|Environments<\/span>/);
  const metrics = many.match(/<div class="my-career-metrics">([\s\S]*?)<\/div><\/section>/)[1];
  assert.deepEqual([...metrics.matchAll(/<span>([^<]+)<\/span>/g)].map(m=>m[1]), ['Games','Average','Best','Daily streak']);
  assert.ok(many.indexOf('<h2>Recent scores</h2>') < many.indexOf('<h2>Recent games</h2>'));
  assert.ok(many.indexOf('<h2>Recent games</h2>') < many.indexOf('Best sets'));
  assert.ok(many.indexOf('Best sets') < many.indexOf('More stats'));
  for (const section of ['achievements-summary','daily-history'])
    assert.match(many,new RegExp('<section class="my-pack-card" data-profile-section="'+section+'"'));
  for (const section of ['sets-played','shared-challenges'])
    assert.match(many, new RegExp('<details class="my-pack-details my-record-section" data-profile-section="'+section+'">'));
  assert.match(many, /<summary>Shared challenges <span>12 played<\/span><\/summary>/);
  assert.match(many, /<span>Dailies played<\/span><b>186<\/b>/);
  assert.match(many, /<span>Longest daily streak<\/span><b>41 days<\/b>/);
  assert.match(many, /<strong>8<\/strong><span>Beaten<\/span><\/div><div><strong>3<\/strong><span>Below target<\/span><\/div><div><strong>1<\/strong><span>Tied<\/span>/);
  const none = myPackOneMarkup(profile({}), {sets:[]}, {settingsMarkup:''});
  assert.match(none, /<summary>Shared challenges <span>0 played<\/span><\/summary>/);
  assert.match(none, /Play a shared run to see your results here\./);
  assert.doesNotMatch(none, /my-challenge-record/);
});

test('history uses public game names, not internal environment keys', async () => {
  const {environmentName,historyModeName}=await import('../my-pack-one.mjs');
  const names=new Map([['neo','Kamigawa: Neon Dynasty']]);
  assert.equal(environmentName(names,'mixed'),'Draft Run');
  assert.equal(environmentName(names,'MIXED'),'Draft Run');
  assert.equal(environmentName(names,'latest'),'Latest Set');
  assert.equal(environmentName(names,'powered-cube'),'Powered Cube');
  assert.equal(environmentName(names,'neo'),'Kamigawa: Neon Dynasty');
  assert.equal(environmentName(names,'woe'),'WOE');
  assert.equal(historyModeName('mixed','draft_run'),'');
  assert.equal(historyModeName('mixed','top3'),'Top 3');
  assert.equal(historyModeName('neo','full'),'Full Pack');
});

test('past rankings show actual ranks, missing results and the period dates',async()=>{
  const {pastRankingsRowsMarkup}=await import('../my-pack-one.mjs');
  const row={start_date:'2026-10-05',end_date:'2026-10-11',name:'Fixture set',
    standings:[{environment:'mixed',rank:156},{environment:'powered-cube',rank:null,unavailable:true},{environment:'latest',rank:4}]};
  const season=pastRankingsRowsMarkup([row],'season'),week=pastRankingsRowsMarkup([row],'week');
  assert.match(season,/Fixture set/);
  assert.match(season,/Oct 5 – Oct 11, 2026/);
  assert.match(season,/#156/);
  assert.match(season,/aria-label="Rank unavailable">—/);
  assert.doesNotMatch(week,/Fixture set/);
  assert.match(week,/Oct 5 – Oct 11, 2026/);
});
