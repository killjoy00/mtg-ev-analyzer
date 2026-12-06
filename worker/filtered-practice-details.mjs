// Filter-only, private derived facts. No score/grade/model changes.
export const DETAILS_VERSION="filtered-practice-details-v1";
export const COLOR_BITS=Object.freeze({"W":1,"U":2,"B":4,"R":8,"G":16});
const popcount=n=>Object.values(COLOR_BITS).filter(bit=>(n&bit)!==0).length;
const complete=(xs,fn)=>xs.every(x=>fn(x)!=null);
export function colorMask(colors){
  return Array.isArray(colors)&&colors.every(c=>Object.hasOwn(COLOR_BITS,c))&&new Set(colors).size===colors.length?colors.reduce((n,c)=>n|COLOR_BITS[c],0):null;
}

export function printingId(card){
  return typeof card?.image_url==="string"?card.image_url.match(/^https:\/\/cards\.scryfall\.io\/(?:normal|large|png|small|border_crop|art_crop)\/(?:front|back)\/[a-f0-9]\/[a-f0-9]\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.(?:jpg|png|webp)(?:\?[^#\s]*)?$/i)?.[1].toLowerCase()??null:null;
}

function lineFacts(line){
  if(typeof line!=="string"||!line.trim())return null;
  const parts=line.split(" — "),words=parts[0].split(/\s+/);
  const types=["Artifact","Battle","Creature","Enchantment","Instant","Kindred","Land","Planeswalker","Sorcery","Tribal","Dungeon","Conspiracy","Phenomenon","Plane","Scheme","Vanguard"];
  if(!words.some(w=>types.includes(w)))return null;
  const creature=words.includes("Creature"),land=words.includes("Land");
  return {creature,land,basic:land&&words.includes("Basic"),creatureTypes:creature&&parts[1]?parts[1].replace(/\bTime Lord\b/g,"Time_Lord").split(/\s+/).filter(Boolean).map(s=>s.replaceAll("_"," ")):[]};
}

export function exactCardFacts(card,byPrinting){
  const id=printingId(card),record=id&&byPrinting.get(id);
  if(!record||record.id!==id)return null;
  const faces=Array.isArray(record.card_faces)?record.card_faces:[];
  const aliases=[record,...faces].flatMap(x=>[x.name,x.printed_name,x.flavor_name]).filter(x=>typeof x==="string");
  if(!aliases.includes(card.name))return null;
  // Outside the stack: split cards combine colors; MDFC, transform, adventure
  // and flip cards use their front characteristics, not color identity.
  let colors=colorMask(record.colors);
  if(colors===null&&faces.length){
    if(record.layout==="split"){
      const masks=faces.map(x=>colorMask(x.colors));
      if(masks.every(m=>m!==null))colors=masks.reduce((n,m)=>n|m,0);
    }else if(["transform","modal_dfc","adventure","flip","meld","battle","reversible_card"].includes(record.layout))colors=colorMask(faces[0].colors);
  }
  const manaValue=typeof record.cmc==="number"&&Number.isFinite(record.cmc)&&record.cmc>=0?record.cmc:null;
  const typ=lineFacts((faces[0]??record).type_line?.split(" // ")[0]);
  const represented=faces.length?faces.map(x=>lineFacts(x.type_line)):String(record.type_line??"").split(" // ").map(lineFacts);
  return {colors,manaValue,creature:typ?.creature??null,land:typ?.land??null,creatureTypes:represented.every(Boolean)?[...new Set(represented.flatMap(x=>x.creatureTypes))].sort():null};
}

export function strengthContext(table){
  if(!table||table.version!=="gih-shrunk-400-v1"||!/^[a-f0-9]{64}$/.test(table.sha256??"")||!(table.cards instanceof Map)||!table.cards.size)return null;
  const values=[...table.cards.values()].sort((a,b)=>a-b);
  if(values.some(x=>!Number.isFinite(x)))return null;
  const percentile=p=>values[Math.max(0,Math.ceil(p*values.length)-1)];
  return {...table,strong:percentile(.8),exceptional:percentile(.95)};
}

function standalone(card,ctx){
  if(!ctx||!card||typeof card.name!=="string")return null;
  const type=lineFacts(String(card.type_line??"").split(" // ")[0]);
  if(!type||type.basic)return null;
  const value=ctx.cards.get(card.name);
  return Number.isFinite(value)?value:null;
}

export function deriveFilteredPracticeDetails(puzzle,{byPrinting=new Map(),strength=null}={}){
  const pack=Array.isArray(puzzle.candidates)&&puzzle.candidates.length===Number(puzzle.candidate_count)&&puzzle.candidates.length>0?puzzle.candidates:null;
  const prior=Array.isArray(puzzle.prior_picks)&&puzzle.prior_picks.length===Number(puzzle.pick_number)-1?puzzle.prior_picks:null;
  const targets=pack?.filter(c=>c.id===puzzle.historical_pick_id)??[];
  const trophy=targets.length===1?targets[0]:null;
  const P=pack?.map(c=>exactCardFacts(c,byPrinting))??null,E=prior?.map(c=>exactCardFacts(c,byPrinting))??null,T=trophy?exactCardFacts(trophy,byPrinting):null;
  const colorsKnown=P!==null&&complete(P,c=>c?.colors),priorKnown=E!==null&&complete(E,c=>c?.colors);
  const earlierMask=priorKnown?E.reduce((n,c)=>n|c.colors,0):null;
  const nonland=colorsKnown&&complete(P,c=>c?.land)?P.filter(c=>!c.land):null;
  const concentration=nonland?.length?Object.values(COLOR_BITS).reduce((n,bit)=>n|(3*nonland.filter(c=>c.colors&bit).length>=2*nonland.length?bit:0),0):nonland?0:null;
  const manaGroup=(group,predicate)=>group!==null&&group.every(c=>c?.manaValue!=null&&c.land!=null&&c.creature!=null)?group.filter(predicate).length:null;
  const inexpensive=manaGroup(P,c=>!c.land&&c.manaValue<=2),expensive=manaGroup(P,c=>!c.land&&c.manaValue>=5);
  const priorCheap=manaGroup(E,c=>c.creature&&!c.land&&c.manaValue<=2),priorExpensive=manaGroup(E,c=>!c.land&&c.manaValue>=5);
  const ctx=strengthContext(strength);
  // Basic lands are intentionally omitted from the existing strength tables.
  // Unknown nonbasic scores invalidate the measurement, not count as weak.
  const classifications=pack?.map(c=>lineFacts(String(c.type_line??"").split(" // ")[0]))??null;
  const rated=ctx&&pack&&classifications.every(Boolean)?pack.filter((c,i)=>!classifications[i].basic).map(card=>({card,points:standalone(card,ctx)})):null;
  const strengths=rated&&rated.length>=3&&rated.every(x=>x.points!==null)?rated.sort((a,b)=>b.points-a.points):null;
  const targetPoints=trophy?standalone(trophy,ctx):null,firstPoints=prior?.length?standalone(prior[0],ctx):null;
  const rareRows=strengths?.filter(x=>x.card.rarity==="rare"),rarityKnown=strengths?.every(x=>["common","uncommon","rare","mythic","special","bonus"].includes(x.card.rarity));
  const strongCommons=rarityKnown?strengths.some(x=>x.card.rarity==="common"&&x.points>=ctx.strong):null;
  return {
    details_version:DETAILS_VERSION,
    pack_multicolor:colorsKnown?P.filter(c=>popcount(c.colors)>=2).length:null,
    pack_colorless:colorsKnown?P.filter(c=>c.colors===0).length:null,
    pack_concentrated_colors:concentration,
    pack_cheap_spells:inexpensive,pack_expensive_spells:expensive,
    pack_creature_types:P!==null&&complete(P,c=>c?.creatureTypes)?[...new Set(P.flatMap(c=>c.creatureTypes))].sort():null,
    trophy_colors:T?.colors??null,trophy_mana_value:T?.manaValue??null,
    prior_colors:earlierMask,prior_multicolor:priorKnown?E.some(c=>popcount(c.colors)>=2):null,
    prior_cheap_creature:priorCheap===null?null:priorCheap>0,prior_expensive_spell:priorExpensive===null?null:priorExpensive>0,
    trophy_off_color:earlierMask!==null&&T?.colors!=null?(earlierMask!==0&&T.colors!==0&&(earlierMask&T.colors)===0):null,
    strength_version:ctx?.version??null,strength_sha256:ctx?.sha256??null,
    pack_best_strength:strengths?strengths[0].points:null,
    pack_top3_strength:strengths?Math.round(strengths.slice(0,3).reduce((n,x)=>n+x.points,0)/3*1000000)/1000000:null,
    pack_strength_gap:strengths?strengths[0].points-strengths[1].points:null,
    pack_strong_count:strengths?strengths.filter(x=>x.points>=ctx.strong).length:null,
    pack_exceptional_count:strengths?strengths.filter(x=>x.points>=ctx.exceptional).length:null,
    pack_strong_common:strongCommons,
    pack_weak_rare_strong_common:rarityKnown?Boolean(rareRows.length&&rareRows.every(x=>x.points<0)&&strongCommons):null,
    trophy_strongest:strengths&&targetPoints!==null?targetPoints===strengths[0].points:null,
    trophy_passed_stronger:strengths&&targetPoints!==null?targetPoints<strengths[0].points:null,
    first_exceptional:firstPoints!==null?firstPoints>=ctx.exceptional:null,
  };
}

export function trophyDeckFilterFacts(catalog,source,eventType){
  if(!catalog||!Object.hasOwn(catalog.sources??{},source))return null;
  const d=catalog.decks?.[catalog.sources[source]];
  if(!d||d.event_type!==eventType||!Array.isArray(d.deck)||!d.deck.length)return null;
  const names=[],size=d.deck.reduce((n,[id,count])=>n+(Number.isInteger(count)&&count>0?count:NaN),0);
  if(!Number.isInteger(size)||size!==d.size)return null;
  for(const [id] of d.deck){const name=catalog.cards?.[id]?.name;if(typeof name!=="string"||!name)return null;names.push(name);}
  const colorString=x=>typeof x==="string"&&/^[WUBRG]*$/.test(x)?colorMask([...x]):null;
  const main=colorString(d.colors),splash=colorString(d.splash_colors);
  return {deck_names:[...new Set(names)].sort(),deck_colors:main!==null&&splash!==null?main|splash:null};
}
