import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {inflateSync} from 'node:zlib';
import vm from 'node:vm';
import {dailyHomeMarkup} from '../daily-home.mjs';
import {MOBILE_STORE_URLS} from '../worker/mobile-version.mjs';
const day='2026-09-18';
const row=set_id=>({date:day,mode:'draft_run',set_id,score:91});

test('homepage social metadata has no escaped-newline pollution',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.equal(html.includes('\\n'),false,'Homepage HTML must not contain literal \\n escape text');
});
test('homepage metadata uses a shallow branded preview with a compact Twitter icon',()=>{
 const html=fs.readFileSync('index.html','utf8');
 assert.match(html,/<title>Pack One: Free Daily MTG Draft Practice Game<\/title>/);
 assert.match(html,/Free daily MTG draft practice: make eight picks from real Magic: The Gathering trophy drafts/);
 assert.match(html,/property="og:image" content="https:\/\/packone\.pro\/social-preview-v6\.png"/);
 assert.match(html,/property="og:image:width" content="1200"/);
 assert.match(html,/property="og:image:height" content="240"/);
 assert.match(html,/name="twitter:image" content="https:\/\/packone\.pro\/pack-one-icon-v1\.png"/);
 assert.match(html,/rel="apple-touch-icon"[^>]*href="https:\/\/packone\.pro\/pack-one-icon-v1\.png"/);
 assert.match(html,/name="twitter:card" content="summary"/);
});
test('both older Daily share bridges keep working with a date-neutral large preview',()=>{
 for(const route of ['/share/daily/','/share/daily/v2/']){
  const html=fs.readFileSync(route.slice(1)+'index.html','utf8');
  assert.match(html,/property="og:title" content="Pack One: Eight Picks from Real Trophy Drafts"/);
  assert.match(html,/property="og:image" content="https:\/\/packone\.pro\/share-daily-v1\.png"/);
  assert.match(html,/property="og:image:height" content="630"/);
  assert.match(html,/name="twitter:card" content="summary_large_image"/);
  assert.doesNotMatch(html,/beat today’s score/,'an old link may open a different Daily');
  assert.ok(html.includes('property="og:url" content="https://packone.pro'+route+'"'));
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const environment of ['mixed','powered-cube','latest','untrusted-set']){
   let redirected;
   vm.runInNewContext(script,{URL,URLSearchParams,location:{origin:'https://packone.pro',search:'?environment='+environment+'&ref=result_share',replace(value){redirected=new URL(value,'https://packone.pro');}}});
   assert.equal(redirected.pathname,'/');
   assert.equal(redirected.searchParams.get('game'),'draft-run');
   assert.equal(redirected.searchParams.get('daily'),'1');
   assert.equal(redirected.searchParams.get('ref'),'result_share');
   assert.equal(redirected.searchParams.get('set'),['powered-cube','latest'].includes(environment)?environment:null);
  }
 }
});
test('per-mode Daily share pages open the recipient\'s own Daily and carry the sharer\'s date',()=>{
 for(const [mode,label] of [['mixed','Draft Run'],['latest','Latest Set'],['powered-cube','Powered Cube']]){
  const route='/share/daily/'+mode+'/';
  const html=fs.readFileSync(route.slice(1)+'index.html','utf8');
  assert.match(html,new RegExp('property="og:title" content="Pack One '+label+' Daily"'));
  assert.match(html,/Play today’s Daily free, no account needed/);
  assert.match(html,/property="og:image" content="https:\/\/packone\.pro\/share-daily-v1\.png"/);
  assert.ok(html.includes('property="og:url" content="https://packone.pro'+route+'"'));
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const [search,day] of [['?ref=result_share&d=2026-10-27','2026-10-27'],['?ref=result_share&d=<script>',null],['?ref=result_share',null]]){
   let redirected;
   vm.runInNewContext(script,{URL,URLSearchParams,location:{origin:'https://packone.pro',search,replace(value){redirected=new URL(value,'https://packone.pro');}}});
   assert.equal(redirected.pathname,'/');
   assert.equal(redirected.searchParams.get('daily'),'1');
   assert.equal(redirected.searchParams.get('ref'),'result_share');
   assert.equal(redirected.searchParams.get('set'),mode==='mixed'?null:mode);
   assert.equal(redirected.searchParams.get('d'),day);
   assert.equal(redirected.searchParams.has('challenge')||redirected.searchParams.has('shared'),false,
    'a Daily share never becomes a replay of revealed decisions');
  }
 }
});
test('short Daily share links mark the visit as a result share and carry only the sharer\'s date',()=>{
 for(const [route,mode,label] of [['/d/','mixed','Draft Run'],['/d/c/','powered-cube','Powered Cube'],['/d/l/','latest','Latest Set']]){
  const html=fs.readFileSync(route.slice(1)+'index.html','utf8');
  assert.match(html,new RegExp('property="og:title" content="Pack One '+label+' Daily"'));
  const copy='Eight picks from trophy drafters. Play free. No account needed.';
  const files={mixed:'share-daily-draft-run-v2.png','powered-cube':'share-daily-powered-cube-v2.png',latest:'share-daily-latest-set-v2.png'};
  const alt='Pack One Daily '+label+'. '+copy;
  const image='https://packone.pro/'+files[mode];
  assert.ok(html.includes('property="og:description" content="'+copy+'"'));
  assert.ok(html.includes('name="twitter:title" content="Pack One '+label+' Daily"'));
  assert.ok(html.includes('name="twitter:description" content="'+copy+'"'));
  assert.ok(html.includes('property="og:image" content="'+image+'"'));
  assert.ok(html.includes('name="twitter:image" content="'+image+'"'));
  assert.ok(html.includes('property="og:image:alt" content="'+alt+'"'));
  assert.ok(html.includes('name="twitter:image:alt" content="'+alt+'"'));
  assert.ok(html.includes('property="og:image:width" content="1200"'));
  assert.ok(html.includes('property="og:image:height" content="461"'));
  assert.ok(html.includes('property="og:image:type" content="image/png"'));
  assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(html.includes('rel="canonical" href="https://packone.pro'+route+'"'));
  assert.match(html,/name="robots" content="noindex,nofollow"/);
  assert.ok(html.includes('property="og:url" content="https://packone.pro'+route+'"'));
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for(const [search,day] of [['?d=2026-10-27','2026-10-27'],['?d=<script>',null],['',null],['?d=2026-10-27&ref=other&set=powered-cube','2026-10-27']]){
   let redirected;
   vm.runInNewContext(script,{URL,URLSearchParams,location:{origin:'https://packone.pro',search,replace(value){redirected=new URL(value,'https://packone.pro');}}});
   assert.equal(redirected.pathname,'/');
   assert.equal(redirected.searchParams.get('game'),'draft-run');
   assert.equal(redirected.searchParams.get('daily'),'1');
   assert.equal(redirected.searchParams.get('ref'),'result_share','the short path alone attributes the visit');
   assert.equal(redirected.searchParams.get('set'),mode==='mixed'?null:mode,'the path, not the query, picks the mode');
   assert.equal(redirected.searchParams.get('d'),day);
   assert.equal(redirected.searchParams.has('challenge')||redirected.searchParams.has('shared'),false,
    'a Daily share never becomes a replay of revealed decisions');
  }
 }
});
test('short links keep their direct web fallback on mobile and supported app links preserve share attribution',()=>{
 const first=fs.readFileSync('d/l/index.html','utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
 const second=fs.readFileSync('open/daily/index.html','utf8').match(/<script type="module">([\s\S]*?)<\/script>/)[1];
 function run(script,search){
  let redirected;
  vm.runInNewContext(script,{URL,URLSearchParams,navigator:{userAgent:'iPhone'},location:{origin:'https://packone.pro',search,replace(value){assert.equal(redirected,undefined);redirected=new URL(value,'https://packone.pro');}}});
  return redirected.href;
 }
 const expected='https://packone.pro/?game=draft-run&daily=1&set=latest&ref=result_share&d=2026-11-25';
 assert.equal(run(first,'?d=2026-11-25&app_handoff_test=1'),expected);
 assert.equal(run(second,'?environment=latest&ref=result_share&d=2026-11-25'),expected);
 assert.equal(run(second,'?environment=latest'), 'https://packone.pro/?game=draft-run&daily=1&set=latest');
 assert.equal(run(second,'?environment=latest&ref=result_share&d=bad&shared=ignored'),'https://packone.pro/?game=draft-run&daily=1&set=latest&ref=result_share');
});
test('share assets are complete PNGs with genuinely shallow banner dimensions',()=>{
 for(const [file,width,height] of [['social-preview-v6.png',1200,240],['pack-one-icon-v1.png',1024,1024],['share-daily-v1.png',1200,630],['share-daily-draft-run-v2.png',1200,461],['share-daily-powered-cube-v2.png',1200,461],['share-daily-latest-set-v2.png',1200,461]]){
  const png=fs.readFileSync(file);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16),width);
  assert.equal(png.readUInt32BE(20),height);
  let offset=8,ended=false;const compressed=[];
  while(offset+12<=png.length){
   const length=png.readUInt32BE(offset);const type=png.subarray(offset+4,offset+8).toString();
   assert.ok(offset+12+length<=png.length,'PNG chunk must be complete');
   if(type==='IDAT')compressed.push(png.subarray(offset+8,offset+8+length));
   offset+=12+length;
   if(type==='IEND'){ended=true;break;}
  }
  assert.equal(ended,true,'PNG must have an IEND chunk');
  assert.equal(offset,png.length,'PNG must have no trailing bytes');
  assert.ok(inflateSync(Buffer.concat(compressed)).length>width*height,'image data must decompress');
 }
});
test('all three short Daily share images are distinct and legacy art stays separate',()=>{
 const files=["share-daily-draft-run-v2.png","share-daily-powered-cube-v2.png","share-daily-latest-set-v2.png"];
 const images=files.map(file=>fs.readFileSync(file));
 for(let i=0;i<images.length;i++){
  assert.notEqual(Buffer.compare(images[i],fs.readFileSync('share-daily-v1.png')),0);
  for(let j=0;j<i;j++)assert.notEqual(Buffer.compare(images[i],images[j]),0);
 }
});
test('Daily hero and concise invitation match website and mobile',()=>{
 const html=dailyHomeMarkup(null,day);
 assert.ok(html.includes("<h1>Eight picks. What would you take?</h1>"),'web hero heading');
 assert.ok(html.includes("Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took."),'web introduction is concise');
 const native=fs.readFileSync('mobile/src/screens/index.tsx','utf8');
 assert.ok(native.includes("<Text style={styles.title}>Eight picks. What would you take?</Text>"),'native hero heading');
 assert.ok(native.includes("Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took."),'native introduction matches web');
 assert.ok(!html.includes('and how your pick scored.'),'web hero should not mention scoring');
 assert.ok(!native.includes('and how your pick scored.'),'native hero should not mention scoring');
});

