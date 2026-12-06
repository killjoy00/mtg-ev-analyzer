// Independent source-record oracle for representative validation. This does
// not import the production fact derivation or its SQL predicates. Missing
// exact metadata is unknown, and comparison is against persisted rows.
import {cardDisplayName,matchesStardatesPrinting} from '../card-metadata.mjs';
const C='WUBRG',bit=c=>1<<C.indexOf(c);
const mask=cs=>cs.reduce((m,c)=>m|bit(c),0);
const uniq=xs=>[...new Set(xs)].sort();
const pop=m=>m==null?null:[...C].filter(c=>m&bit(c)).length;
const known=(rows,k)=>Array.isArray(rows)&&rows.every(x=>x?.[k]!=null);
const cnt=(rows,k,fn)=>known(rows,k)?rows.filter(fn).length:null;
const boolCount=n=>n==null?null:n>0;
const types=new Set('Artifact Battle Creature Enchantment Instant Kindred Land Planeswalker Sorcery Tribal Dungeon Conspiracy Phenomenon Plane Scheme Vanguard'.split(' '));
const rarities=new Set(['common','uncommon','rare','mythic','bonus','special']);
function typeFacts(line){
 if(typeof line!=='string')return null;
 const [main,sub='']=line.split(' — '),words=main.split(' '),ts=words.filter(x=>types.has(x));
 if(!ts.length)return null;
 const creature=ts.includes('Creature'),land=ts.includes('Land');
 return {types:ts,basic:land&&words.includes('Basic'),creature,land,subtypes:creature?(sub.match(/Time Lord|[^\s]+/g)??[]):[]};
}
function readCard(card,inputs,set){
 const id=typeof card?.image_url==='string'?card.image_url.match(/^https:\/\/cards\.scryfall\.io\/(?:normal|large|png|small|border_crop|art_crop)\/(?:front|back)\/[a-f0-9]\/[a-f0-9]\/([a-f0-9-]{36})\.(?:jpg|png|webp)(?:\?[^#\s]*)?$/i)?.[1]?.toLowerCase():null;
 const raw=id?inputs.metadata.byPrinting.get(id):null;
 const names=raw?[raw,...(raw.card_faces??[])].flatMap(x=>[x.name,x.printed_name,x.flavor_name]).filter(x=>typeof x==='string'):[];
 const verified=raw&&raw.id===id&&matchesStardatesPrinting(card,set)&&names.some(n=>n===card.name||cardDisplayName(n,set)===card.name);
 const name=typeof card?.name==='string'&&card.name.trim()?cardDisplayName(card.name,set):null;
 const fallback=typeFacts(card?.type_line?.split(' // ')[0]);
 const out={name,types:null,rarity:null,colors:null,mv:null,variable:null,basic:null,land:null,creature:null,subtypes:null};
 if(verified){
  const faces=raw.card_faces??[],front=faces[0]??raw,split=raw.layout==='split',represented=split?faces:[front];
  const tf=represented.map(f=>typeFacts(f.type_line?.split(' // ')[0]));
  if(tf.length&&tf.every(Boolean))Object.assign(out,{types:uniq(tf.flatMap(x=>x.types)),basic:tf.every(x=>x.basic),land:tf.some(x=>x.land),creature:tf.some(x=>x.creature),subtypes:uniq(tf.flatMap(x=>x.subtypes))});
  const valid=cs=>Array.isArray(cs)&&cs.every(c=>C.includes(c)&&c.length===1)&&new Set(cs).size===cs.length;
  if(split&&faces.length>=2&&faces.every(f=>valid(f.colors)))out.colors=mask(uniq(faces.flatMap(f=>f.colors)));
  else if(split||!faces.length){if(valid(raw.colors))out.colors=mask(raw.colors);}
  else if(['transform','modal_dfc','adventure','flip','meld','battle','reversible_card','double_faced_token','prepare'].includes(raw.layout)){
   const cs=valid(front.colors)?front.colors:raw.colors;if(valid(cs))out.colors=mask(cs);
  }
  out.rarity=rarities.has(raw.rarity)?raw.rarity:null;
  out.mv=typeof raw.cmc==='number'&&Number.isFinite(raw.cmc)&&raw.cmc>=0?raw.cmc:null;
  const costs=split?faces.map(f=>f.mana_cost):[front.mana_cost??raw.mana_cost];
  if(costs.length&&costs.every(c=>typeof c==='string'))out.variable=costs.some(c=>/\{[XYZ]\}/.test(c));
 }
 out.strengthBasic=out.basic??fallback?.basic??null;
 const v=inputs.strength?.cards.get(card?.name);
 out.points=out.strengthBasic===false&&Number.isFinite(v)?v:null;
 return out;
}
function group(rows){
 return {size:rows?.length??null,names:known(rows,'name')?uniq(rows.map(x=>x.name)):null,common:cnt(rows,'rarity',x=>x.rarity==='common'),uncommon:cnt(rows,'rarity',x=>x.rarity==='uncommon'),rare:cnt(rows,'rarity',x=>x.rarity==='rare'),mythic:cnt(rows,'rarity',x=>x.rarity==='mythic'),special:cnt(rows,'rarity',x=>['bonus','special'].includes(x.rarity)),creatures:cnt(rows,'creature',x=>x.creature),planeswalkers:cnt(rows,'types',x=>x.types.includes('Planeswalker')),nonbasicLands:cnt(rows,'basic',x=>x.land&&!x.basic)};
}
function spells(rows){return known(rows,'land')?rows.filter(x=>!x.land):null;}
function mana(rows,fn){const s=spells(rows);return known(s,'mv')&&known(s,'variable')&&known(s,'creature')?s.filter(c=>!c.variable&&fn(c)).length:null;}
function deckFacts(p,inputs,event){
 if(!event)return null;
 const unknown={deck_names:null,main_colors:null,splash_colors:null};
 const catalog=inputs.catalog,idx=catalog?.sources?.[p.source_draft_hash],d=idx==null?null:catalog.decks[idx];
 if(!d||d.event_type!==event||!Array.isArray(d.deck)||!d.deck.length)return unknown;
 const valid=d.deck.every(([i,n])=>Number.isInteger(n)&&n>0&&typeof catalog.cards[i]?.name==='string'&&catalog.cards[i].name);
 if(!valid||d.deck.reduce((n,x)=>n+x[1],0)!==d.size)return unknown;
 const color=v=>typeof v==='string'&&/^[WUBRG]*$/.test(v)&&new Set(v).size===v.length?mask([...v]):null;
 return {deck_names:uniq(d.deck.map(([i])=>cardDisplayName(catalog.cards[i].name,p.set_id))),main_colors:color(d.colors),splash_colors:color(d.splash_colors)};
}
export function auditFact(p,inputs){
 const offered=Array.isArray(p.candidates)&&p.candidates.length===Number(p.candidate_count)&&p.candidates.length?p.candidates:null;
 const prior=Array.isArray(p.prior_picks)&&p.prior_picks.length===p.pick_number-1?p.prior_picks:null;
 const pack=offered?.map(c=>readCard(c,inputs,p.set_id))??null,early=prior?.map(c=>readCard(c,inputs,p.set_id))??null;
 const targets=offered?.map((c,i)=>c.id===p.historical_pick_id?i:-1).filter(i=>i>=0)??[];
 const trophy=targets.length===1?pack[targets[0]]:null;
 const pg=group(pack),eg=group(early),sp=spells(pack),es=spells(early);
 const colorShares=known(sp,'colors')?[...C].map(c=>sp.length?sp.filter(x=>x.colors&bit(c)).length/sp.length:0):null;
 const concentrated=colorShares?mask([...C].filter((_,i)=>colorShares[i]>=2/3)):null;
 const earlierColors=known(es,'colors')?mask(uniq(es.flatMap(x=>[...C].filter(c=>x.colors&bit(c))))):null;
 const rated=known(pack,'strengthBasic')?pack.filter(x=>!x.strengthBasic):null;
 const ss=inputs.strength&&rated?.length&&known(rated,'points')?[...rated].sort((x,y)=>y.points-x.points):null;
 const strength=inputs.strength;
 const strong=ss?ss.filter(x=>x.points>=strength.strong).length:null;
 const exceptional=ss?ss.filter(x=>x.points>=strength.exceptional).length:null;
 const commonStrong=known(ss,'rarity')?ss.some(x=>x.rarity==='common'&&x.points>=strength.strong):null;
 const rares=ss?.filter(x=>x.rarity==='rare');
 const event=['PremierDraft','TradDraft'].includes(p.source_event_type)?p.source_event_type:null;
 const losses=p.source_losses==null?null:Number(p.source_losses),record=event==='PremierDraft'&&Number(p.source_wins)===7&&Number.isInteger(losses)&&losses>=0&&losses<=2?'7-'+losses:null;
 return {maxColorShare:colorShares?Math.max(...colorShares):null,deck:deckFacts(p,inputs,event),facts:{
 pack_size:pg.size,pack_names:pg.names,pack_common:pg.common,pack_uncommon:pg.uncommon,pack_rare:pg.rare,pack_mythic:pg.mythic,pack_special:pg.special,pack_creatures:pg.creatures,pack_planeswalkers:pg.planeswalkers,pack_nonbasic_lands:pg.nonbasicLands,
 trophy_name:trophy?.name??null,trophy_rarity:trophy?.rarity??null,trophy_types:trophy?.types??null,
 prior_size:eg.size,prior_names:eg.names,prior_rare:eg.rare,prior_mythic:eg.mythic,prior_creatures:eg.creatures,first_rarity:early?.[0]?.rarity??null,
 source_event_type:event,premier_record:record,pack_multicolor:cnt(pack,'colors',x=>pop(x.colors)>=2),pack_colorless:cnt(sp,'colors',x=>x.colors===0),pack_concentrated_colors:concentrated,pack_nonland_spells:sp?.length??null,
 pack_cheap_spells:mana(pack,x=>x.mv<=2),pack_expensive_spells:mana(pack,x=>x.mv>=5),pack_creature_types:known(pack,'subtypes')?uniq(pack.flatMap(x=>x.subtypes)):null,
 trophy_colors:trophy?.colors??null,trophy_mana_value:trophy?.mv??null,prior_colors:earlierColors,prior_multicolor:boolCount(cnt(es,'colors',x=>pop(x.colors)>=2)),prior_cheap_creature:boolCount(mana(early,x=>x.creature&&x.mv<=2)),prior_expensive_spell:boolCount(mana(early,x=>x.mv>=5)),
 pack_best_strength:ss?ss[0].points:null,pack_top3_strength:ss?.length>=3?Math.round((ss[0].points+ss[1].points+ss[2].points)/3*1e6)/1e6:null,pack_strength_gap:ss?.length>=2?ss[0].points-ss[1].points:null,
 pack_strong_count:strong,pack_exceptional_count:exceptional,pack_strong_common:commonStrong,pack_weak_rare_strong_common:commonStrong==null?null:!!(rares.length&&rares.every(x=>x.points<0)&&commonStrong),
 trophy_strongest:ss&&trophy?.points!=null?trophy.points===ss[0].points:null,trophy_passed_stronger:ss&&trophy?.points!=null?trophy.points<ss[0].points:null,
 first_exceptional:early?.length===0?false:early?.[0]?.points!=null?early[0].points>=strength.exceptional:null}};
}
export function rankQuintiles(entries){
 const n=entries.length;
 if(n<20)return;
 entries.sort((a,b)=>a.a.pack_top3_strength-b.a.pack_top3_strength);
 for(let i=0;i<n;){
  let j=i+1;while(j<n&&entries[j].a.pack_top3_strength===entries[i].a.pack_top3_strength)j++;
  const q=Math.min(5,1+Math.floor(5*(i+(j-i)/2)/n));
  for(let k=i;k<j;k++)entries[k].quintile=q;
  i=j;
 }
}
const cmp=(a,fn)=>a==null?null:fn(a),sum=(a,b)=>a==null||b==null?null:a+b;
const and=(a,b)=>a===false||b===false?false:a==null||b==null?null:!!(a&&b);
const includes=(a,v)=>cmp(a,x=>x.includes(v));
const has=(m,v)=>cmp(m,x=>(x&mask([...v]))===mask([...v]));
export function expectedOption(e,k,v){
 const {a,d,row,pick}=e,rar=a.pack_rare,my=a.pack_mythic,prior=a.prior_size;
 const eq=(n,v)=>cmp(n,x=>x===v),ge=(n,v)=>cmp(n,x=>x>=v),gt=(n,v)=>cmp(n,x=>x>v);
 const size=a.pack_size,pc=a.pack_creatures;
 const strength=()=>({ 'no-strong':eq(a.pack_strong_count,0),'one-exceptional':eq(a.pack_exceptional_count,1),'multiple-exceptional':ge(a.pack_exceptional_count,2),deep:ge(a.pack_strong_count,3),'strong-common':a.pack_strong_common,'weak-rare-strong-common':a.pack_weak_rare_strong_common})[v];
 switch(k){
 case 'packRarity':return ({'no-rares':eq(rar,0),'no-rares-or-mythics':eq(sum(rar,my),0),'one-rare':eq(rar,1),'two-rares':eq(rar,2),'three-rares':eq(rar,3),'three-plus-rares':ge(rar,3),'four-plus-rares':ge(rar,4),'has-mythic':ge(my,1),'multiple-mythics':ge(my,2),'no-mythics':eq(my,0),'three-plus-rares-mythics':ge(sum(rar,my),3),'commons-only':size==null?null:eq(a.pack_common,size),'commons-uncommons-only':size==null?null:eq(sum(a.pack_common,a.pack_uncommon),size)})[v];
 case 'packComposition':return ({planeswalker:gt(a.pack_planeswalkers,0),'nonbasic-land':gt(a.pack_nonbasic_lands,0),'creature-heavy':pc==null||size==null?null:3*pc>=2*size,'noncreature-heavy':pc==null||size==null?null:3*(size-pc)>=2*size})[v];
 case 'packCardNames':return includes(a.pack_names,v);
 case 'packColorComposition':return ({'has-multicolor':ge(a.pack_multicolor,1),'multiple-multicolor':ge(a.pack_multicolor,2),colorless:ge(a.pack_colorless,1)})[v];
 case 'packConcentratedColors':return has(a.pack_concentrated_colors,v);
 case 'packManaCurve':{const n=v==='cheap-heavy'?a.pack_cheap_spells:a.pack_expensive_spells;return and(ge(n,3),n==null||a.pack_nonland_spells==null?null:(v==='cheap-heavy'?2:3)*n>=a.pack_nonland_spells);}
 case 'packCreatureTypes':return includes(a.pack_creature_types,v);
 case 'packStrengthQuintile':return eq(e.quintile,Number(v));
 case 'packStrengthTraits':return strength();
 case 'trophyColors':return v==='colorless'?eq(a.trophy_colors,0):v==='multicolor'?ge(pop(a.trophy_colors),2):has(a.trophy_colors,v);
 case 'trophyRarity':return eq(a.trophy_rarity,v);
 case 'trophyManaValue':return cmp(a.trophy_mana_value,n=>v==='0-2'?n>=0&&n<=2:v==='3-4'?n>=3&&n<=4:n>=5);
 case 'trophyTypes':return includes(a.trophy_types,v);
 case 'trophyLand':return includes(a.trophy_types,'Land');
 case 'trophyCardNames':return eq(a.trophy_name,v);
 case 'trophyStrength':return v==='strongest'?a.trophy_strongest:a.trophy_passed_stronger;
 case 'trophyColorFit':return row.trophy_off_colour;
 case 'priorColors':case 'priorColorPairs':return has(a.prior_colors,v);
 case 'priorMulticolor':return a.prior_multicolor;
 case 'priorRarity':return gt(v==='rare'?a.prior_rare:a.prior_mythic,0);
 case 'priorCardNames':return includes(a.prior_names,v);
 case 'priorMana':return v==='cheap-creature'?a.prior_cheap_creature:a.prior_expensive_spell;
 case 'priorFirstRarity':return and(gt(prior,0),cmp(a.first_rarity,x=>v==='common'?x==='common':['rare','mythic'].includes(x)));
 case 'priorFirstStrength':return a.first_exceptional;
 case 'priorColorCount':return v==='one'?eq(pop(a.prior_colors),1):v==='two'?eq(pop(a.prior_colors),2):ge(pop(a.prior_colors),3);
 case 'priorComposition':return and(gt(prior,0),v==='no-creatures'?eq(a.prior_creatures,0):prior==null||a.prior_creatures==null?null:3*a.prior_creatures>=2*prior);
 case 'pickPosition':return v==='early'?pick<=3:v==='middle'?pick>=4&&pick<=6:v==='late'?pick>=7:pick===Number(v.slice(3));
 case 'difficulty':return v==='medium-split'?and(row.band==='medium',cmp(row.rating,n=>n<=64)):v==='medium-normal'?row.band==='medium'&&(row.rating==null||row.rating>64):row.band===v;
 case 'split':return eq(row.credible_count,v==='two-way'?2:3);
 case 'modelAgreement':return cmp(row.target_support_ratio,n=>v==='agree'?n===1:n<.2);
 case 'premierRecord':return and(eq(a.source_event_type,'PremierDraft'),eq(a.premier_record,v));
 case 'deckCardNames':return includes(d?.deck_names,v);
 case 'deckMainColors':return eq(d?.main_colors,mask([...v]));
 case 'deckColorCount':return d?.main_colors==null||d?.splash_colors==null?null:v==='mono'?pop(d.main_colors|d.splash_colors)===1:pop(d.main_colors|d.splash_colors)>=3;
 default:throw Error('Unexpected filter criterion.');
 }
}
