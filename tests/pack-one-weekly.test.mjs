import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {weeklyDue,weeklyWindow,hardestDaily,easiestPick,topFive,pickOfWeek,assertNamedPublicationTime,FORMATS} from '../scripts/pack-one-weekly-data.mjs';
import {buildWeeklyEditorial,weeklyEditorialHtml} from '../scripts/pack-one-weekly-editorial.mjs';
import {weeklyArticleMarkup,loadWeeklyBrand,STORE_LINKS} from '../scripts/pack-one-weekly-render.mjs';
import {weeklyPickGate,weeklyPickTitle,weeklyPickKey,weeklyPickEditionHash,makeWeeklyPickFeed,checkFrozenWeeklyPick,refreshWeeklyPick,runWeeklyPickFeed,coverFor} from '../scripts/patreon-weekly-pick-feed.mjs';
import {pickWindow,checkNativePickFeed} from '../patreon-native-additional-contract.mjs';

const dates={mon:new Date('2026-11-30T18:00:00Z'),wed:new Date('2026-12-02T16:00:00Z'),thu:new Date('2026-12-03T16:00:00Z')};
const cards=['one','two','three'].map((id,i)=>({id,name:'Fixture card '+(i+1),image_url:'https://cards.scryfall.io/normal/front/a/b/'+id+'.jpg',rarity:'common',model_probability:.3}));
const row=(day='2026-11-27',environment='latest',votes={one:41,two:36,three:27})=>({day,environment,set_id:'fra',puzzle_id:'fixture-puzzle-'+day,round:2,pick_number:2,payload:{historical_pick_id:'two',candidates:cards,prior_picks:cards.slice(0,1)},votes});
const fixtureName='Fixture Leader';
const cover=Buffer.alloc(6000,1);cover[0]=255;cover[1]=216;cover[2]=255;

test('Monday noon Central and prior completed Pacific week; DST changes UTC hour',()=>{
 assert.deepEqual(weeklyWindow(dates.mon),{start:'2026-11-23',end:'2026-11-29'});
 assert.equal(weeklyDue(new Date('2026-11-30T17:59:59Z')),null);
 assert.equal(weeklyDue(dates.mon).key,'pack-one-weekly:recap:2026-11-29');
 assert.equal(weeklyDue(new Date('2026-12-01T18:00:00Z')),null);
 assert.equal(weeklyDue(new Date('2026-07-06T16:59:00Z')),null);
 assert.equal(weeklyDue(new Date('2026-07-06T17:00:00Z')).end,'2026-07-05');
 assert.deepEqual(FORMATS,['mixed','powered-cube','latest']);
});

test('named collection must wait for launch and original global cutoff',async()=>{
 const query=async()=>({rows:[{active:true,launch_at:'2026-11-16T15:33:00Z',first_publication_at:'2026-11-30T15:33:00Z'}]});
 await assert.rejects(()=>assertNamedPublicationTime(query,new Date('2026-11-30T15:32:59Z')),/weekly-privacy-cutoff/);
 await assertNamedPublicationTime(query,dates.mon);
 await assert.rejects(()=>assertNamedPublicationTime(async()=>({rows:[{active:false}]}),dates.mon),/weekly-privacy-cutoff/);
});

test('hardest Daily needs a full comparable week, sufficient sample, meaningful drop',()=>{
 const rows=Array.from({length:7},(_,i)=>({day:'2026-11-'+(23+i),environment:'mixed',runs:40,mean:i===6?73:83}));
 const hard=hardestDaily(rows);
 assert.equal(hard.day,'2026-11-29');
 assert.equal(hard.rest,83);
 assert.equal(hard.gap,10);
 assert.equal(hardestDaily(rows.slice(1)),null);
 assert.equal(hardestDaily(rows.map(r=>({...r,runs:10}))),null);
 assert.equal(hardestDaily(rows.map(r=>({...r,mean:83}))),null);
});
test('easiest pick uses trophy matches, full denominator, real card URLs',()=>{
 const easy=row('2026-11-25','latest',{one:2,two:98});
 const low=row('2026-11-26','mixed',{one:20,two:80});
 const noArt={...easy,payload:{...easy.payload,candidates:[...cards.slice(0,2),{...cards[2],image_url:'https://example.invalid/a'}]}};
 assert.equal(easiestPick([low,easy]).match_pct,98);
 assert.equal(easiestPick([low,easy]).trophy_name,'Fixture card 2');
 assert.equal(easiestPick([noArt]),null);
 assert.equal(easiestPick([row('2026-11-25','latest',{two:49})]),null);
 assert.equal(easiestPick([row('2026-11-25','latest',{two:98,unknown:2})]),null);
 assert.equal(topFive([{rank:1},{rank:2},{rank:5},{rank:5},{rank:7}]).length,4);
});