test('approved editorial copy is consistent across web and native app',()=>{
 const expected={
  'practice/index.html':'<h1>Practice</h1>',
  'learn/index.html':'<h1>How Pack One works.</h1>',
  'methodology/index.html':'Play today&rsquo;s Daily',
  'scoring/index.html':'<h2>What if the model disagrees?</h2>',
  'sets/index.html':'<h1>Which sets are available?</h1>',
  'mobile/src/screens/index.tsx':'<Text style={styles.utilityTitle}>Practice</Text>',
  'mobile/src/screens/practice.tsx':'<Text style={[styles.title, tablet && styles.tabletTitle]}>Practice</Text>',
  'mobile/src/screens/learn.tsx':'<Text style={styles.title}>How Pack One works.</Text>',
  'mobile/app/scoring.tsx':"title: 'What if the model disagrees?'",
  'mobile/app/sets.tsx':'<Text style={styles.title}>Which sets are available?</Text>',
  'mobile/app/set-archive.tsx':'TRY A PRACTICE RUN',
 };
 for(const [path,phrase] of Object.entries(expected)){
  assert.ok(fs.readFileSync(path,'utf8').includes(phrase),path+' missing approved copy');
 }
 const learn=fs.readFileSync('learn/index.html','utf8');
 assert.ok(learn.includes('Compare your picks with the trophy drafter.'));
 const about=fs.readFileSync('about/index.html','utf8');
 const nativeAbout=fs.readFileSync('mobile/src/nativeEditorial.ts','utf8');
 for(const copy of [about,nativeAbout]){
  assert.ok(copy.includes("I'm not a programmer, and I built Pack One with a lot of help from AI tools."));
  assert.ok(copy.includes("I'm responsible when something doesn't work."));
  assert.ok(!copy.includes('But the vision and decisions are mine.'));
 }
 const completed=dailyHomeMarkup({daily_history:['mixed','powered-cube','latest'].map(row),player:{claimed:true},capabilities:['account']},day);
 assert.ok(completed.includes('<h2>Practice</h2>'));
});


