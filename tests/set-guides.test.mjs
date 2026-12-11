import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {GUIDE_IDS,hasSetGuide,setGuidePath,renderSetGuide,renderResults,loadSetGuide} from '../set-guides.mjs';

test('published guides have complete, sourced content and valid comparable snapshots',async()=>{
  const names=JSON.parse(await readFile('data/set-display-names.json','utf8')).names;
  const sitemap=await readFile('sitemap.xml','utf8');
  for(const id of GUIDE_IDS){
    const guide=JSON.parse(await readFile(`sets/guides/data/${id}.json`,'utf8'));
    assert.equal(guide.id,id);assert.equal(guide.name,names[id]);
    assert.ok(Array.isArray(guide.notes)&&guide.notes.length<=3);assert.ok(guide.notes.every(n=>n.length>10));
    assert.ok(guide.archetypes.length>=5);assert.ok(guide.sources.length);
    assert.ok(Number.isFinite(Date.parse(guide.reviewedAt)));
    for(const source of guide.sources)assert.equal(new URL(source.url).protocol,'https:');
    const seen=new Set();
    for(const a of guide.archetypes){assert.match(a.colors,/^[WUBRG]{1,3}$/);assert.ok(a.name&&a.plan&&a.detail);assert.ok(!seen.has(a.colors));seen.add(a.colors);}
    if(guide.results){
      const r=guide.results;assert.equal(r.format,'PremierDraft');assert.equal(r.period,'ALL_TIME');assert.equal(r.userGroup,'all');assert.equal(r.splashes,false);
      assert.equal(r.rows.length,10);assert.equal(new Set(r.rows.map(x=>[...x.colors].sort().join(''))).size,10);
      assert.ok(Number.isFinite(Date.parse(r.retrievedAt)));
      assert.equal(new URL(r.sourceUrl).hostname,'www.17lands.com');
      for(const row of [...r.rows,r.baseline]){assert.ok(Number.isInteger(row.games)&&row.games>=0);assert.ok(Number.isInteger(row.wins)&&row.wins>=0&&row.wins<=row.games);}
      for(const row of r.rows)assert.equal(row.colors.length,r.colorCount);
      assert.equal(r.baseline.games,r.rows.reduce((sum,row)=>sum+row.games,0));assert.equal(r.baseline.wins,r.rows.reduce((sum,row)=>sum+row.wins,0));
    }else assert.ok(guide.resultsNote);
    const html=await readFile(`sets/${id}/guide/index.html`,'utf8');
    assert.ok(html.includes(renderSetGuide(guide)),`${id} generated page matches reviewed JSON`);
    assert.ok(sitemap.includes(`https://packone.pro${setGuidePath(id)}`));
  }
});

test('results keep the existing minimum game count and use plain color labels',()=>{
  const guide={archetypes:[],results:{formatLabel:'Premier Draft (BO1)',colorCount:2,retrievedAt:'2026-10-18',rows:[{colors:'WU',wins:499,games:499},{colors:'BG',wins:280,games:500}],sourceUrl:'https://www.17lands.com/deck_color_data'}};
  const html=renderResults(guide);
  assert.match(html,/<tbody><tr><th[^>]*>.*?Black–Green/);assert.doesNotMatch(html,/100\.0%/);assert.match(html,/56\.0%/);assert.match(html,/<th scope="col">Deck colors<\/th>/);
});

test('unknown sets never publish dead links or fetch arbitrary paths',async()=>{
  assert.equal(hasSetGuide('ECL'),true);assert.equal(setGuidePath('ECL'),'/sets/ecl/guide/');assert.equal(setGuidePath('../unknown'),null);
  await assert.rejects(loadSetGuide('../unknown'),/No guide/);
});


