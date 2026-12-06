import test from 'node:test';
import assert from 'node:assert/strict';
import {printingId,exactCardFacts,deriveFilteredPracticeDetails,strengthContext,trophyDeckFilterFacts} from '../worker/filtered-practice-details.mjs';
const id='12345678-1234-1234-1234-123456789abc';
const card=(name,rarity,type_line,index=1)=>({id:String(index),name,rarity,type_line,image_url:'https://cards.scryfall.io/normal/front/1/2/'+id+'.jpg'});
const table={version:'gih-shrunk-400-v1',sha256:'a'.repeat(64),cards:new Map([['A',9],['B',-1],['C',2]])};
const record=(name,colors,cmc,type_line)=>({id,name,colors,cmc,type_line,layout:'normal'});
test('exact printing and name; card colors rather than color identity or pips',()=>{
 const c=card('A','common','Creature — Time Lord'),lookup=new Map([[id,{...record('A',['W','U'],2,'Creature — Time Lord'),color_identity:['W','U','B']}]]);
 assert.equal(printingId(c),id);assert.equal(printingId({...c,image_url:c.image_url.replace('cards.scryfall.io','example.com')}),null);
 assert.deepEqual(exactCardFacts(c,lookup),{colors:3,manaValue:2,creature:true,land:false,creatureTypes:['Time Lord']});
 assert.equal(exactCardFacts({...c,name:'Wrong'},lookup),null);
 assert.equal(exactCardFacts(c,new Map([[id,record('A',undefined,2,'Creature')]])).colors,null);
});
test('split, MDFC, adventure, lands and variable/hybrid/phyrexian mana use canonical data',()=>{
 const c=card('Front','rare','Creature'),face=(name,colors,type_line)=>({name,colors,type_line});
 const check=(layout,cmc,faces)=>exactCardFacts(c,new Map([[id,{id,name:'Front // Back',layout,cmc,card_faces:faces}]]));
 assert.equal(check('modal_dfc',2,[face('Front',['G'],'Creature — Elf'),face('Back',[],'Land')]).colors,16);
 assert.equal(check('split',5,[face('Front',['R'],'Instant'),face('Back',['U'],'Instant')]).colors,10);
 assert.equal(check('adventure',4,[face('Front',['G'],'Creature'),face('Back',['U'],'Instant')]).manaValue,4);
 assert.equal(exactCardFacts(c,new Map([[id,record('Front',[],0,'Land')]])).colors,0);
 assert.equal(exactCardFacts({...c,mana_cost:'{X}{2/W}{U/P}'},new Map([[id,record('Front',['W','U'],3,'Creature')]])).manaValue,3);
});
test('strength is offer-only; unknown nonbasic scores do not become weak; basics omitted',()=>{
 const pack=[card('A','common','Creature — Elf',1),card('B','rare','Sorcery',2),card('C','common','Instant',3),card('Island','common','Basic Land — Island',4)];
 const puzzle={candidates:pack,candidate_count:4,pick_number:1,prior_picks:[],historical_pick_id:'2'};
 const d=deriveFilteredPracticeDetails(puzzle,{strength:table}),alt=deriveFilteredPracticeDetails({...puzzle,historical_pick_id:'1'},{strength:table});
 assert.equal(d.pack_top3_strength,3.333333);assert.equal(alt.pack_top3_strength,d.pack_top3_strength);
 assert.equal(d.pack_best_strength,9);assert.equal(d.pack_strength_gap,7);
 assert.equal(d.pack_weak_rare_strong_common,true);assert.equal(d.trophy_passed_stronger,true);assert.equal(alt.trophy_strongest,true);
 assert.equal(d.pack_multicolor,null);assert.equal(d.prior_colors,0);
 assert.equal(deriveFilteredPracticeDetails({...puzzle,candidates:[...pack,card('Unknown','rare','Creature',5)],candidate_count:5},{strength:table}).pack_top3_strength,null);
 assert.equal(strengthContext(table).strong,9);
});
test('catalog uses last main-deck names and union of recorded main/splash colors',()=>{
 const catalog={sources:{s:0},cards:[{name:'A'},{name:'B'}],decks:[{event_type:'PremierDraft',deck:[[0,39],[1,1]],sideboard:[],size:40,colors:'WU',splash_colors:'R'}]};
 assert.deepEqual(trophyDeckFilterFacts(catalog,'s','PremierDraft'),{deck_names:['A','B'],deck_colors:11});
 assert.equal(trophyDeckFilterFacts(catalog,'s','TradDraft'),null);assert.equal(trophyDeckFilterFacts(catalog,'absent','PremierDraft'),null);
});