test('Daily-home copy follows website markup across native cards and states', () => {
 const native=fs.readFileSync('mobile/src/screens/index.tsx','utf8');
 const guest=dailyHomeMarkup(null,day);
 const signed=dailyHomeMarkup({player:{claimed:true},capabilities:['account'],daily_history:[]},day);

 // An obsolete eyebrow and a native-only section heading should not reappear.
 assert.doesNotMatch(guest, /The daily draft/i);
 assert.doesNotMatch(native, /THE DAILY DRAFT|PLAY TODAY/);
 assert.ok(!guest.includes('<p class="eyebrow">'));

 for(const [environment,title,description] of [['mixed','Draft Run','A mix of draft sets.'],['powered-cube','Powered Cube','Picks from Arena Cube drafts.'],['latest','Latest Set','']]){
  const key=environment.includes('-')?`'${environment}'`:environment;
  assert.ok(signed.includes('data-environment="'+environment+'"'));
  assert.ok(signed.includes('<h2>'+title+'</h2>'));
  assert.ok(native.includes(`${key}: '${title}'`));
  assert.ok(native.includes(`${key}: '${description}'`));
  if(description)assert.ok(signed.includes(description));
  assert.ok(signed.includes('data-sponsor-slot="format_home:'+environment+'" hidden'));
 }
 assert.doesNotMatch(signed,/daily-home-label/);
 for(const phrase of [
  'Eight picks. What would you take?', 'Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took.',
  'Start here', 'Free · No account required', 'Play', 'View result',
  'Practice', 'DAILIES COMPLETE',
  'Play unlimited regular Draft Runs. With Elite, practice Powered Cube or choose your own sets.',
  'A free account lets you play unlimited regular Draft Runs.',
  'Create a free account', 'Go to Practice',
  'Couldn’t load your progress. You can still resume your Daily.',
  'Your Daily scores need a unique display name to appear on the leaderboard.',
  'Change display name',
 ]) assert.ok(native.includes(phrase === 'Start here' ? 'START HERE' : phrase),`native copy missing website phrase: ${phrase}`);
 assert.ok(guest.includes('Free · No account required'));
 assert.ok(guest.includes('Start here'));
 const completedGuest=dailyHomeMarkup({daily_history:['mixed','powered-cube','latest'].map(row),player:{claimed:false}},day);
 assert.ok(completedGuest.includes('A free account lets you play unlimited regular Draft Runs.'));
 assert.ok(completedGuest.includes('Create a free account'));
 assert.ok(signed.includes('A mix of draft sets.'));
});

