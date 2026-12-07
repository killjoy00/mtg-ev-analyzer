import {createHash} from "node:crypto";
import {FILTER_THRESHOLDS,DETAILS_VERSION} from "./filtered-practice-details.mjs";
import {normalizePracticeFilters,FILTER_CATALOG} from "../practice-filter-catalog.mjs";
import {maxRunPick} from "../draft-run-policy.mjs";
import {slotPredicate} from "../draft-run-difficulty.mjs";
// Private filtered-Practice query contract (#1992).
//
// Every fixed option is a SQL predicate over one serving-inventory row (i),
// its facts (a), rating (r), selection features (f), trophy deck (d) and
// strength cutoffs (c). Publication evaluates each predicate ONCE per snapshot
// and stores the result as two bit strings per pick (matches/known) in
// draft_run_filtered_practice_matrix. Player requests only test bits, so a
// count or draw reads one narrow table regardless of which options are chosen.
// SQL NULL (missing historical data) never matches, but it does not stop
// other filters from working: such picks are simply left out.
export const FILTERED_PRACTICE_ATTRIBUTE_VERSION=DETAILS_VERSION;
const ATTRIBUTE_VERSION=FILTERED_PRACTICE_ATTRIBUTE_VERSION;
const V7_VERSION="gameplay-risk-v1";
const COLORS={W:1,U:2,B:4,R:8,G:16};
const mask=letters=>[...letters].reduce((n,c)=>n|COLORS[c],0);
const colorBit=(column,letter)=>`(${column}::int & ${COLORS[letter]})<>0`;
const colorCount=column=>`bit_count((${column})::int::bit(5))`;
const T=FILTER_THRESHOLDS;
const spellsOfColor=index=>`a.pack_nonland_spells>0 AND ${T.concentratedDenominator}*a.pack_color_spells[${index}]>=${T.concentratedNumerator}*a.pack_nonland_spells`;
const optionsOf=criterion=>FILTER_CATALOG[criterion].options.map(o=>o.value);
const each=(criterion,fn)=>Object.fromEntries(optionsOf(criterion).map(v=>[v,fn(v)]));
const fixed={
  packRarity:{
    "no-rares":"a.pack_rare=0",
    "one-rare":"a.pack_rare=1",
    "two-rares":"a.pack_rare=2",
    "three-rares":"a.pack_rare=3",
    "three-plus-rares":"a.pack_rare>=3",
    "four-plus-rares":"a.pack_rare>=4",
    "has-mythic":"a.pack_mythic>=1",
    "multiple-mythics":"a.pack_mythic>=2",
    "no-mythics":"a.pack_mythic=0",
    "three-plus-rares-mythics":"a.pack_rare+a.pack_mythic>=3",
    "commons-only":"a.pack_common=a.pack_size",
    "commons-uncommons-only":"a.pack_common+a.pack_uncommon=a.pack_size"
  },
  packComposition:{
    "planeswalker":"a.pack_planeswalkers>0",
    "nonbasic-land":"a.pack_nonbasic_lands>0",
    "creature-heavy":"3*a.pack_creatures>=2*a.pack_size",
    "noncreature-heavy":"3*(a.pack_size-a.pack_creatures)>=2*a.pack_size"
  },
  packColorComposition:{
    "has-multicolor":"a.pack_multicolor>=1",
    "multiple-multicolor":"a.pack_multicolor>=2",
    "colorless":"a.pack_colorless>=1"
  },
  packConcentratedColors:each("packConcentratedColors",v=>spellsOfColor("WUBRG".indexOf(v)+1)),
  packManaCurve:{
    "cheap-heavy":`a.pack_cheap_spells>=${T.manySpells} AND ${T.cheapShareDenominator}*a.pack_cheap_spells>=a.pack_nonland_spells`,
    "expensive-heavy":`a.pack_expensive_spells>=${T.manySpells} AND ${T.expensiveShareDenominator}*a.pack_expensive_spells>=a.pack_nonland_spells`
  },
  packStrengthQuintile:each("packStrengthQuintile",v=>`pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4)=${Number(v)}`),
  packStrengthTraits:{
    "no-strong":"a.pack_strong_count=0",
    "one-exceptional":"a.pack_exceptional_count=1",
    "multiple-exceptional":"a.pack_exceptional_count>=2",
    "deep":`a.pack_strong_count>=${T.deepStrong}`,
    "strong-common":"a.pack_strong_common",
    "weak-rare-strong-common":"a.pack_weak_rare_strong_common"
  },
  trophyColors:{
    ...Object.fromEntries("WUBRG".split("").map(c=>[c,colorBit("a.trophy_colors",c)])),
    "multicolor":`${colorCount("a.trophy_colors")}>=2`,
    "colorless":"a.trophy_colors=0"
  },
  trophyRarity:each("trophyRarity",v=>`a.trophy_rarity='${v}'`),
  trophyManaValue:{
    "0-2":"a.trophy_mana_value BETWEEN 0 AND 2",
    "3-4":"a.trophy_mana_value BETWEEN 3 AND 4",
    "5-plus":"a.trophy_mana_value>=5"
  },
  trophyTypes:each("trophyTypes",v=>`'${v}'=ANY(a.trophy_types)`),
  trophyStrength:{
    "strongest":"a.trophy_strongest",
    "passed-stronger":"a.trophy_passed_stronger"
  },
  // Existing printed-mana-cost fit rule; grading and Daily are unchanged.
  trophyColorFit:{"off-color":"f.trophy_off_colour"},
  priorColors:each("priorColors",v=>colorBit("a.prior_colors",v)),
  priorColorPairs:each("priorColorPairs",v=>`(a.prior_colors::int & ${mask(v)})=${mask(v)}`),
  priorMulticolor:{"multicolor":"a.prior_multicolor"},
  priorRarity:{"rare":"a.prior_rare>0","mythic":"a.prior_mythic>0"},
  priorMana:{"cheap-creature":"a.prior_cheap_creature","expensive-spell":"a.prior_expensive_spell"},
  priorFirstRarity:{
    "common":"a.prior_size>0 AND a.first_rarity='common'",
    "rare-or-mythic":"a.prior_size>0 AND a.first_rarity IN ('rare','mythic')"
  },
  priorFirstStrength:{"exceptional":"a.first_exceptional"},
  priorColorCount:{
    "one":`${colorCount("a.prior_colors")}=1`,
    "two":`${colorCount("a.prior_colors")}=2`,
    "three-plus":`${colorCount("a.prior_colors")}>=3`
  },
  priorComposition:{
    "creature-heavy":"a.prior_size>0 AND 3*a.prior_creatures>=2*a.prior_size",
    "no-creatures":"a.prior_size>0 AND a.prior_creatures=0"
  },
  pickPosition:{
    ...Object.fromEntries(Array.from({length:11},(_,i)=>["p1p"+(i+1),`i.pick_number=${i+1}`])),
    "early":"i.pick_number BETWEEN 1 AND 3",
    "middle":"i.pick_number BETWEEN 4 AND 6",
    "late":"i.pick_number>=7"
  },
  difficulty:{
    "easy":"i.band='easy'",
    "medium":"i.band='medium'",
    "hard":"i.band='hard'"
  },
  split:{"two-way":"f.credible_count=2","three-way":"f.credible_count=3"},
  modelAgreement:{"agree":"r.target_support_ratio=1","disagree":"r.target_support_ratio<0.2"},
  // Premier only: a Traditional trophy never matches a Premier record.
  premierRecord:each("premierRecord",v=>`a.source_event_type='PremierDraft' AND a.premier_record='${v}'`),
  deckMainColors:each("deckMainColors",v=>`d.main_colors=${mask(v)}`),
  deckColorCount:{"three-plus":`${colorCount("d.main_colors::int | d.splash_colors::int")}>=3`}
};
// Free-text criteria. Values are exact display names / printed types, bound as
// parameters; the values endpoint supplies the canonical spellings.
const searches={
  packCardNames:{facts:"pack_names",array:true},
  trophyCardNames:{facts:"trophy_name",array:false},
  priorCardNames:{facts:"prior_names",array:true},
  packCreatureTypes:{facts:"pack_creature_types",array:true},
  deckCardNames:{deck:"deck_names",array:true}
};
// Fixed bit layout: catalog order, then option order. Each criterion's options
// sit inside one 64-bit word (a criterion never straddles two words), so a
// request tests every criterion with one integer AND. Changing any option,
// predicate or position changes the layout digest, which invalidates every
// ready marker.
const WORD_BITS=64;
export const FILTER_BIT_LAYOUT=(()=>{
  const layout=[];let word=0,used=0;
  for(const criterion of Object.keys(FILTER_CATALOG).filter(k=>Object.hasOwn(fixed,k))){
    const options=optionsOf(criterion);
    if(options.length>WORD_BITS)throw Error("A filter criterion has more than 64 options: "+criterion);
    if(used+options.length>WORD_BITS){word++;used=0;}
    for(const option of options)layout.push(Object.freeze({criterion,option,sql:fixed[criterion][option],word,bit:used++}));
  }
  return Object.freeze(layout);
})();
export const FILTER_MATRIX_WORDS=FILTER_BIT_LAYOUT.at(-1).word+1;
// Bump when the matrix columns or their meaning change (for example deck_known).
const MATRIX_FORMAT="matrix-words-v1";
export const FILTER_LAYOUT_SHA256=createHash("sha256").update(JSON.stringify({format:MATRIX_FORMAT,attributes:ATTRIBUTE_VERSION,maxPick:{regular:maxRunPick("mixed"),cube:maxRunPick("powered-cube")},words:FILTER_MATRIX_WORDS,bits:FILTER_BIT_LAYOUT.map(b=>[b.criterion,b.option,b.sql,b.word,b.bit])})).digest("hex");
const bitIndex=new Map(FILTER_BIT_LAYOUT.map(b=>[b.criterion+"\u0000"+b.option,b]));
// Signed 64-bit mask (PostgreSQL bigint) for the chosen options of one criterion.
function criterionMask(criterion,options){
  let mask=0n,word=null;
  for(const option of options){const b=bitIndex.get(criterion+"\u0000"+option);word=b.word;mask|=1n<<BigInt(b.bit);}
  return {word,mask:BigInt.asIntN(64,mask).toString()};
}
const bitValue=bit=>BigInt.asIntN(64,1n<<BigInt(bit)).toString();
{
  const missing=Object.keys(FILTER_CATALOG).filter(k=>!Object.hasOwn(fixed,k)&&!Object.hasOwn(searches,k));
  const extra=Object.keys(fixed).filter(k=>!Object.hasOwn(FILTER_CATALOG,k)||optionsOf(k).length!==Object.keys(fixed[k]).length||optionsOf(k).some(v=>typeof fixed[k][v]!=="string"));
  if(missing.length||extra.length)throw Error("Filter compiler does not match the catalog: "+[...missing,...extra].join(", "));
}
function badFilter(message="Choose valid practice filters."){return Object.assign(Error(message),{status:400});}
export function normalizeFilteredPracticeFilters(raw,options={}){
  const filters=normalizePracticeFilters(raw,options);
  for(const key of Object.keys(filters))if(!Object.hasOwn(fixed,key)&&!Object.hasOwn(searches,key))throw badFilter("This practice filter is not available.");
  return filters;
}
// Direct form over joined source rows. Publication uses it to build the
// matrix; the release-prep audit uses it as a cross-check. Never on requests.
export function compileFilteredPracticePredicate(raw,params=[],options={}){
  const filters=normalizeFilteredPracticeFilters(raw,options),conditions=[];
  for(const [key,values] of Object.entries(filters)){
    if(Object.hasOwn(fixed,key)){
      conditions.push("("+values.map(v=>"("+fixed[key][v]+")").join(" OR ")+")");
    }else{
      const rule=searches[key],column=(rule.deck?"d.":"a.")+(rule.deck??rule.facts);
      params.push(JSON.stringify(values));
      const array="ARRAY(SELECT jsonb_array_elements_text($"+params.length+"::jsonb))";
      conditions.push(rule.array?column+" && "+array:column+" = ANY("+array+")");
    }
  }
  return {filters,sql:conditions.length?conditions.map(c=>"("+c+")").join(" AND "):"TRUE",params};
}
// Owner decision: leave out every source draft used by TODAY's Daily
// (any environment) from counts, draws and rerolls. Derived in PostgreSQL from
// the game day (America/Los_Angeles), never from a client clock.
export const FILTERED_DAILY_PROTECTION_SQL="SELECT DISTINCT j.puzzle_id,p.source_draft_hash FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) j(puzzle_id) LEFT JOIN draft_run_verified_puzzles p ON p.puzzle_id=j.puzzle_id WHERE s.day=(statement_timestamp() AT TIME ZONE 'America/Los_Angeles')::date";
const PROTECTED_KEYS_SQL="SELECT coalesce(array_agg(DISTINCT hashtextextended(x.source_draft_hash,0)) FILTER(WHERE x.source_draft_hash IS NOT NULL),'{}'::bigint[]) AS keys FROM ("+FILTERED_DAILY_PROTECTION_SQL+") x";
// Generated body of migrations/0094 (see scripts/generate-filtered-practice-matrix-sql.mjs).
export function filteredPracticeMatrixSql(){
  const regular=maxRunPick("mixed"),cube=maxRunPick("powered-cube");
  const words=Array.from({length:FILTER_MATRIX_WORDS},(_,i)=>i);
  // A word is the bitwise OR of its options' bits. NULL (missing data) is
  // neither a match nor known.
  const word=(w,fn)=>"("+FILTER_BIT_LAYOUT.filter(b=>b.word===w).map(b=>"\n      "+fn("("+b.sql+")",bitValue(b.bit))).join(" |")+"\n    )";
  return `-- GENERATED by scripts/generate-filtered-practice-matrix-sql.mjs from
-- worker/filtered-practice-filters.mjs. Do not edit by hand; regenerate (#1992).
-- Layout ${FILTER_LAYOUT_SHA256}: ${FILTER_BIT_LAYOUT.length} options in ${FILTER_MATRIX_WORDS} words, attributes ${ATTRIBUTE_VERSION}.
-- Per pick and option: m<word> bit set = the option matches; k<word> bit set =
-- the option's facts are known. Fixed-width columns come first, so a count
-- reads integers only and never decodes the text columns after them.
CREATE TABLE IF NOT EXISTS draft_run_filtered_practice_matrix (
 snapshot_id bigint NOT NULL REFERENCES draft_run_serving_snapshots(id) ON DELETE CASCADE,
 source_key bigint NOT NULL,
${words.map(w=>` m${w} bigint NOT NULL,\n k${w} bigint NOT NULL,`).join("\n")}
 pick_number smallint NOT NULL CHECK(pick_number BETWEEN 1 AND 11),
 deck_known boolean NOT NULL,
 set_id text NOT NULL,
 source_event_type text NOT NULL CHECK(source_event_type IN ('PremierDraft','TradDraft')),
 puzzle_id text NOT NULL,
 source_draft_hash text NOT NULL,
 PRIMARY KEY(snapshot_id,puzzle_id),
 CHECK(${words.map(w=>`m${w} & ~k${w} = 0`).join(" AND ")})
);
-- Rows are written per set in draft order, so scans grouped by draft read the
-- heap almost sequentially through this index.
CREATE INDEX IF NOT EXISTS filtered_practice_matrix_draft_idx ON draft_run_filtered_practice_matrix(snapshot_id,set_id,source_key);

CREATE OR REPLACE FUNCTION pack1_filtered_practice_layout()
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$ SELECT '${FILTER_LAYOUT_SHA256}'::text $fn$;

CREATE OR REPLACE FUNCTION pack1_filtered_practice_eligible_pick(set_id text,pick integer)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$ SELECT pick BETWEEN 1 AND CASE WHEN set_id='powered-cube' THEN ${cube} ELSE ${regular} END $fn$;

CREATE OR REPLACE FUNCTION pack1_build_filtered_practice_matrix(snapshot bigint,selected_set text,dv text)
RETURNS integer LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE n integer;
BEGIN
  DELETE FROM draft_run_filtered_practice_matrix WHERE snapshot_id=snapshot AND set_id=selected_set;
  INSERT INTO draft_run_filtered_practice_matrix(snapshot_id,puzzle_id,set_id,source_draft_hash,source_key,source_event_type,pick_number,deck_known,${words.map(w=>`m${w},k${w}`).join(",")})
  SELECT i.snapshot_id,i.puzzle_id,i.set_id,i.source_draft_hash,hashtextextended(i.source_draft_hash,0),a.source_event_type,i.pick_number,d.deck_names IS NOT NULL,
${words.map(w=>`    ${word(w,(p,v)=>`CASE WHEN ${p} THEN ${v}::bigint ELSE 0 END`)},\n    ${word(w,(p,v)=>`CASE WHEN ${p} IS NULL THEN 0 ELSE ${v}::bigint END`)}`).join(",\n")}
  FROM draft_run_serving_inventory i
  JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE "default" AND a.attribute_version='${ATTRIBUTE_VERSION}'
  JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE "default" AND r.difficulty_version=dv
  JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE "default" AND f.feature_version='stakes-v1'
  LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version='${ATTRIBUTE_VERSION}'
  LEFT JOIN draft_run_filtered_practice_cutoffs c ON c.snapshot_id=i.snapshot_id AND c.set_id=i.set_id AND c.source_event_type=a.source_event_type AND c.pick_number=i.pick_number AND c.attribute_version='${ATTRIBUTE_VERSION}' AND c.strength_sha256=a.strength_sha256
  WHERE i.snapshot_id=snapshot AND i.set_id=selected_set
    AND pack1_filtered_practice_eligible_pick(i.set_id,i.pick_number)
  ORDER BY hashtextextended(i.source_draft_hash,0),i.puzzle_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  RETURN n;
END
$fn$;
`;
}
const RUN_PICKS=8;
const unavailable=()=>Object.assign(Error("Filters are updating. Clear filters to practice these sets now."),{status:503,retryAfter:5});
const asCount=value=>{
  const n=Number(value);
  if(value==null||!Number.isSafeInteger(n)||n<0)throw unavailable();
  return n;
};
const stringList=(values,limit=4096)=>{
  if(!Array.isArray(values)||values.length>limit||values.some(v=>typeof v!=="string"||!v.length||v.length>256))throw Error("Invalid exclusion scope.");
  return [...new Set(values)];
};
const pgText=values=>"{"+values.map(v=>'"'+v.replaceAll("\\","\\\\").replaceAll('"','\\"')+'"').join(",")+"}";
// Request-time matching over the precomputed matrix (alias m).
// Result per pick: matches (all chosen filters true), unknown (none false, at
// least one missing). Returned SQL fragments reference bound parameters only.
export function compileFilteredPracticeMatrixPredicate(raw,params,options={}){
  const filters=normalizeFilteredPracticeFilters(raw,options),trues=[],falses=[],where=[];
  for(const [key,values] of Object.entries(filters)){
    if(key==='difficulty'&&options.playerPracticeRating){
      params.push(pgText(values));
      const p="$"+params.length+"::text[]";
      trues.push(`pr.band=ANY(${p})`);
      falses.push(`NOT (pr.band=ANY(${p}))`);
    }else if(Object.hasOwn(fixed,key)){
      // True when any chosen option matches; false when none matches and
      // every chosen option is known; otherwise unknown.
      const {word,mask}=criterionMask(key,values);
      params.push(mask);
      const p="$"+params.length+"::bigint";
      trues.push(`(m.m${word} & ${p})<>0`);
      falses.push(`((m.m${word} & ${p})=0 AND (m.k${word} & ${p})=${p})`);
    }else{
      const rule=searches[key];
      params.push(pgText(values));
      const p="$"+params.length+"::text[]";
      if(rule.deck){
        // Drafts whose trophy deck has a chosen card, found once per request
        // (GIN index) and probed per pick as a hashed set. Historical deck
        // gaps (deck_known false) stay unknown: they neither match nor exclude.
        const hit=`((m.set_id,m.source_key,m.source_event_type) IN (SELECT d.set_id,hashtextextended(d.source_draft_hash,0),d.source_event_type FROM draft_run_filtered_practice_decks d WHERE d.attribute_version='${ATTRIBUTE_VERSION}' AND d.deck_names && ${p}))`;
        trues.push(`(m.deck_known AND ${hit})`);
        falses.push(`(m.deck_known AND NOT ${hit})`);
      }else{
        // Publication requires these columns for every pick, so a search is
        // never unknown: a pick without the card is simply not a match. As a
        // WHERE semi-join, PostgreSQL can use the GIN/B-tree index.
        const test=rule.array?`a.${rule.facts} && ${p}`:`a.${rule.facts} = ANY(${p})`;
        where.push(`EXISTS(SELECT 1 FROM draft_run_filtered_practice_facts a WHERE a.puzzle_id=m.puzzle_id AND a.attribute_version='${ATTRIBUTE_VERSION}' AND ${test})`);
      }
    }
  }
  const matches=trues.length?trues.map(c=>"("+c+")").join(" AND "):"TRUE";
  const anyFalse=falses.length?falses.map(c=>"("+c+")").join(" OR "):"FALSE";
  // A pick that matches cannot also have a false criterion, so the rows that
  // are neither excluded nor matching are exactly the unknown ones.
  return {filters,matches,unknown:`NOT (${matches}) AND NOT (${anyFalse})`,notFalse:`NOT (${anyFalse})`,where};
}
// One statement per count or draw over the matrix. The server resolves the
// snapshot, revision and set scope; clients never pass them through.
export function createFilteredPracticeInventory(query,{snapshotId,snapshotRevision,difficultyVersion,setIds,filters,playerRatingScope=null}){
  if(!/^[1-9][0-9]*$/.test(String(snapshotId))||!/^[0-9]+$/.test(String(snapshotRevision))||typeof difficultyVersion!=="string"||!Array.isArray(setIds)||!setIds.length||setIds.some(s=>typeof s!=="string"||!/^[-a-z0-9]{2,40}$/.test(s)))throw Error("Invalid filtered inventory scope.");
  const params=[String(snapshotId),"{"+[...new Set(setIds)].sort().join(",")+"}",difficultyVersion,String(snapshotRevision),FILTER_LAYOUT_SHA256];
  const predicate=compileFilteredPracticeMatrixPredicate(filters,params,{difficultyVersion,playerPracticeRating:Boolean(playerRatingScope)});
  let batchParam=null;
  if(playerRatingScope){
    if(String(playerRatingScope.ctx.snapshotId)!==String(snapshotId)||String(playerRatingScope.ctx.servingRevision)!==String(snapshotRevision)||
       !Array.isArray(playerRatingScope.batches)||playerRatingScope.batches.length!==new Set(setIds).size||
       playerRatingScope.batches.some(b=>!setIds.includes(b.set_id)||!/^\d+$/.test(String(b.batch_id))))throw unavailable();
    params.push(pgText(playerRatingScope.batches.map(b=>String(b.batch_id))));
    batchParam="$"+params.length+"::bigint[]";
  }
  if(!Object.keys(predicate.filters).length)throw Error("Sets-only practice must use the existing selector.");
  // No request groups the whole matrix by draft. Each ready marker records the
  // most picks any one draft has (P). Among any n*P matching picks there are
  // at least n different drafts unless every matching pick was read, so a
  // bounded read decides "n drafts available" and draws exactly.
  function buildScope(scope={}){
    const bindings=[...params],extra=[];
    for(const [field,column] of [["excludedSources","m.source_draft_hash"],["excludedPuzzleIds","m.puzzle_id"]]){
      const values=stringList(scope[field]??[]);
      if(values.length){bindings.push(pgText(values));extra.push(column+" <> ALL($"+bindings.length+"::text[])");}
    }
    // Ready markers are written only after facts, cutoffs and the matrix for
    // that snapshot/set validate; writers delete them, so stale data fails closed.
    let ratingJoin="",ratingGuard="";
    if(batchParam){
      ratingGuard=" AND NOT EXISTS(SELECT 1 FROM unnest($2::text[]) wanted(set_id) WHERE NOT EXISTS(SELECT 1 FROM draft_run_player_practice_batches pb WHERE pb.id=ANY("+batchParam+") AND pb.set_id=wanted.set_id AND pb.snapshot_id=$1::bigint AND pb.serving_revision=$4::bigint AND pb.completed_at IS NOT NULL))";
      if(predicate.filters.difficulty||scope.ratingBounds){
        ratingJoin=" JOIN draft_run_player_practice_batches pb ON pb.set_id=m.set_id AND pb.snapshot_id=m.snapshot_id AND pb.id=ANY("+batchParam+") JOIN draft_run_player_practice_predictions pr ON pr.batch_id=pb.id AND pr.puzzle_id=m.puzzle_id COLLATE \"C\"";
      }
      if(scope.ratingBounds){
        const q=scope.ratingBounds;
        if(!['easy','medium','hard'].includes(q.band)||![q.minT,q.maxT,q.minS,q.maxS].every(Number.isFinite))throw unavailable();
        bindings.push(q.band,q.minT,q.maxT,q.minS,q.maxS);
        const n=bindings.length;
        extra.push("pr.band=$"+(n-4)+" AND pr.trophy BETWEEN $"+(n-3)+"::float8 AND $"+(n-2)+"::float8 AND pr.score BETWEEN $"+(n-1)+"::float8 AND $"+n+"::float8");
      }
    }else if(scope.ratingBounds)throw unavailable();
    const readyFor="ready.snapshot_id=$1::bigint AND ready.attribute_version='"+ATTRIBUTE_VERSION+"' AND ready.revision=$4::bigint AND ready.layout_sha256=$5";
    const head="WITH guard AS (SELECT EXISTS(SELECT 1 FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision WHERE s.id=$1::bigint AND s.revision=$4::bigint AND s.difficulty_version=$3) AND NOT EXISTS(SELECT 1 FROM unnest($2::text[]) wanted(set_id) WHERE NOT EXISTS(SELECT 1 FROM draft_run_filtered_practice_ready ready WHERE ready.set_id=wanted.set_id AND "+readyFor+"))"+ratingGuard+" AS ok, "+
      "(SELECT max(ready.max_draft_picks) FROM draft_run_filtered_practice_ready ready WHERE ready.set_id=ANY($2::text[]) AND "+readyFor+") AS draft_picks), "+
      "protected AS MATERIALIZED ("+PROTECTED_KEYS_SQL+")";
    const from="FROM draft_run_filtered_practice_matrix m"+ratingJoin+" WHERE (SELECT ok FROM guard) AND m.snapshot_id=$1::bigint AND m.set_id=ANY($2::text[]) AND m.source_key<>ALL((SELECT keys FROM protected)::bigint[])"+
      [...predicate.where,...extra].map(x=>" AND "+x).join("");
    return {head,from,bindings};
  }
  function guarded(row){
    if(row?.ok!==true&&row?.ok!=="t")throw unavailable();
    return row;
  }
  // Exact matching and unknown picks, and whether `size` different drafts match.
  async function counts(scope={},size=RUN_PICKS){
    if(!Number.isInteger(size)||size<1||size>RUN_PICKS)throw Error("Invalid filtered count.");
    const {head,from,bindings}=buildScope(scope);
    bindings.push(size);
    const sizeParam="$"+bindings.length+"::int";
    // With at least size*P matching picks, `size` drafts are certain; only
    // smaller results need the bounded distinct-draft probe.
    const sql=head+", totals AS (SELECT count(*) FILTER(WHERE "+predicate.matches+") AS picks,count(*) AS candidates "+from+" AND "+predicate.notFalse+"), "+
      "probe AS (SELECT count(*) AS drafts FROM (SELECT DISTINCT set_id,source_key FROM (SELECT m.set_id,m.source_key "+from+" AND "+predicate.matches+" LIMIT (SELECT "+sizeParam+"*draft_picks FROM guard)) bounded) d "+
      "WHERE (SELECT picks FROM totals)<(SELECT "+sizeParam+"*draft_picks FROM guard)) "+
      "SELECT totals.picks::text AS picks,(totals.candidates-totals.picks)::text AS unknown_picks,(totals.picks>=(SELECT "+sizeParam+"*draft_picks FROM guard) OR probe.drafts>="+sizeParam+") AS playable,guard.ok FROM totals CROSS JOIN probe CROSS JOIN guard";
    const row=guarded((await query(sql,bindings)).rows[0]);
    const playable=row.playable===true||row.playable==="t"?true:row.playable===false||row.playable==="f"?false:null;
    if(playable===null)throw unavailable();
    return {matchingPicks:asCount(row.picks),unknownPicks:asCount(row.unknown_picks),playable};
  }
  // Seeded, opportunity-weighted draw of `size` picks from different drafts.
  // Every matching pick holds a random ticket; a draft's chance follows its
  // number of matching picks. Fresh picks precede recently seen ones within
  // and across drafts. Reading the size*P lowest tickets is exactly the same
  // as taking each draft's lowest ticket (see above). A second hash shuffles.
  async function sample(seed,{size=RUN_PICKS,excludedSources=[],excludedPuzzleIds=[],recentPuzzleIds=[],ratingBounds=null}={}){
    if(typeof seed!=="string"||!seed.length||seed.length>256||!Number.isInteger(size)||size<1||size>RUN_PICKS)throw Error("Invalid filtered draw.");
    const {head,from,bindings}=buildScope({excludedSources,excludedPuzzleIds,ratingBounds});
    bindings.push(seed,pgText(stringList(recentPuzzleIds)),size);
    const seedParam="$"+(bindings.length-2),recentParam="$"+(bindings.length-1),sizeParam="$"+bindings.length+"::int";
    const ticket="hashint8extended(m.source_key # m.pick_number,hashtextextended("+seedParam+"::text,0))";
    const sql=head+", lowest AS (SELECT m.puzzle_id,m.source_draft_hash,m.set_id,m.source_key,m.puzzle_id=ANY("+recentParam+"::text[]) AS recent,"+ticket+" AS ticket "+from+" AND "+predicate.matches+
      " ORDER BY 5,6,m.puzzle_id COLLATE \"C\" LIMIT (SELECT "+sizeParam+"*draft_picks FROM guard)), "+
      "per_draft AS (SELECT DISTINCT ON (set_id,source_key) * FROM lowest ORDER BY set_id,source_key,recent,ticket,puzzle_id COLLATE \"C\"), "+
      "chosen AS (SELECT * FROM per_draft ORDER BY recent,ticket,puzzle_id COLLATE \"C\" LIMIT "+sizeParam+"), "+
      "result AS (SELECT coalesce(jsonb_agg(jsonb_build_object('puzzle_id',puzzle_id,'source_draft_hash',source_draft_hash) ORDER BY hashtextextended(puzzle_id,hashtextextended("+seedParam+"::text,1)),puzzle_id COLLATE \"C\"),'[]'::jsonb) AS selected FROM chosen) "+
      "SELECT guard.ok,result.selected FROM guard CROSS JOIN result";
    const row=guarded((await query(sql,bindings)).rows[0]);
    const selected=typeof row.selected==="string"?JSON.parse(row.selected):row.selected;
    if(!Array.isArray(selected)||selected.length>size)throw unavailable();
    return {selected};
  }
  return {filters:predicate.filters,counts,sample};
}
