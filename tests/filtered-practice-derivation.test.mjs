// Derivation guard (#1992). Readiness and stored facts are keyed by
// DETAILS_VERSION, so derived output must never change under the same version.
// This runs the derivation over a fixed, varied corpus of synthetic puzzles and
// compares a digest of the output with the digest recorded for that version.
// If this fails after an intended change: bump DETAILS_VERSION (and the
// version literal in migrations), then record the new digest below. Never
// replace a recorded digest for an existing version.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DETAILS_VERSION,FILTER_THRESHOLDS,printingId,deriveFilteredPracticeDetails,trophyDeckFilterFacts} from '../worker/filtered-practice-details.mjs';
const RECORDED={
  'filtered-practice-facts-v3':'e433efb1ca710613584d213935456e31fe873e107dd6d81390ec8408b9e158e7'
};
let state=1992;
const rnd=()=>{state=(state*1103515245+12345)%2147483648;return state/2147483648;};
const int=(a,b)=>a+Math.floor(rnd()*(b-a+1)),pick=xs=>xs[Math.floor(rnd()*xs.length)],chance=p=>rnd()<p;
const id=i=>'12345678-1234-1234-1234-'+String(i).padStart(12,'0');
const COLORS=['W','U','B','R','G'],SUBTYPES=['Elf','Human','Wizard','Time Lord','Goblin'];
function corpus(){
  const cards=[],records=[];
  for(let i=1;i<=240;i++){
    const land=chance(.12),basic=land&&chance(.5),creature=!land&&chance(.5);
    const type_line=basic?'Basic Land — Island':land?'Land':creature?'Creature — '+pick(SUBTYPES):pick(['Instant','Sorcery','Artifact','Enchantment','Planeswalker — Jace','Artifact Creature — Golem']);
    const name=basic?'Island':'Card '+i,rarity=basic?'common':pick(['common','common','uncommon','rare','mythic','special','bonus']);
    const card={id:String(i),name,rarity,type_line,image_url:'https://cards.scryfall.io/normal/front/1/2/'+id(i)+'.jpg'};
    cards.push(card);
    if(chance(.04))continue; // genuinely missing printing metadata
    const colors=land?[]:COLORS.filter(()=>chance(.3));
    const layout=chance(.1)?pick(['modal_dfc','split','transform','adventure']):'normal';
    const base={id:printingId(card),name,rarity:pick([rarity,rarity,'rare']),colors,cmc:land?0:int(0,8),mana_cost:land?'':pick(['{1}','{2}{G}','{X}{R}','{3}{W/U}','{U/P}']),type_line,layout};
    records.push(layout==='normal'?base:{...base,name:name+' // Back '+i,card_faces:[{name,colors,type_line,mana_cost:base.mana_cost},{name:'Back '+i,colors:COLORS.filter(()=>chance(.3)),type_line:pick(['Land','Sorcery','Creature — Demon']),mana_cost:'{1}'}]});
  }
  const strength={version:'gih-shrunk-400-v1',sha256:'b'.repeat(64),cards:new Map(cards.filter(c=>c.name!=='Island'&&chance(.95)).map(c=>[c.name,int(-30,30)/3]))};
  const puzzles=[];
  for(let p=0;p<160;p++){
    const pickNumber=int(1,11),size=Math.max(2,15-pickNumber),pack=Array.from({length:size},()=>pick(cards));
    const prior=Array.from({length:pickNumber-1},()=>pick(cards));
    puzzles.push({set_id:pick(['dsk','mom','powered-cube','trk']),candidates:pack,candidate_count:chance(.03)?size+1:size,pick_number:pickNumber,prior_picks:chance(.03)?prior.slice(1):prior,
      historical_pick_id:chance(.04)?'missing':pick(pack).id,source_event_type:pick(['PremierDraft','TradDraft','Sealed',null]),source_wins:pick([7,7,6,null]),source_losses:pick([0,1,2,3,null])});
  }
  const catalog={sources:{a:0,b:1,c:2},cards:cards.slice(0,30).map(c=>({name:c.name})),decks:[
    {event_type:'PremierDraft',deck:[[0,17],[1,23]],sideboard:[],size:40,colors:'WU',splash_colors:'R'},
    {event_type:'TradDraft',deck:[[2,40]],sideboard:[],size:40,colors:'B',splash_colors:''},
    {event_type:'PremierDraft',deck:[[3,20]],sideboard:[],size:40,colors:'G',splash_colors:null}]};
  return {byPrinting:new Map(records.map(r=>[r.id,r])),strength,puzzles,catalog};
}
test('derived facts are unchanged for the current DETAILS_VERSION',()=>{
  const {byPrinting,strength,puzzles,catalog}=corpus();
  const output=puzzles.map(p=>deriveFilteredPracticeDetails(p,{byPrinting,strength}));
  const decks=['a','b','c','absent'].flatMap(s=>['PremierDraft','TradDraft'].map(e=>trophyDeckFilterFacts(catalog,s,e,'dsk')));
  // The corpus must exercise the facts it guards: known and missing values.
  for(const key of Object.keys(output[0]))assert.ok(output.some(o=>o[key]!=null),key+' is never known in the guard corpus');
  for(const key of ['pack_rare','pack_top3_strength','trophy_name','prior_colors','premier_record','pack_color_spells'])assert.ok(output.some(o=>o[key]==null),key+' is never missing in the guard corpus');
  const digest=createHash('sha256').update(JSON.stringify({thresholds:FILTER_THRESHOLDS,output,decks})).digest('hex');
  assert.ok(Object.hasOwn(RECORDED,DETAILS_VERSION),'Record a digest for '+DETAILS_VERSION+': '+digest);
  assert.equal(digest,RECORDED[DETAILS_VERSION],'Derived facts changed. Bump DETAILS_VERSION and record the new digest; never reuse a version.');
});