test('Daily descriptions are concise and the Latest Set name is scoped to the pinned game date',()=>{
 const html=dailyHomeMarkup(null,day);
 assert.match(html,/A mix of draft sets\./);
 assert.match(html,/Picks from Arena Cube drafts\./);
 assert.equal((html.match(/<h2>Latest Set<\/h2>/g)||[]).length,1);
 assert.doesNotMatch(html,/<h2>Latest Set<\/h2><p>/);
 const profile={day,player:{claimed:true},daily_history:[],latest_daily_set_name:'Fixture & <Set>'};
 assert.match(dailyHomeMarkup(profile,day),/Fixture &amp; &lt;Set&gt;/);
 assert.doesNotMatch(dailyHomeMarkup({...profile,day:'2026-09-17'},day),/Fixture/);
 assert.doesNotMatch(dailyHomeMarkup(profile,day,'unavailable'),/Fixture/);
 assert.doesNotMatch(dailyHomeMarkup({...profile,latest_daily_set_name:'Latest Set'},day),/<h2>Latest Set<\/h2><p>/);
 assert.match(dailyHomeMarkup({...profile,daily_history:[row('latest')]},day),/Fixture &amp; &lt;Set&gt; · Complete/);
});
test('verified completion count and zero score are visible, unknown progress is not',()=>{
 const p={day,player:{claimed:true},daily_history:[{...row('mixed'),score:0}]};
 const html=dailyHomeMarkup(p,day);
 assert.match(html,/1 of 3 complete/);
 assert.match(html,/daily-home-score">0<span>\/100/);
 assert.doesNotMatch(dailyHomeMarkup(null,day,'checking'),/0 of 3 complete/);
 assert.doesNotMatch(dailyHomeMarkup(p,day,'unavailable'),/1 of 3 complete/);
 assert.doesNotMatch(dailyHomeMarkup({...p,day:'2026-09-17'},day),/1 of 3 complete/);
});

test('three direct Dailies dominate before completion, without practice or checklist',()=>{
 const html=dailyHomeMarkup(null,day);
 assert.equal((html.match(/>Play</g)||[]).length,3);
 assert.match(html,/September 18 Dailies/);assert.doesNotMatch(html,/100 = you matched/);
 assert.doesNotMatch(html,/progressbar|Daily board|More modes|Full Pack|Top 3|Keep drafting/);
});
test('fresh guests get a larger Start here label instead of the generic first-row label',()=>{
 const guest=dailyHomeMarkup(null,day);
 assert.match(guest,/daily-home-start">Start here<\/span>/);
 assert.doesNotMatch(guest,/The daily challenge/);
 const signed=dailyHomeMarkup({player:{claimed:true},capabilities:['account'],daily_history:[]},day);
 assert.doesNotMatch(signed,/daily-home-start">Start here<\/span>/);
 assert.match(signed,/A mix of draft sets./);
 assert.match(guest,/Free · No account required/);
});

test('checking state is neutral instead of pretending the player is a guest',()=>{
 const html=dailyHomeMarkup(null,day,'checking');
 assert.match(html,/data-home-state="checking"/);
 assert.match(html,/data-completed="pending"/);
 assert.equal((html.match(/is-pending/g)||[]).length,3);
 assert.doesNotMatch(html,/is-unplayed|is-complete|Start here|Free · No account required|Create a free account|Dailies complete/);
 assert.match(html,/A mix of draft sets./);
});

test('failed Daily hydration stays unknown and offers a retry',()=>{
 const html=dailyHomeMarkup(null,day,'unavailable');
 assert.match(html,/data-home-state="unavailable"/);
 assert.equal((html.match(/is-pending/g)||[]).length,3);
 assert.match(html,/Couldn’t load your progress/);
 assert.match(html,/data-home-retry/);
 assert.doesNotMatch(html,/Start here|Free · No account required|Create a free account/);
});

test('Daily card order stays stable as completion data hydrates',()=>{
 for(const done of ['mixed','powered-cube','latest']){
  const html=dailyHomeMarkup({daily_history:[row(done)]},day);
  assert.ok(html.indexOf('<h2>Draft Run</h2>')<html.indexOf('<h2>Latest Set</h2>'));
  assert.ok(html.indexOf('<h2>Latest Set</h2>')<html.indexOf('<h2>Powered Cube</h2>'));
  assert.deepEqual([...html.matchAll(/daily-home-number" aria-hidden="true">(\d+)<\/span>\s*<div class="daily-home-game-copy">(?:<p[^>]*>.*?<\/p>)?<h2>([^<]+)</g)].map(m=>m[1]+' '+m[2]),['01 Draft Run','02 Latest Set','03 Powered Cube']);
  assert.equal((html.match(/>Play</g)||[]).length,2);
  assert.match(html,/View result/);assert.doesNotMatch(html,/Keep drafting/);
 }
});
test('all three complete hands signed-in players to Practice or guests to account creation',()=>{
 const p={daily_history:[row('mixed'),row('powered-cube'),row('latest')],player:{claimed:true},capabilities:['account']};
 const freeHtml=dailyHomeMarkup(p,day);
 assert.match(freeHtml,/Dailies complete/);
 assert.match(freeHtml,/Play unlimited regular Draft Runs\. With <a href="\/elite\/\?from=daily_handoff">Elite<\/a>, practice Powered Cube or choose your own sets\./);
 assert.match(freeHtml,/href="\/practice\/"[^>]*>Go to Practice<\/a>/);
 assert.doesNotMatch(freeHtml,/Start Another Draft Run|Powered Cube Practice|Choose your sets|Become Elite|Upgrade to Elite/);
 p.player.claimed=false;const guestHtml=dailyHomeMarkup(p,day);
 assert.match(guestHtml,/Create a free account/);
 assert.doesNotMatch(guestHtml,/Go to Practice|Start Another Draft Run/);
 assert.doesNotMatch(guestHtml,/Elite adds unlimited Powered Cube and custom-set drafts/);
});

test('linked accounts with unresolved usernames are warned before Dailies',()=>{
 const profile={player:{claimed:true},capabilities:['account'],ranking_identity:{eligible:false,reason:'username_taken'},daily_history:[]};
 const html=dailyHomeMarkup(profile,day);
 assert.match(html,/Choose a different display name\. That one is already taken/);
 assert.match(html,/Your Daily scores need a unique display name to appear on the leaderboard/);
 assert.match(html,/data-home-username/);
 const owned=dailyHomeMarkup({...profile,ranking_identity:{eligible:true,reason:null}},day);
 assert.doesNotMatch(owned,/data-home-username|Display name needs attention|Choose a different display name/);
});

test('home runtime isolates historical code and lazily loads profiles',()=>{
 const source=fs.readFileSync('bootstrap.mjs','utf8');
 const home=fs.readFileSync('daily-home.mjs','utf8');
 assert.doesNotMatch(source,/import\(['"]\.\/(app\.js|social\.mjs|home-today\.mjs|cube-home\.mjs|home-product\.mjs)/);
 assert.match(source,/historical-share\.mjs/);
 assert.match(source,/daily-home\.mjs/);
 assert.match(source,/renderDailyHome\(null,'checking'\)/,'Homepage must render an explicit neutral hydration state');
 assert.match(source,/refreshAccountSession\(\)/,'Account-change refreshes must revalidate the session instead of reading stale cached state');
 assert.match(source,/renderAccount\(\{source:'nav'\}\)/,'Account navigation routes guests to sign in and members to My Pack One');
 assert.doesNotMatch(home,/await identityReady;\s*const profile = await loadDailyStatus/,'Daily status must not wait serially behind the account read');
 assert.doesNotMatch(home,/data-home-elite|beginEliteUpgrade/,'Daily home must not duplicate Elite upsells now that Practice is a dedicated hub');
});

test('signed-in Daily home stays Daily-first until completion',()=>{
 const profiles=[
  {player:{claimed:true},capabilities:['account'],daily_history:[]},
  {player:{claimed:true},capabilities:['account','custom_corpus','unlimited_cube_practice'],daily_history:[]},
  {player:{claimed:true},capabilities:['account'],membership:{connected:true},daily_history:[row('mixed')]},
 ];
 for(const profile of profiles){
  const html=dailyHomeMarkup(profile,day);
  assert.doesNotMatch(html,/Free practice|Practice a Draft Run|Elite practice|Become Elite|Upgrade to Elite|Choose your sets|data-home-elite/);
  assert.doesNotMatch(html,/href="\/practice\/"/,'Practice handoff waits until all three Dailies are complete');
 }
 const completed={player:{claimed:true},capabilities:['account','custom_corpus','unlimited_cube_practice'],daily_history:['mixed','powered-cube','latest'].map(row)};
 const completedHtml=dailyHomeMarkup(completed,day);
 assert.match(completedHtml,/href="\/practice\/"[^>]*>Go to Practice<\/a>/);
 assert.doesNotMatch(completedHtml,/Free practice|Practice a Draft Run|Elite practice|Become Elite|Upgrade to Elite|Choose your sets/);
});

test('Method has no secondary link directory',()=>{
 const html=fs.readFileSync('methodology/index.html','utf8');assert.equal((html.match(/class="method-directory"/g)||[]).length,0);
});

// Guests should see the free-account rung after completing all three Dailies,
// while paid Practice options stay off the Daily home entirely.
test('a guest is not asked to pay on the Daily home',()=>{
 const complete=['mixed','powered-cube','latest'].map(row);
 for(const profile of [null,{player:{claimed:false},capabilities:[],daily_history:[]},
                       {player:{claimed:false},capabilities:[],daily_history:complete}]){
  const html=dailyHomeMarkup(profile,day);
  assert.doesNotMatch(html,/data-home-elite|Become Elite|Upgrade to Elite/);
 }
 const done=dailyHomeMarkup({player:{claimed:false},capabilities:[],daily_history:complete},day);
 assert.match(done,/Create a free account/);
 assert.doesNotMatch(done,/Practice a Draft Run/);
});

test('membership level does not change the unfinished Daily home',()=>{
 const base={player:{claimed:true},capabilities:['account','unlimited_regular_practice'],daily_history:[]};
 for(const profile of [
  base,
  {...base,membership:{connected:true}},
  {...base,capabilities:[...base.capabilities,'custom_corpus','unlimited_cube_practice'],membership:{connected:true}},
 ]){
  const html=dailyHomeMarkup(profile,day);
  assert.doesNotMatch(html,/Free practice|Elite practice|Become Elite|Upgrade to Elite|Choose your sets|Practice a Draft Run/);
 }
});

test('Daily reset and streak appear only after all three Dailies are complete for a signed-in account', () => {
 const entries=['mixed','powered-cube','latest'];
 const markup=(environments,claimed,state='ready')=>dailyHomeMarkup({
   player:{claimed},daily_streak:9,daily_history:environments.map(row)
 },day,state);
 const assertHidden=(html,scenario)=>{
   assert.doesNotMatch(html,/data-daily-reset|daily-home-streak|Checking streak/i,scenario);
   assert.doesNotMatch(html,/has-home-status/,scenario);
   assert.match(html,/daily-home-heading[^]*?Dailies/,scenario);
 };
 for(const count of [0,1,2]){
   assertHidden(markup(entries.slice(0,count),true),`signed in, ${count} finished`);
 }
 assertHidden(markup(entries,false),'guest completed all 3');
 assertHidden(markup(entries,true,'checking'),'still checking');
 assertHidden(markup(entries,true,'unavailable'),'progress unavailable');
 const complete=markup(entries,true);
 assert.match(complete,/class="daily-home has-home-status"/);
 assert.match(complete,/data-daily-reset/);
 assert.match(complete,/9-day streak/);
});

test('Leaderboards keep website-authored explanations and game names in the native app', () => {
 const web=fs.readFileSync('draft-run-product.mjs','utf8');
 const native=fs.readFileSync('mobile/src/screens/leaderboard.tsx','utf8');
 for(const text of [
   'First attempts only. Everyone gets the same packs.',
   'Every Daily score counts toward your season rating. The more Dailies you play, the smaller the deduction from your average. Skipping a day doesn’t lower your rating.',
   'Your best three Daily scores this week count toward your ranking. If you’ve played fewer than three, the missing scores count as zero.',
   'No scores yet.',
   'Loading leaderboard…',
 ]) {
   assert.ok(web.includes(text),'website missing approved board explanation: '+text);
   assert.ok(native.includes(text),'native is out of sync with web: '+text);
 }
 for(const old of ['See how the field drafted.', 'Ranked scores come from Pack One Daily runs validated to an eligible account.']) {
   assert.ok(!native.includes(old),'unapproved native-only leaderboard copy: '+old);
 }
 assert.match(native,/mixed: 'Draft Run', 'powered-cube': 'Cube', latest: 'Latest Set'/);
});


test('Daily homepage app badges link to the official platform listings without interrupting play',()=>{
 const apple='assets/store-badges/app-store-en-black.svg';
 const google='assets/store-badges/google-play-en.png';
 assert.ok(fs.existsSync(apple),'Apple first-party SVG must be present');
 assert.match(fs.readFileSync(apple,'utf8'),/<svg\b/,'Apple badge must be an SVG');
 const googlePng=fs.readFileSync(google);
 assert.equal(googlePng.subarray(0,8).toString('hex'),'89504e470d0a1a0a','Google first-party asset must be a PNG');
 assert.equal(googlePng.readUInt32BE(16),646);
 assert.equal(googlePng.readUInt32BE(20),250);
 assert.equal(fs.existsSync('assets/store-badges/google-play-en.svg'),false,'the mirrored Google SVG must not ship');
 const completeProfile={daily_history:['mixed','powered-cube','latest'].map(row),player:{claimed:true},capabilities:['account']};
 for(const [profile,state] of [[null,'ready'],[null,'checking'],[completeProfile,'ready']]) {
  const html=dailyHomeMarkup(profile,day,state);
  assert.equal((html.match(/class="daily-home-store-links"/g)||[]).length,1);
  assert.equal((html.match(/data-store-links/g)||[]).length,1);
  assert.ok(html.includes('data-store-badge="ios"'));
  assert.ok(html.includes('data-store-badge="android"'));
  assert.doesNotMatch(html,/data-store-label|Also on iPhone and Android/,'no redundant store promotion copy');
  assert.ok(html.indexOf('data-environment="latest"')<html.indexOf('class="daily-home-store-links"'));
  assert.ok(html.includes(`href="${MOBILE_STORE_URLS.ios}"`));
  assert.ok(html.includes(`href="${MOBILE_STORE_URLS.android}"`));
  assert.ok(html.includes(`src="/${apple}"`));
  assert.ok(html.includes(`src="/${google}"`));
  assert.match(html,/aria-label="Download Pack One on the App Store"/);
  assert.match(html,/aria-label="Get Pack One on Google Play"/);
  if(profile===completeProfile)assert.ok(html.indexOf('daily-home-practice')<html.indexOf('daily-home-store-links'));
 }
 const css=fs.readFileSync('daily-home.css','utf8');
 assert.match(css,/\.daily-home-store-links\s*\{/);
 assert.match(css,/\.daily-home-store-badges img\s*\{[^}]*height:52px/,'balanced 52px Apple badge');
 assert.match(css,/\.daily-home-store-badges img\.google-play-badge\s*\{[^}]*height:72px/,'Google PNG gets a 48px visible badge without cropping');
 assert.match(css,/\.daily-home-store-badges\s*\{[^}]*justify-content:space-evenly/,'badges are evenly spaced');
 assert.match(css,/\.daily-home-store-badges\s*\{[^}]*flex-wrap:nowrap/,'badges remain on one row');
 assert.match(css,/\.daily-home-store-badges\s*\{[^}]*gap:24px/,'clear space between badges');
 assert.doesNotMatch(css,/\.daily-home-store-links\s*\{[^}]*border-top/,'do not double the Daily row divider');
});


test('non-account copy keeps Daily titles short and free Draft Run access explicit',()=>{
 const home=dailyHomeMarkup(null,day);
 const nativeHome=fs.readFileSync('mobile/src/screens/index.tsx','utf8');
 for(const title of ['Draft Run','Powered Cube','Latest Set']){
  assert.ok(home.includes('<h2>'+title+'</h2>'),'Daily card title: '+title);
 }
 assert.doesNotMatch(home,/<h2>Daily (Draft Run|Powered Cube|Latest Set)<\/h2>/);
 assert.match(nativeHome,/mixed: 'Draft Run'/);
 assert.match(nativeHome,/latest: 'Latest Set'/);
 const copy='Play as many regular Draft Runs as you want with a free account. Elite adds custom set practice and unlimited Powered Cube runs.';
 const practice=fs.readFileSync('practice/index.html','utf8');
 const nativePractice=fs.readFileSync('mobile/src/screens/practice.tsx','utf8');
 assert.ok(practice.replace('<a href="/elite/?from=practice_intro">Elite</a>','Elite').includes(copy),'website describes free and Elite modes precisely');
 assert.ok(practice.includes('<a href="/elite/?from=practice_intro">Elite</a>'),'Practice links the existing Elite copy');
 assert.ok(nativePractice.includes(copy),'native practice mirrors the website');
 assert.ok(practice.includes('Choose one set or mix several, then filter by rarity, pick, difficulty and more.'));
 assert.ok(nativePractice.includes('Choose one set or mix several, then filter by rarity, pick, difficulty and more.'));
 assert.doesNotMatch(practice, /<p class="eyebrow">Practice<\/p>/);
 assert.doesNotMatch(nativePractice, /<Text style=\{styles\.eyebrow\}>PRACTICE<\/Text>/);
 assert.doesNotMatch(practice,/play what sets you want, when you want/);
});

test('non-account Learn copy gives players useful destinations instead of generic open actions',()=>{
 const lede='See how scoring works, where the picks come from, and what to look for when you disagree with the model.';
 const web=fs.readFileSync('learn/index.html','utf8');
 const native=fs.readFileSync('mobile/src/screens/learn.tsx','utf8');
 assert.ok(web.includes(lede));
 assert.ok(native.includes(lede));
 for(const action of ['How to play','See scoring','How the model works','Browse sets','Read guide']){
  assert.ok(native.includes(action),action);
 }
 assert.doesNotMatch(native,/Open in Pack One →|Open packone\.pro →/);
});

test('pick results avoid duplicate visible narration while retaining spoken context',()=>{
 const web=fs.readFileSync('draft-run-product.mjs','utf8');
 const native=fs.readFileSync('mobile/app/draft-run.tsx','utf8');
 assert.ok(web.includes(":'How you did'"),'web result heading');
 assert.ok(native.includes("resultTitle: 'How you did'"),'native result heading');
 assert.ok(web.includes('compactResultLabel(answer,compactSentence)'),'web still announces both picks');
 assert.doesNotMatch(web,/<p>\$\{esc\(compactSentence\)\}<\/p>/,'web does not repeat the selection below the reveal');
 assert.ok(native.includes('accessibilityLabel={`${trophyRevealSentence(answer)}${compactSentence ?'), 'native still announces both picks');
 assert.doesNotMatch(native,/testID="feedback-choice"/,'native does not show duplicate pick sentence');
 for(const content of [web,native]){
  assert.ok(content.includes('Share your score without spoiling the cards.'));
  assert.doesNotMatch(content,/Friends can play the same Daily/,'next-day share links must not promise a replay');
 }
});


test('player-facing surfaces avoid known internal and filler phrases',()=>{
 const files=['daily-home.mjs','practice/index.html','practice-page.mjs','draft-run-product.mjs','draft-run-feedback.mjs','results-settings.mjs','mobile/src/screens/index.tsx','mobile/src/screens/practice.tsx','mobile/app/draft-run.tsx','mobile/src/reveal.ts','mobile/app/shared-run.tsx','mobile/app/creator-run.tsx','mobile/app/membership.tsx'];
 for(const path of files){
  const source=fs.readFileSync(path,'utf8');
  for(const phrase of ['Want another eight picks?','failed lookup','current signed-in account','refresh access','real trophy-draft decisions','Your saved run is not discarded or replaced by a new attempt.']){
   assert.ok(!source.toLowerCase().includes(phrase.toLowerCase()),path+' contains discouraged player-facing copy: '+phrase);
  }
 }
});
