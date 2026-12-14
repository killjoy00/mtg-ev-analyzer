import test from 'node:test';
import assert from 'node:assert/strict';
import {rotationAt,previewPlan,previewFlashback} from '../worker/flashback-preview.mjs';
import {reconcile} from '../scripts/check-flashback-calendar.mjs';
import calendar from '../data/flashback-calendar.json' with {type:'json'};
import versions from '../model-versions.json' with {type:'json'};
import {DIFFICULTY_SLOTS} from '../draft-run-difficulty.mjs';

const html=`<h3>Premier Draft</h3><ul><li>January 5–11: Other</li></ul>
<h3 id="flash">Flashback Premier Draft</h3><ul>
<li>December 29–January 4: Theros Beyond Death</li>
<li>January 5&ndash;11: <em>Magic: The Gathering&reg; | Avatar: The Last Airbender™</em></li>
<li>January 12–18: Duskmourn: House of Horror</li>
<li>January 19–25: The Lost Caverns of Ixalan</li>
<li>January 26–February 1: Magic: The Gathering®—FINAL FANTASY™</li></ul>
<h3>Quick Draft</h3><ul><li>January 5–11: Other</li></ul>`;
test('reviewed Premier events only, no inferred variants or silent changes',()=>{
  assert.deepEqual(reconcile(html).events,calendar.events);
  for(const changed of [html.replace('5&ndash;11','5–12'),html.replace('House of Horror','House of Horror (variant)'),
    html.replace('Flashback Premier','Traditional'),html.replace('February 1','February 30'),
    html.replace('<li>January 19–25: The Lost Caverns of Ixalan</li>','')])
    assert.throws(()=>reconcile(changed));
});
test('no teaser before launch, Pacific date boundaries and no permanent fourth slot',()=>{
  assert.deepEqual(rotationAt('2027-01-05T07:59:59Z'),{active:[],next:[]});
  const opening=rotationAt('2027-01-05T08:00Z');
  assert.equal(opening.active[0].setId,'tla');
  assert.equal(opening.next[0].setId,'dsk');
  assert.equal(rotationAt('2027-01-12T07:59Z').active[0].setId,'tla');
  assert.equal(rotationAt('2027-01-12T08:00Z').active[0].setId,'dsk');
  assert.deepEqual(rotationAt('2027-02-02T08:00Z'),{active:[],next:[]});
});
test('overlap survives Pacific daylight saving transition',()=>{
  const events=calendar.events.slice(0,2).map(e=>({...e,start:'2027-03-14',end:'2027-03-14'}));
  assert.equal(rotationAt('2027-03-14T07:59Z',events).active.length,0);
  assert.equal(rotationAt('2027-03-15T06:59Z',events).active.length,2);
  assert.equal(rotationAt('2027-03-15T07:00Z',events).active.length,0);
});
const now='2027-01-05T18:00Z';
const evidence={setId:'tla',format:'PremierDraft',eventName:calendar.events[0].name,poolVerified:true,
  status:'Live',corpusVersion:versions.v7.corpus_version,modelVersion:versions.v7.model_version,
  metrics:{archiveValid:true,versionValid:true,qualifiedTrophies:59,usablePuzzles:400,minimumPickBandSources:18,
    accountingValid:true,brokenTrajectories:0,qualifiedExclusionRate:.1,metadataCoverage:1,imageCoverage:1,
    invalidSupport:0,validation:{heldout:true,examples:400,logLoss:1,top1:.5,meanRank:2,calibrationError:.05}}};
test('no fallback for inactive, stale or unverified sets',()=>{
  assert.throws(()=>previewPlan(now,'dsk',evidence,now));
  assert.throws(()=>previewPlan(now,'tla',evidence,'2027-01-02T10:00Z'));
  for(const changes of [{format:'QuickDraft'},{setId:'fin'},{status:'Paused'},{metrics:{}},
    {poolVerified:false},{modelVersion:versions.v6.model_version},{eventName:'Variant'}])
    assert.throws(()=>previewPlan(now,'tla',{...evidence,...changes},now));
});
test('single-set Daily selector uses two distinct second picks when Avatar lacks first picks',async()=>{
  const picks=[];
  const groups=bands=>Array.from({length:7},(_,i)=>bands.map(band=>({
    set_id:'tla',pick_number:i+2,band,n:20,sources:20}))).flat();
  async function query(sql,params) {
    if(sql.startsWith('SELECT p.set_id,p.release_date'))return {rows:[{set_id:'tla',status:'Live',regular_run:true,release_date:'2025-11-18'}]};
    if(sql.includes('::int sources'))return {rows:groups(['medium','hard'])};
    if(sql.includes('::int n '))return {rows:groups(DIFFICULTY_SLOTS)};
    if(sql.includes('::int scored'))return {rows:[]};
    assert.match(sql,/WITH chosen AS/);
    assert.equal(params.at(-2),'tla');
    picks.push(params[1]);
    const id=String(picks.length);
    return {rows:[{set_id:'tla',pack_number:1,pick_number:params[1],source_draft_hash:id,
      puzzle_id:id,selected_id:id,corpus_version:params[0]}]};
  }
  const preview=await previewFlashback(query,now,'tla',evidence,now);
  assert.equal(preview.key,'flashback:tla:2027-01-05');
  assert.deepEqual(picks,[2,2,3,4,5,6,7,8]);
  assert.equal(preview.puzzleIds.length,8);
});
