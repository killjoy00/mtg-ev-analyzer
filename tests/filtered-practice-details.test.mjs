import test from 'node:test';
import assert from 'node:assert/strict';
import {printingId,corpusNameMatches,exactCardFacts,deriveFilteredPracticeDetails,strengthContext,trophyDeckFilterFacts} from '../worker/filtered-practice-details.mjs';
import stardates from '../corpus/stardates-printings.json' with {type:'json'};
const id=i=>('12345678-1234-1234-1234-'+String(i).padStart(12,'0'));
const card=(name,rarity,type_line,index=1)=>({id:String(index),name,rarity,type_line,image_url:'https://cards.scryfall.io/normal/front/1/2/'+id(index)+'.jpg'});
const record=(c,colors,cmc,extra={})=>({id:printingId(c),name:c.name,rarity:c.rarity,colors,cmc,mana_cost:'{2}',type_line:c.type_line,layout:'normal',...extra});
const lookup=records=>new Map(records.map(r=>[r.id,r]));
const table={version:'gih-shrunk-400-v1',sha256:'a'.repeat(64),cards:new Map([['A',9],['B',-1],['C',2]])};
test('exact printing, printing rarity overrides payload and printed type; no Changeling expansion',()=>{
 const c=card('A','bonus','Creature — Time Lord');
 const f=exactCardFacts(c,lookup([record(c,['W','U'],2,{rarity:'mythic',color_identity:['W','U','B']})]));
 assert.equal(printingId(c),id(1));assert.equal(f.rarity,'mythic');assert.equal(f.colors,3);assert.deepEqual(f.creatureTypes,['Time Lord']);
 assert.equal(exactCardFacts({...c,name:'Wrong'},lookup([record(c,['W'],2)])),null);
 assert.equal(exactCardFacts({...c,image_url:c.image_url.replace('cards.scryfall.io','example.com')},lookup([record(c,['W'],2)])),null);
 const changeling=card('C','common','Creature — Shapeshifter',3);
 assert.deepEqual(exactCardFacts(changeling,lookup([record(changeling,['G'],2,{oracle_text:'Changeling'})])).creatureTypes,['Shapeshifter']);
});
test('corpus names that differ only in letter case or a lost non-ASCII letter still match their exact printing',()=>{
 assert.equal(corpusNameMatches("Sol'kanar the Tainted","Sol'Kanar the Tainted"),true);
 assert.equal(corpusNameMatches('Bespoke B?','Bespoke Bō'),true);
 for(const [corpus,name] of [['Bespoke B?','Bespoke Bo'],['Bespoke Bo','Bespoke Bō'],['Shock','Shocks'],['Shock','Shack'],['?','A'],[null,'A']])
  assert.equal(corpusNameMatches(corpus,name),false,corpus+' / '+name);
 const c=card('Bespoke B?','uncommon','Artifact — Equipment',4);
 const printed=record(c,['U'],3,{name:'Bespoke Bō'});
 assert.equal(exactCardFacts(c,lookup([printed])).rarity,'uncommon');
 assert.equal(exactCardFacts({...c,name:'Bespoke Bo'},lookup([printed])),null,'a plain ASCII substitute is a different name');
});
test('front characteristics, split combined, canonical mana value and X',()=>{
 const c=card('Front','rare','Creature');
 const face=(name,colors,type_line,mana_cost)=>({name,colors,type_line,mana_cost});
 const check=(layout,cmc,faces)=>exactCardFacts(c,lookup([{id:id(1),name:'Front // Back',layout,cmc,rarity:'rare',card_faces:faces}]));
 const mdfc=check('modal_dfc',2,[face('Front',['G'],'Creature — Elf','{1}{G}'),face('Back',[],'Land','')]);
 assert.equal(mdfc.colors,16);assert.equal(mdfc.land,false);assert.deepEqual(mdfc.types,['Creature']);
 const split=check('split',5,[face('Front',['R'],'Instant','{2}{R}'),face('Back',['U'],'Sorcery','{1}{U}')]);
 assert.equal(split.colors,10);assert.equal(split.manaValue,5);assert.deepEqual(split.types,['Instant','Sorcery']);
 const transform=check('transform',1,[face('Front',[],'Artifact','{1}'),face('Back',['B'],'Creature — Demon','')]);
 assert.deepEqual(transform.creatureTypes,[]);
 assert.equal(exactCardFacts(c,lookup([record(c,['W','U'],3,{mana_cost:'{X}{2/W}{U/P}'})])).variable,true);
});
test('display aliases match exact Star Trek printing and mismatched printing stays unknown',()=>{
 const row=stardates[0],c={id:'1',name:row.name,image_url:row.image_url,rarity:'bonus'};
 const r={id:printingId(c),name:row.name,flavor_name:row.printed_name,layout:'normal',rarity:'rare',colors:['U'],cmc:2,type_line:'Sorcery',mana_cost:'{1}{U}'};
 const d=deriveFilteredPracticeDetails({set_id:'trk',candidates:[c],candidate_count:1,pick_number:1,prior_picks:[],historical_pick_id:'1'},{byPrinting:lookup([r])});
 assert.deepEqual(d.pack_names,[row.printed_name]);assert.equal(d.trophy_name,row.printed_name);assert.equal(d.pack_rare,1);
 assert.equal(exactCardFacts({...c,image_url:card('Other','common','Land',4).image_url},lookup([r]),'trk'),null);
});
test('TRK spaced ellipsis resolves pack, trophy and prior facts from the exact printing',()=>{
 const id='fe5dda31-159c-49c7-962e-a04b771256ea';
 const c={id:'1',name:'All Good Things . . .',image_url:`https://cards.scryfall.io/normal/front/f/e/${id}.jpg?1794221889`};
 const printing={id,name:'All Good Things...',layout:'saga',rarity:'rare',colors:['G','U'],cmc:5,type_line:'Enchantment — Saga',mana_cost:'{3}{G}{U}'};
 const metadata=lookup([printing]);
 const d=deriveFilteredPracticeDetails({set_id:'trk',candidates:[c],candidate_count:1,pick_number:2,prior_picks:[c],historical_pick_id:'1'},{byPrinting:metadata});
 assert.equal(d.pack_rare,1);
 assert.equal(d.pack_multicolor,1);
 assert.equal(d.pack_creatures,0);
 assert.equal(d.trophy_rarity,'rare');
 assert.deepEqual(d.trophy_types,['Enchantment']);
 assert.equal(d.trophy_colors,18);
 assert.equal(d.trophy_mana_value,5);
 assert.equal(d.prior_rare,1);
 assert.equal(d.prior_colors,18);
 assert.equal(exactCardFacts(c,new Map(),'trk'),null);
 assert.equal(exactCardFacts(c,metadata,'sds'),null);
 assert.equal(exactCardFacts(c,lookup([{...printing,name:'Another Card'}]),'trk'),null);
 const other=card(c.name,'rare','Enchantment',2);
 assert.equal(exactCardFacts(other,lookup([{...printing,id:printingId(other)}]),'trk'),null);
});
test('verified rarity, nonland colorless, earlier colors, variable mana and complete offer strength',()=>{
 const pack=[card('A','common','Creature — Elf',1),card('B','rare','Sorcery',2),card('C','common','Instant',3),card('Island','common','Basic Land — Island',4)];
 const rows=lookup([record(pack[0],['G'],2),record(pack[1],['U'],5),record(pack[2],[],1,{mana_cost:'{X}{1}'}),record(pack[3],[],0,{mana_cost:''})]);
 const puzzle={candidates:pack,candidate_count:4,pick_number:1,prior_picks:[],historical_pick_id:'2',source_event_type:'PremierDraft',source_wins:7,source_losses:0};
 const d=deriveFilteredPracticeDetails(puzzle,{byPrinting:rows,strength:table}),alt=deriveFilteredPracticeDetails({...puzzle,historical_pick_id:'1'},{byPrinting:rows,strength:table});
 assert.equal(d.pack_top3_strength,3.333333);assert.equal(alt.pack_top3_strength,d.pack_top3_strength);
 assert.equal(d.pack_best_strength,9);assert.equal(d.pack_strength_gap,7);assert.equal(d.pack_weak_rare_strong_common,true);assert.equal(d.trophy_passed_stronger,true);assert.equal(alt.trophy_strongest,true);
 assert.equal(d.pack_colorless,1);assert.equal(d.pack_cheap_spells,1);assert.equal(d.pack_expensive_spells,1);assert.equal(d.pack_nonland_spells,3);assert.equal(d.prior_colors,0);assert.equal(d.premier_record,'7-0');
 const late=deriveFilteredPracticeDetails({...puzzle,pick_number:3,prior_picks:[pack[0],pack[3]]},{byPrinting:rows,strength:table});assert.equal(late.prior_colors,16);assert.equal(late.prior_cheap_creature,true);
 const missing=deriveFilteredPracticeDetails(puzzle,{byPrinting:lookup([...rows.values()].slice(0,3)),strength:table});
 assert.equal(missing.pack_rare,null);assert.equal(missing.pack_colorless,null);assert.equal(missing.pack_top3_strength,3.333333);
 const unrated=card('Unknown','rare','Creature',5);
 assert.equal(deriveFilteredPracticeDetails({...puzzle,candidates:[...pack,unrated],candidate_count:5},{byPrinting:rows,strength:table}).pack_top3_strength,null);
 assert.equal(strengthContext(table).strong,9);
});
test('catalog uses last main-deck names and separates recorded main/splash colors',()=>{
 const catalog={sources:{s:0},cards:[{name:'A'},{name:'B'}],decks:[{event_type:'PremierDraft',deck:[[0,39],[1,1]],sideboard:[],size:40,colors:'WU',splash_colors:'R'}]};
 assert.deepEqual(trophyDeckFilterFacts(catalog,'s','PremierDraft'),{deck_names:['A','B'],main_colors:3,splash_colors:8});
 assert.equal(trophyDeckFilterFacts(catalog,'s','TradDraft'),null);
 assert.equal(trophyDeckFilterFacts(catalog,'absent','PremierDraft'),null);
});

test('prepare cards use authoritative front colors rather than the prepared spell colors',()=>{
 const c=card('Front','common','Creature — Bird Wizard',7);
 const f=exactCardFacts(c,lookup([{id:printingId(c),name:'Front // Prepared',layout:'prepare',rarity:'common',cmc:2,colors:['U','W'],card_faces:[{name:'Front',type_line:'Creature — Bird Wizard',mana_cost:'{1}{W/U}'},{name:'Prepared',type_line:'Sorcery',mana_cost:'{2}{R/G}'}]}]));
 assert.equal(f.colors,3);assert.equal(f.manaValue,2);assert.deepEqual(f.types,['Creature']);
});