test('approved recap layout, first-place highlight, no hardest pick or season commentary, official footer',async()=>{
 const brand=await loadWeeklyBrand();
 const board=environment=>({environment,rows:[{rank:1,name:fixtureName,score:98.7,average_score:97.1,days:6}]});
 const markup=weeklyArticleMarkup({start:'2026-11-23',end:'2026-11-29',weekly:FORMATS.map(board).reverse(),perfectDailies:[],
  hardest:{...board('mixed'),day:'2026-11-29',mean:73,rest:83},
  easiest:easiestPick([row('2026-11-25','latest',{one:2,two:98})]),
  seasonName:'Fixture Set',seasonBoards:FORMATS.map(board)},brand);
 assert.match(markup,/Last Week&#39;s Weekly Winners/);
 assert.equal((markup.match(/class="weekly-winner"/g)||[]).length,3);
 assert.ok(markup.indexOf('week-mixed')<markup.indexOf('week-powered-cube')&&markup.indexOf('week-powered-cube')<markup.indexOf('week-latest'));
 assert.match(markup,/98% of you got this one right!/);
 assert.match(markup,/Trophy drafter:/);
 assert.match(markup,/id="hardest-daily"/);
 assert.doesNotMatch(markup,/A pick from the Daily|Hardest Pick|moved into|Oct 21–Nov 22/);
 assert.match(markup,/Fixture Set season/);
 assert.ok(markup.includes(STORE_LINKS.ios)&&markup.includes(STORE_LINKS.android)&&markup.includes('Play Pack One · packone.pro'));
 assert.ok(brand.logo.startsWith('data:image/svg+xml;base64,')&&brand.ios.startsWith('data:image/svg+xml;base64,')&&brand.android.startsWith('data:image/png;base64,'));
});

test('Wednesday and Thursday share one immutable weekly identity; all other days excluded',()=>{
 const wed=weeklyPickGate(dates.wed),thu=weeklyPickGate(dates.thu);
 assert.equal(wed.publication_day,'2026-12-02');
 assert.equal(wed.key,thu.key);assert.equal(wed.publication_day,thu.publication_day);
 assert.equal(wed.backup,false);assert.equal(thu.backup,true);
 assert.equal(weeklyPickGate(dates.mon),null);
 assert.equal(weeklyPickGate(new Date('2026-12-01T16:00Z')),null);
 assert.equal(weeklyPickGate(new Date('2026-12-04T16:00Z')),null);
 assert.equal(weeklyPickGate(new Date('2026-12-02T08:59:59Z')),null);
 assert.equal(weeklyPickGate(new Date('2026-12-02T09:00Z')).publication_day,wed.publication_day);
 assert.equal(weeklyPickGate(new Date('2026-12-03T09:00Z')).publication_day,wed.publication_day);
 assert.equal(weeklyPickGate(new Date('2026-07-08T07:59:59Z')),null);
 assert.equal(weeklyPickGate(new Date('2026-07-08T08:00Z')).publication_day,'2026-07-08');
});
test('the early GitHub feed cannot open the native 9 AM Central draft window in either season',()=>{
 for(const [prepared,before,eligible] of [
  ['2026-12-16T09:07Z','2026-12-16T14:59:59Z','2026-12-16T15:00Z'],
  ['2026-12-17T09:07Z','2026-12-17T14:59:59Z','2026-12-17T15:00Z'],
  ['2026-07-08T08:07Z','2026-07-08T13:59:59Z','2026-07-08T14:00Z'],
  ['2026-07-09T08:07Z','2026-07-09T13:59:59Z','2026-07-09T14:00Z']
 ]){
  const gate=weeklyPickGate(new Date(prepared));
  assert.ok(gate);
  assert.equal(pickWindow(new Date(prepared)),null);
  assert.equal(pickWindow(new Date(before)),null);
  assert.equal(pickWindow(new Date(eligible)).publication_day,gate.publication_day);
 }
});
test('early preparation freezes one Wednesday edition; 08:52 refresh and Thursday recovery reuse it',async()=>{
 const early=new Date('2026-12-16T09:07Z'),refresh=new Date('2026-12-16T14:52Z'),thursday=new Date('2026-12-17T09:07Z');
 const env={GITHUB_EVENT_NAME:'schedule',GITHUB_TOKEN:'fixture',PATREON_CREATOR_ACCESS_TOKEN:'fixture'};
 const paths=[],writes=[],selectedDays=[];
 const run=now=>runWeeklyPickFeed({env,now,attest:async()=>{},read:async filename=>{
  paths.push(filename);
  return writes.length?{content:Buffer.from(JSON.stringify(writes.at(-1).feed)).toString('base64')}:null;
 },readRows:async day=>{
  assert.equal(writes.length,0);
  selectedDays.push(day);
  return day==='2026-12-11'?[row(day)]:[];
 },render:async()=>{assert.equal(writes.length,0);return cover;},find:async()=>null,write:async entry=>writes.push(entry)});
 assert.equal((await run(early)).status,'ready');
 const initial=writes[0];
 assert.deepEqual(selectedDays,['2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-12','2026-12-13']);
 const nativeOpens=new Date('2026-12-16T15:00Z'),nativeGate=pickWindow(nativeOpens);
 assert.throws(()=>checkNativePickFeed(initial.feed,{gate:nativeGate,now:nativeOpens}),/stale-feed/);
 assert.equal((await run(refresh)).status,'ready');
 assert.doesNotThrow(()=>checkNativePickFeed(writes[1].feed,{gate:nativeGate,now:nativeOpens}));
 assert.equal((await run(thursday)).backup,true);
 assert.deepEqual(paths,Array(3).fill('contents/2026-12-16/post.json?ref=packone-patreon-feed'));
 assert.deepEqual(writes.map(({feed})=>feed.edition_sha256),Array(3).fill(initial.feed.edition_sha256));
 assert.deepEqual(writes.map(({cover})=>Boolean(cover)),[true,false,false]);
});
test('weekly debate selects previous-week qualifying split and freezes identical title/image',async()=>{
 const wed=weeklyPickGate(dates.wed),thu=weeklyPickGate(dates.thu);
 const feature=pickOfWeek([row('2026-11-24','mixed'),row()]);
 assert.equal(feature.environment,'latest');
 const feed=makeWeeklyPickFeed({feature,cover,gate:wed});
 assert.equal(feed.title,'Pack One Pick of the Week');
 assert.equal(feed.title,weeklyPickTitle(wed.end));
 assert.equal(feed.publication_key,weeklyPickKey(wed.publication_day));
 assert.equal(feed.edition_sha256,weeklyPickEditionHash(feed));
 assert.ok(feed.body.includes(feature.day));
 const retitled={...feed,title:'A future server-defined headline'};
 assert.equal(weeklyPickEditionHash(retitled),feed.edition_sha256);
 assert.equal(checkFrozenWeeklyPick(retitled,thu),retitled);
 assert.throws(()=>checkFrozenWeeklyPick({...feed,body:feed.body+' changed'},thu),/frozen-invalid/);
 assert.throws(()=>checkFrozenWeeklyPick({...feed,publication_key:'pick-of-week:2026-12-09'},thu),/frozen-invalid/);
 const legacy={...feed,title:'Pack One Pick of the Week — '+wed.end};
 delete legacy.publication_key;delete legacy.edition_sha256;
 assert.equal(checkFrozenWeeklyPick(legacy,thu),legacy);
 assert.throws(()=>checkFrozenWeeklyPick({...legacy,title:feed.title},thu),/frozen-invalid/);
 assert.equal(feed.version,2);
 assert.equal(checkFrozenWeeklyPick(feed,thu),feed);
 assert.throws(()=>checkFrozenWeeklyPick({...feed,feature_day:'2026-11-30'},thu),/frozen-invalid/);
 const verified=await refreshWeeklyPick(feed,wed,{now:dates.wed,find:async opts=>{
  assert.equal(opts.edition.body,feed.body);assert.equal(opts.edition.publicationDay,feed.publication_day);
  return {url:'https://www.patreon.com/posts/123'};
 }});
 const backup=await refreshWeeklyPick(verified,thu,{now:dates.thu,find:async opts=>{
  assert.equal(opts.edition.expectedId,'123');return {url:'https://www.patreon.com/posts/123'};
 }});
 const legacyVerified=await refreshWeeklyPick(legacy,thu,{now:dates.thu,find:async opts=>{
  assert.equal(opts.title,legacy.title);assert.equal(opts.edition,undefined);return {url:'https://www.patreon.com/posts/124'};
 }});
 assert.equal(legacyVerified.title,legacy.title);
 assert.equal(backup.title,verified.title);assert.equal(backup.image_sha256,verified.image_sha256);
 await assert.rejects(()=>refreshWeeklyPick(verified,thu,{find:async()=>null}),/public-receipt-missing/);
 await assert.rejects(()=>refreshWeeklyPick(feed,thu,{find:async()=>{throw Error('unavailable');}}),/unavailable/);
});
test('Thursday recovery does not regenerate an already frozen post',async()=>{
 const gate=weeklyPickGate(dates.wed);
 const feed=makeWeeklyPickFeed({feature:pickOfWeek([row()]),cover,gate});
 const env={GITHUB_EVENT_NAME:'schedule',GITHUB_TOKEN:'fixture',PATREON_CREATOR_ACCESS_TOKEN:'fixture'};
 const writes=[];
 const result=await runWeeklyPickFeed({env,now:dates.thu,attest:async()=>{},read:async()=>({content:Buffer.from(JSON.stringify(feed)).toString('base64')}),readRows:async()=>assert.fail('frozen data must not be recomputed'),render:async()=>assert.fail('frozen media must not be regenerated'),find:async()=>({url:'https://www.patreon.com/posts/123'}),write:async x=>writes.push(x)});
 assert.equal(result.status,'verified');
 assert.equal(writes.length,1);
 assert.equal(writes[0].feed.title,feed.title);
 assert.equal(writes[0].cover,undefined);
 const skipped=await runWeeklyPickFeed({env,now:dates.mon,attest:async()=>assert.fail('no access outside window')});
 assert.equal(skipped.status,'outside-window');
});
test('only an aggregate weekly pick workflow writes public media; no named recap CLI or artifact',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/patreon-desktop-feed.yml',import.meta.url),'utf8');
 assert.match(workflow,/3,4'/);
 assert.doesNotMatch(workflow,/collectWeeklyRecap|captureWeeklyRecap|upload-artifact/);
 const named=readFileSync(new URL('../scripts/pack-one-weekly-data.mjs',import.meta.url),'utf8');
 assert.doesNotMatch(named,/console\.log|process\.argv|writeFile/);
});


test('weekly pick cover completes the asynchronous screenshot before closing Chromium',async()=>{
 const feature=pickOfWeek([row()]);
 assert.ok(feature);
 let closed=false,screenshots=0;
 const page={route:async()=>{},setContent:async()=>{},evaluate:async()=>true,locator:selector=>{
  assert.equal(selector,'.cover');
  return {screenshot:async()=>{screenshots++;await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,false);return cover;}};
 }};
 const chromiumImpl={launch:async()=>({newPage:async()=>page,close:async()=>{closed=true;}})};
 assert.equal(await coverFor(feature,{chromiumImpl}),cover);
 assert.equal(screenshots,1);assert.equal(closed,true);
});

 test('native weekly editorial preserves headings, ties, privacy escaping, separate media and real highlights',()=>{
 const board=environment=>({environment,rows:[{rank:1,name:'Fixture <leader>',score:98.7,average_score:97.1,days:6},{rank:2,name:'Fixture B',score:96},{rank:2,name:'Fixture C',score:96},{rank:6,name:'Excluded',score:80}]});
 const weekly=FORMATS.map(board).reverse();
 const seasonBoards=FORMATS.map(environment=>({environment,rows:[{rank:1,name:'Fixture',score:85.1,average_score:90,days:12}]}));
 const easy=easiestPick([row('2026-11-25','latest',{two:100})]);
 const article={start:'2026-11-23',end:'2026-11-29',weekly,seasonBoards,seasonName:'Fixture Set',
  perfectDailies:FORMATS.map(environment=>({day:'2026-11-25',environment,name:'Fixture <leader>'})),
  hardest:{...board('mixed'),day:'2026-11-25',mean:73,rest:83},easiest:easy};
 const result=buildWeeklyEditorial(article),html=weeklyEditorialHtml(result);
 assert.match(html,/<h2>Last Week&#39;s Weekly Winners<\/h2>/);
 assert.match(html,/Fixture &lt;leader&gt; scored 100 in all three Daily formats/);
 assert.match(html,/100% of you got this one right!/);
 assert.match(html,/73\.0, compared with 83\.0/);
 assert.match(html,/85\.1 rating · 90\.0 average · 12 days/);
 assert.doesNotMatch(html,/<leader>|Excluded|<img|Hardest Pick/);
 assert.equal(result.blocks.filter(b=>b.type==='rank'&&b.rank===2).length,8);
 assert.deepEqual(result.media.map(x=>x.id),['week-mixed','week-powered-cube','week-latest','perfect-dailies','hardest-daily','easiest-pick','season-mixed','season-powered-cube','season-latest','weekly-footer']);
 const reduced=buildWeeklyEditorial({...article,perfectDailies:[],hardest:null,easiest:null});
 assert.doesNotMatch(weeklyEditorialHtml(reduced),/Perfect Dailies|Hardest Daily|Easiest Pick/);
 });
 test('weekly highlight queries use the saved schedule corpus rather than current deployment lineage',()=>{
 const source=readFileSync(new URL('../scripts/pack-one-weekly-data.mjs',import.meta.url),'utf8');
 assert.match(source,/d\.corpus_version=\$\{alias\}\.details_json/);
 assert.equal((source.match(/\$\{scheduledCorpus\('s'\)\}/g)||[]).length,2);
 assert.doesNotMatch(source,/pgArray\(lineage\)/);
 });

test('consecutive weekly feed editions share a headline but have independent immutable keys and hashes',()=>{
 const first=weeklyPickGate(dates.wed),second=weeklyPickGate(new Date('2026-12-09T16:00Z'));
 const a=makeWeeklyPickFeed({feature:pickOfWeek([row('2026-11-27')]),cover,gate:first});
 const b=makeWeeklyPickFeed({feature:pickOfWeek([row('2026-12-04')]),cover,gate:second});
 assert.equal(a.title,b.title);assert.equal(b.title,'Pack One Pick of the Week');
 assert.notEqual(a.publication_key,b.publication_key);assert.notEqual(a.edition_sha256,b.edition_sha256);
 assert.match(a.body,/2026-11-27/);assert.match(b.body,/2026-12-04/);
 assert.throws(()=>checkFrozenWeeklyPick(a,second),/frozen-invalid/);
});

test('Monday recap uses closed Flashback winners, including ties, with publication privacy',async()=>{
 const {flashbackWinners}=await import('../scripts/pack-one-weekly-data.mjs');
 const {nativeTextManifest}=await import('../weekly-native-contract.mjs');
 const placement=[],window=weeklyWindow(new Date('2027-01-18T18:00:00Z'));
 const query=async(sql,params)=>{
  if(sql.includes('account_links'))return {rows:[{auth_id:params[0]}]};
  assert.match(sql,/s.rank=1/);
  assert.match(sql,/ends_on BETWEEN/);
  assert.deepEqual(params,['2027-01-11','2027-01-17']);
  return {rows:['Fixture & One','Private Fixture'].map((display_name,i)=>({display_name,day:'2027-01-11',
   short_name:'Avatar',closed:'event',player_id:String(i),score:'96.7',rank:1,days:4}))};
 };
 const flashbacks=await flashbackWinners(query,window,placement,async(_,id)=>id==='0'?'Fixture & One':'Anonymous player');
 assert.deepEqual(placement,[{authId:'0',name:'Fixture & One'}]);
 const article={...window,flashbacks,weekly:FORMATS.map(environment=>({environment,rows:[]})),seasonBoards:[]};
 const editorial=buildWeeklyEditorial(article);
 nativeTextManifest(editorial,window.end,{flexibleSlots:true});
 for(const html of [weeklyEditorialHtml(editorial),weeklyArticleMarkup(article,{logo:'a',ios:'b',android:'c'})]){
  assert.match(html,/Flashback Draft: Avatar/);
  assert.match(html,/Fixture &amp; One and Anonymous player/);
  assert.match(html,/tied for first with a score of 96.7/);
  assert.doesNotMatch(html,/Private Fixture/);
 }
 assert.deepEqual(await flashbackWinners(async()=>({rows:[]}),window,[]),[]);
 await assert.rejects(()=>flashbackWinners(async()=>({rows:[{closed:null}]}),window,[]),/unsettled/);
});
