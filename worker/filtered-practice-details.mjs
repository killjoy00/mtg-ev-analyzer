// Filter-only facts. Neither grades nor existing selection features are changed.
import {cardDisplayName,matchesStardatesPrinting} from '../card-metadata.mjs';
// Bump on ANY change to derived output (see tests/filtered-practice-derivation.test.mjs).
// Readiness and stored rows are keyed by this version, so an unbumped change
// would leave stale facts looking current.
export const DETAILS_VERSION="filtered-practice-facts-v3";
export const COLOR_BITS=Object.freeze({W:1,U:2,B:4,R:8,G:16});
export const FILTER_THRESHOLDS=Object.freeze({
  // Calibrated on six complete representative sets. Facts store counts, so
  // thresholds are applied when the match matrix is built, not when cards are read.
  concentratedNumerator:1,concentratedDenominator:2,cheapMax:2,expensiveMin:5,manySpells:3,cheapShareDenominator:2,expensiveShareDenominator:3,deepStrong:3
});
const MAIN_TYPES=new Set(['Artifact','Battle','Creature','Enchantment','Instant','Kindred','Land','Planeswalker','Sorcery','Tribal','Dungeon','Conspiracy','Phenomenon','Plane','Scheme','Vanguard']);
const RARITIES=new Set(['common','uncommon','rare','mythic','special','bonus']);
const FRONT_LAYOUTS=new Set(['transform','modal_dfc','adventure','flip','meld','battle','reversible_card','double_faced_token','prepare']);
const popcount=n=>Object.values(COLOR_BITS).filter(bit=>(n&bit)!==0).length;
const all=(xs,fn)=>Array.isArray(xs)&&xs.every(x=>fn(x)!=null);
const sortedUnique=xs=>[...new Set(xs)].sort();
export function colorMask(colors){
  return Array.isArray(colors)&&colors.every(c=>Object.hasOwn(COLOR_BITS,c))&&new Set(colors).size===colors.length?colors.reduce((n,c)=>n|COLOR_BITS[c],0):null;
}
export function printingId(card){
  return typeof card?.image_url==="string"?card.image_url.match(/^https:\/\/cards\.scryfall\.io\/(?:normal|large|png|small|border_crop|art_crop)\/(?:front|back)\/[a-f0-9]\/[a-f0-9]\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(?:jpg|png|webp)(?:\?[^#\s]*)?$/i)?.[1].toLowerCase()??null:null;
}
function lineFacts(line){
  if(typeof line!=="string"||!line.trim())return null;
  const parts=line.split(" — "),words=parts[0].split(/\s+/);
  const types=words.filter(w=>MAIN_TYPES.has(w));
  if(!types.length)return null;
  const creature=types.includes("Creature"),land=types.includes("Land");
  // Time Lord is one printed two-word creature subtype, not two separate
  // types. Match printed subtypes only; do not expand Changeling.
  const creatureTypes=creature&&parts[1]?parts[1].replace(/\bTime Lord\b/g,"Time_Lord").split(/\s+/).filter(Boolean).map(s=>s.replaceAll("_"," ")):[];
  return {types:sortedUnique(types),creature,land,basic:land&&words.includes("Basic"),creatureTypes:sortedUnique(creatureTypes)};
}
// The exact printing ID identifies the card; the name only corroborates it.
// Some corpus names differ from Scryfall in letter case ("Sol'kanar") or lost
// a non-ASCII letter to "?" ("Bespoke B?" for "Bespoke Bō"). Accept exactly
// those two differences, never a different card name. This needed no version
// bump: a failed name check always leaves required facts null, so no ready set
// ever held facts it changes, and maintenance rescores sets whose stored facts
// fail readiness.
export function corpusNameMatches(corpusName,name){
  if(typeof corpusName!=="string"||typeof name!=="string")return false;
  if(corpusName===name)return true;
  const a=[...corpusName.toLowerCase()],b=[...name.toLowerCase()];
  return a.length===b.length&&a.every((c,i)=>c===b[i]||(c==="?"&&b[i].codePointAt(0)>127));
}
export function exactCardFacts(card,byPrinting,setId=null){
  const id=printingId(card),record=id&&byPrinting.get(id);
  if(!record||record.id!==id||!matchesStardatesPrinting(card,setId))return null;
  const faces=Array.isArray(record.card_faces)?record.card_faces:[];
  const aliases=[record,...faces].flatMap(x=>[x.name,x.printed_name,x.flavor_name]).filter(x=>typeof x==="string");
  // 17Lands uses spaced periods for TRK #226. Corroborate that alias
  // only for the reviewed printing; the pin still supplies every card fact.
  const trkEllipsisAlias=setId==='trk'&&id==='fe5dda31-159c-49c7-962e-a04b771256ea'
    &&card.name==='All Good Things . . .'&&record.name==='All Good Things...';
  if(!trkEllipsisAlias&&!aliases.some(name=>corpusNameMatches(card.name,name)||cardDisplayName(name,setId)===card.name))return null;
  const split=record.layout==="split",front=faces[0]??record;
  const represented=split?faces:[front];
  const types=represented.map(f=>lineFacts(f.type_line?.split(" // ")[0]));
  const typed=types.length>0&&types.every(Boolean);
  // Split cards have the combined characteristics outside the stack. For
  // front/back, adventure and other supported faces use front types only.
  let colors=null;
  if(split){
    const masks=faces.map(f=>colorMask(f.colors));
    if(faces.length>=2&&masks.every(m=>m!==null))colors=masks.reduce((n,m)=>n|m,0);
    else colors=colorMask(record.colors);
  }else if(faces.length){
    if(FRONT_LAYOUTS.has(record.layout))colors=colorMask(front.colors)??colorMask(record.colors);
  }else colors=colorMask(record.colors);
  const mv=typeof record.cmc==="number"&&Number.isFinite(record.cmc)&&record.cmc>=0?record.cmc:null;
  const costs=split?faces.map(f=>f.mana_cost):[front.mana_cost??record.mana_cost];
  const variable=costs.length&&costs.every(c=>typeof c==="string")?costs.some(c=>/\{[XYZ]\}/.test(c)):null;
  return {
    colors,manaValue:mv,variable,
    rarity:RARITIES.has(record.rarity)?record.rarity:null,
    types:typed?sortedUnique(types.flatMap(f=>f.types)):null,
    creature:typed?types.some(f=>f.creature):null,
    land:typed?types.some(f=>f.land):null,
    basic:typed?types.every(f=>f.basic):null,
    creatureTypes:typed?sortedUnique(types.flatMap(f=>f.creatureTypes)):null
  };
}
export function strengthContext(table){
  if(!table||table.version!=="gih-shrunk-400-v1"||!/^[a-f0-9]{64}$/.test(table.sha256??"")||!(table.cards instanceof Map)||!table.cards.size)return null;
  // The input is a pinned set table. Compute its thresholds once per set
  // in the batch writer, never sort the entire strength table per puzzle.
  const values=[...table.cards.values()].sort((a,b)=>a-b);
  if(values.some(x=>!Number.isFinite(x)))return null;
  const percentile=p=>values[Math.max(0,Math.ceil(p*values.length)-1)];
  return {...table,strong:percentile(.8),exceptional:percentile(.95)};
}
function standalone(card,cardFacts,ctx){
  if(!ctx||!card||typeof card.name!=="string")return null;
  const type=cardFacts?.basic!=null?cardFacts:lineFacts(String(card.type_line??"").split(" // ")[0]);
  if(!type||type.basic)return null;
  const value=ctx.cards.get(card.name);
  return Number.isFinite(value)?value:null;
}
function cardGroup(cards,facts,setId){
  if(!cards)return null;
  const names=cards.map(c=>typeof c?.name==="string"&&c.name.trim()?cardDisplayName(c.name,setId):null);
  const rarityKnown=all(facts,f=>f?.rarity),typeKnown=all(facts,f=>f?.types);
  const count=pred=>facts.filter(pred).length;
  return {
    size:cards.length,names:names.every(Boolean)?sortedUnique(names):null,
    commons:rarityKnown?count(f=>f.rarity==="common"):null,
    uncommons:rarityKnown?count(f=>f.rarity==="uncommon"):null,
    rares:rarityKnown?count(f=>f.rarity==="rare"):null,
    mythics:rarityKnown?count(f=>f.rarity==="mythic"):null,
    special:rarityKnown?count(f=>["special","bonus"].includes(f.rarity)):null,
    creatures:typeKnown?count(f=>f.creature):null,
    planeswalkers:typeKnown?count(f=>f.types.includes("Planeswalker")):null,
    nonbasicLands:typeKnown?count(f=>f.land&&!f.basic):null
  };
}
const countMana=(group,predicate)=>all(group,f=>f?.land)&&group.every(f=>f.land||(f.manaValue!=null&&f.variable!=null&&f.creature!=null))?group.filter(f=>!f.land&&!f.variable&&predicate(f)).length:null;
export function deriveFilteredPracticeDetails(puzzle,{byPrinting=new Map(),strength=null,strengthFacts=null}={}){
  const setId=puzzle.set_id??null;
  const pack=Array.isArray(puzzle.candidates)&&puzzle.candidates.length===Number(puzzle.candidate_count)&&puzzle.candidates.length>0?puzzle.candidates:null;
  const prior=Array.isArray(puzzle.prior_picks)&&puzzle.prior_picks.length===Number(puzzle.pick_number)-1?puzzle.prior_picks:null;
  const targets=pack?.filter(c=>c.id===puzzle.historical_pick_id)??[];
  const trophy=targets.length===1?targets[0]:null;
  const P=pack?.map(c=>exactCardFacts(c,byPrinting,setId))??null,E=prior?.map(c=>exactCardFacts(c,byPrinting,setId))??null,T=trophy?P[pack.indexOf(trophy)]:null;
  const A=cardGroup(pack,P,setId),B=cardGroup(prior,E,setId);
  const packTypesKnown=all(P,c=>c?.land),priorTypesKnown=all(E,c=>c?.land);
  const nonland=packTypesKnown?P.filter(c=>!c.land):null,earlierNonland=priorTypesKnown?E.filter(c=>!c.land):null;
  const colorsKnown=all(P,c=>c?.colors),spellColorsKnown=all(nonland,c=>c?.colors),priorKnown=all(earlierNonland,c=>c?.colors);
  const earlierMask=priorKnown?earlierNonland.reduce((n,c)=>n|c.colors,0):null;
  const colorSpells=spellColorsKnown?Object.values(COLOR_BITS).map(bit=>nonland.filter(c=>c.colors&bit).length):null;
  const inexpensive=countMana(P,c=>c.manaValue<=FILTER_THRESHOLDS.cheapMax),expensive=countMana(P,c=>c.manaValue>=FILTER_THRESHOLDS.expensiveMin);
  const priorCheap=countMana(E,c=>c.creature&&c.manaValue<=FILTER_THRESHOLDS.cheapMax),priorExpensive=countMana(E,c=>c.manaValue>=FILTER_THRESHOLDS.expensiveMin);
  const ctx=strengthFacts??strengthContext(strength);
  // Basic lands are intentionally absent from the existing strength tables.
  // The strength table matches the original card name, not a display alias.
  // An unknown nonbasic strength invalidates the entire offer; never treat
  // a missing score as a weak card. Strength is independent of trophy choice.
  const classifications=pack?.map((c,i)=>P[i]?.basic!=null?P[i]:lineFacts(String(c.type_line??"").split(" // ")[0]))??null;
  const rated=ctx&&pack&&classifications.every(Boolean)?pack.flatMap((c,i)=>classifications[i].basic?[]:[{rarity:P[i]?.rarity??null,points:standalone(c,P[i],ctx)}]):null;
  const strengths=rated&&rated.length>0&&rated.every(x=>x.points!==null)?rated.sort((a,b)=>b.points-a.points):null;
  const targetPoints=trophy?standalone(trophy,T,ctx):null,firstPoints=prior?.length?standalone(prior[0],E[0],ctx):null;
  const rareRows=strengths?.filter(x=>x.rarity==="rare"),rarityKnown=all(strengths,x=>x.rarity);
  const strongCommons=rarityKnown?strengths.some(x=>x.rarity==="common"&&x.points>=ctx.strong):null;
  const eventType=['PremierDraft','TradDraft'].includes(puzzle.source_event_type)?puzzle.source_event_type:null;
  const wins=puzzle.source_wins==null?null:Number(puzzle.source_wins),losses=puzzle.source_losses==null?null:Number(puzzle.source_losses);
  return {
    pack_size:A?.size??null,pack_common:A?.commons??null,pack_uncommon:A?.uncommons??null,pack_rare:A?.rares??null,pack_mythic:A?.mythics??null,pack_special:A?.special??null,pack_names:A?.names??null,
    pack_creatures:A?.creatures??null,pack_planeswalkers:A?.planeswalkers??null,pack_nonbasic_lands:A?.nonbasicLands??null,
    trophy_name:typeof trophy?.name==="string"&&trophy.name.trim()?cardDisplayName(trophy.name,setId):null,trophy_rarity:T?.rarity??null,trophy_types:T?.types??null,
    prior_size:B?.size??null,prior_rare:B?.rares??null,prior_mythic:B?.mythics??null,prior_names:B?.names??null,prior_creatures:B?.creatures??null,first_rarity:E?.[0]?.rarity??null,
    source_event_type:eventType,premier_record:eventType==='PremierDraft'&&wins===7&&Number.isInteger(losses)&&losses>=0&&losses<=2?'7-'+losses:null,
    pack_multicolor:colorsKnown?P.filter(c=>popcount(c.colors)>=2).length:null,
    pack_colorless:spellColorsKnown?nonland.filter(c=>c.colors===0).length:null,
    pack_color_spells:colorSpells,pack_nonland_spells:nonland?.length??null,
    pack_cheap_spells:inexpensive,pack_expensive_spells:expensive,
    pack_creature_types:all(P,c=>c?.creatureTypes)?sortedUnique(P.flatMap(c=>c.creatureTypes)):null,
    trophy_colors:T?.colors??null,trophy_mana_value:T?.manaValue??null,
    prior_colors:earlierMask,prior_multicolor:priorKnown?earlierNonland.some(c=>popcount(c.colors)>=2):null,
    prior_cheap_creature:priorCheap===null?null:priorCheap>0,prior_expensive_spell:priorExpensive===null?null:priorExpensive>0,
    pack_best_strength:strengths?strengths[0].points:null,
    pack_top3_strength:strengths?.length>=3?Math.round(strengths.slice(0,3).reduce((n,x)=>n+x.points,0)/3*1000000)/1000000:null,
    pack_strength_gap:strengths?.length>=2?strengths[0].points-strengths[1].points:null,
    pack_strong_count:strengths?strengths.filter(x=>x.points>=ctx.strong).length:null,
    pack_exceptional_count:strengths?strengths.filter(x=>x.points>=ctx.exceptional).length:null,
    pack_strong_common:strongCommons,
    pack_weak_rare_strong_common:rarityKnown?Boolean(rareRows.length&&rareRows.every(x=>x.points<0)&&strongCommons):null,
    trophy_strongest:strengths&&targetPoints!==null?targetPoints===strengths[0].points:null,
    trophy_passed_stronger:strengths&&targetPoints!==null?targetPoints<strengths[0].points:null,
    first_exceptional:prior?.length===0?false:firstPoints!==null?firstPoints>=ctx.exceptional:null
  };
}
export function trophyDeckFilterFacts(catalog,source,eventType,setId=catalog?.set_id??null){
  if(!catalog||!Object.hasOwn(catalog.sources??{},source))return null;
  const d=catalog.decks?.[catalog.sources[source]];
  if(!d||d.event_type!==eventType||!Array.isArray(d.deck)||!d.deck.length)return null;
  const names=[],size=d.deck.reduce((n,[id,count])=>n+(Number.isInteger(count)&&count>0?count:NaN),0);
  if(!Number.isInteger(size)||size!==d.size)return null;
  for(const [id] of d.deck){const name=catalog.cards?.[id]?.name;if(typeof name!=="string"||!name)return null;names.push(cardDisplayName(name,setId));}
  const colorString=x=>typeof x==="string"&&/^[WUBRG]*$/.test(x)?colorMask([...x]):null;
  return {deck_names:sortedUnique(names),main_colors:colorString(d.colors),splash_colors:colorString(d.splash_colors)};
}