test('set-guide headings read like draft advice without losing the evidence',async()=>{
 const cube=JSON.parse(await readFile('sets/guides/data/powered-cube.json','utf8'));
 assert.match(renderSetGuide(cube),/<h3>Draft notes<\/h3>/);
 assert.match(renderResults(cube),/No win rates for Powered Cube/);
 const guide=JSON.parse(await readFile('sets/guides/data/fra.json','utf8'));
 const html=renderSetGuide(guide);
 assert.match(html,/<h3>Draft notes<\/h3>/);
 assert.match(html,/<h3>Archetypes<\/h3>/);
 assert.match(html,/17Lands win rates/);
 assert.doesNotMatch(html,/Common decks in this set|What to know about|has the highest observed win rate/);
 assert.match(html,/<th scope="col">Deck colors<\/th>/);
 assert.doesNotMatch(html,/Format reminders|Observed color results/);
 for(const [path,oldText,newText] of [
  ['learn/first-pick-discipline/index.html','A routine that helps:','Which of the remaining cards would you take?'],
  ['learn/staying-open/index.html','A practical test:','Would you try green for Mirkwood Pathmaker or take Plunder the Trollshaws to go with Bard?'],
  ['learn/card-strength-vs-fit/index.html','A useful routine:','What would Plan for All Outcomes add?'],
 ]){
  const body=await readFile(path,'utf8');
  assert.ok(body.includes(newText),path+' has the specific prompt');
  assert.ok(!body.includes(oldText),path+' no longer has the template label');
 }
});

test('Star Trek guide is published with all ten themes and six mechanics',async()=>{
  assert.equal(hasSetGuide('TRK'),true);
  assert.equal(setGuidePath('TRK'),'/sets/trk/guide/');
  const guide=JSON.parse(await readFile('sets/guides/data/trk.json','utf8'));
  assert.equal(guide.guideStatus,undefined);
  assert.equal(guide.archetypes.length,10);
  assert.equal(guide.mechanics.length,6);
  assert.match(renderSetGuide(guide),/Stardates/);
  assert.ok(guide.results.baseline.games>0);
});


test('every rendered guide omits methodology and unnecessary copy',async()=>{
  for(const id of GUIDE_IDS){
    const guide=JSON.parse(await readFile(`sets/guides/data/${id}.json`,'utf8'));
    const page=await readFile(`sets/${id}/guide/index.html`,'utf8');
    assert.doesNotMatch(page,/A quick refresher before your next pick|Put it into practice|Ready for your next pick\?|has the highest observed win rate/);
    assert.match(page,/<span>Sources<\/span>/);
    assert.equal(page.includes('<h3>Draft notes</h3>'),guide.notes.length>0);
    assert.match(renderSetGuide(guide,{id:'set-guide-dialog'}),/<span>Sources<\/span>/);
    assert.doesNotMatch(renderSetGuide(guide,{id:'set-guide-dialog'}),/sample average|return events|same sample|Guide reviewed|no splashes|all users|fewer than 500 games/i);
    assert.doesNotMatch(page,/Win rates are by deck color|Compare them with the sample average|No rate is shown for fewer than 500 games|All-time data may include return events|same sample|all users|no splashes|Guide reviewed|All-time data, retrieved|Colors \/ theme|early-format snapshot|card-level snapshot|technical qualification|About the data/i);
    if(guide.results){
      assert.match(page,/<caption>Premier Draft<\/caption>/);
      assert.match(page,/<th scope="col">Deck colors<\/th>/);
      assert.match(page,/Average win rate/);
      assert.match(page,/View on 17Lands/);
      assert.doesNotMatch(renderResults(guide),/<small>/);
    }
    if(guide.copyReviewedAt)assert.ok(Number.isFinite(Date.parse(guide.copyReviewedAt)));
  }
});


test('draft notes read as player advice and retain dated research sources',async()=>{
  const guide=JSON.parse(await readFile('sets/guides/data/trk.json','utf8'));
  const advice=guide.notes.join(' ');
  assert.doesNotMatch(advice,/early 17Lands data|card report|November \d+/i);
  assert.match(advice,/Cloak and Phaser/);
  assert.match(advice,/The Traveler/);
  assert.doesNotMatch(advice,/November \d+ (?:card report|report)/i);
  assert.ok(guide.sources.some(s=>s.url.includes('star-trek-red-alert-the-red-shirts-are-winning')));
  assert.ok(guide.sources.some(s=>s.url.includes('star-trek-over-and-underperformers')));
  const dsk=JSON.parse(await readFile('sets/guides/data/dsk.json','utf8'));
  assert.match(dsk.archetypes.find(a=>a.colors==='GW').plan,/second main phase begins/);
  const lci=JSON.parse(await readFile('sets/guides/data/lci.json','utf8'));
  assert.ok(lci.notes.some(n=>n.includes("Tokens don't count")));
});
