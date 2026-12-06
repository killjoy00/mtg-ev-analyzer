// Private filtered-Practice query contract. Fixed predicates are allowlisted;
// card names and all runtime inputs are bound parameters. SQL NULL never matches
// a filter unless another explicitly chosen OR alternative matches.
export const FILTERED_PRACTICE_ATTRIBUTE_VERSION="filtered-practice-v1";
const ATTRIBUTE_VERSION=FILTERED_PRACTICE_ATTRIBUTE_VERSION;
const V7_VERSION="gameplay-risk-v1";
const fixed={
  "packRarity": {
    "no-rares": "a.pack_rare=0",
    "no-rares-or-mythics": "a.pack_rare+a.pack_mythic=0",
    "one-rare": "a.pack_rare=1",
    "two-rares": "a.pack_rare=2",
    "three-rares": "a.pack_rare=3",
    "three-plus-rares": "a.pack_rare>=3",
    "four-plus-rares": "a.pack_rare>=4",
    "has-mythic": "a.pack_mythic>=1",
    "multiple-mythics": "a.pack_mythic>=2",
    "no-mythics": "a.pack_mythic=0",
    "three-plus-rares-mythics": "a.pack_rare+a.pack_mythic>=3",
    "commons-only": "a.pack_common=a.pack_size",
    "commons-uncommons-only": "a.pack_common+a.pack_uncommon=a.pack_size"
  },
  "packComposition": {
    "planeswalker": "a.pack_planeswalkers>0",
    "nonbasic-land": "a.pack_nonbasic_lands>0",
    "creature-heavy": "3*a.pack_creatures>=2*a.pack_size",
    "noncreature-heavy": "3*(a.pack_size-a.pack_creatures)>=2*a.pack_size"
  },
  "pickPosition": {
    "p1p1": "i.pick_number=1",
    "p1p2": "i.pick_number=2",
    "p1p3": "i.pick_number=3",
    "p1p4": "i.pick_number=4",
    "p1p5": "i.pick_number=5",
    "p1p6": "i.pick_number=6",
    "p1p7": "i.pick_number=7",
    "p1p8": "i.pick_number=8",
    "p1p9": "i.pick_number=9",
    "p1p10": "i.pick_number=10",
    "p1p11": "i.pick_number=11",
    "early": "i.pick_number BETWEEN 1 AND 3",
    "middle": "i.pick_number BETWEEN 4 AND 6",
    "late": "i.pick_number>=7"
  },
  "difficulty": {
    "easy": "i.band='easy'",
    "medium": "i.band='medium'",
    "hard": "i.band='hard'",
    "medium-split": "i.band='medium' AND r.rating BETWEEN 50 AND 64",
    "medium-normal": "i.band='medium' AND r.rating BETWEEN 65 AND 79"
  },
  "split": {
    "two-way": "f.credible_count=2",
    "three-way": "f.credible_count=3"
  },
  "modelAgreement": {
    "agree": "r.target_support_ratio=1",
    "disagree": "r.target_support_ratio<0.2"
  },
  "trophyLand": {
    "land": "f.trophy_is_land"
  },
  "priorRarity": {
    "rare": "a.prior_rare>0",
    "mythic": "a.prior_mythic>0"
  },
  "priorFirstRarity": {
    "common": "a.first_rarity='common'",
    "rare-or-mythic": "a.first_rarity IN ('rare','mythic')"
  },
  "priorComposition": {
    "creature-heavy": "a.prior_size>0 AND 3*a.prior_creatures>=2*a.prior_size",
    "no-creatures": "a.prior_size>0 AND a.prior_creatures=0"
  }
};
const scalar={
  "trophyRarity": {
    "column": "a.trophy_rarity",
    "values": [
      "common",
      "uncommon",
      "rare",
      "mythic"
    ]
  },
  "trophyTypes": {
    "column": "a.trophy_types",
    "array": true,
    "values": [
      "Creature",
      "Instant",
      "Sorcery",
      "Artifact",
      "Enchantment",
      "Land",
      "Planeswalker"
    ]
  },
  "premierRecord": {
    "column": "a.premier_record",
    "values": [
      "7-0",
      "7-1",
      "7-2"
    ]
  },
  "packCardNames": {
    "column": "a.pack_names",
    "array": true,
    "names": true
  },
  "trophyCardNames": {
    "column": "a.trophy_name",
    "names": true
  },
  "priorCardNames": {
    "column": "a.prior_names",
    "array": true,
    "names": true
  }
};
function badFilter(message="Choose valid practice filters."){return Object.assign(Error(message),{status:400});}
export function normalizeFilteredPracticeFilters(raw,{difficultyVersion=V7_VERSION}={}){
  if(raw===undefined)return {};
  if(!raw||typeof raw!=="object"||Array.isArray(raw))throw badFilter();
  const result={};
  for(const key of Object.keys(raw).sort()){
    if(!Object.hasOwn(fixed,key)&&!Object.hasOwn(scalar,key))throw badFilter("This practice filter is not available.");
    const values=raw[key],rule=scalar[key];
    if(!Array.isArray(values)||values.length>32||values.some(value=>typeof value!=="string"||!value.length||value.length>256||/[\x00-\x1f\x7f]/.test(value)||value.trim()!==value))throw badFilter();
    const options=Object.hasOwn(fixed,key)?Object.keys(fixed[key]):rule.values;
    if(options&&values.some(value=>!options.includes(value)))throw badFilter();
    if(key==="difficulty"&&difficultyVersion!==V7_VERSION&&values.some(v=>v.startsWith("medium-")))throw badFilter("This corpus does not support split medium difficulty.");
    if(values.length)result[key]=[...new Set(values)].sort();
  }
  return result;
}
export function compileFilteredPracticePredicate(raw,params=[],options={}){
  const filters=normalizeFilteredPracticeFilters(raw,options),conditions=[];
  for(const [key,values] of Object.entries(filters)){
    if(Object.hasOwn(fixed,key)){
      conditions.push("("+values.map(v=>"("+fixed[key][v]+")").join(" OR ")+")");
    }else{
      const rule=scalar[key];
      params.push(JSON.stringify(values));
      const array="ARRAY(SELECT jsonb_array_elements_text($"+params.length+"::jsonb))";
      conditions.push(rule.array?rule.column+" && "+array:rule.column+" = ANY("+array+")");
    }
  }
  return {filters,sql:conditions.length?conditions.map(c=>"("+c+")").join(" AND "):"TRUE",params};
}
export function createFilteredPracticeInventory(query,{snapshotId,difficultyVersion,setIds,filters}){
  if(!/^[1-9][0-9]*$/.test(String(snapshotId))||typeof difficultyVersion!=="string"||!Array.isArray(setIds)||!setIds.length||setIds.some(s=>typeof s!=="string"||!/^[-a-z0-9]{2,40}$/.test(s)))throw Error("Invalid filtered inventory scope.");
  const params=[String(snapshotId),JSON.stringify([...new Set(setIds)].sort()),difficultyVersion,ATTRIBUTE_VERSION,"stakes-v1"];
  const predicate=compileFilteredPracticePredicate(filters,params,{difficultyVersion});
  if(!Object.keys(predicate.filters).length)throw Error("Sets-only practice must use the existing selector.");
  const from=`FROM draft_run_serving_inventory i
    LEFT JOIN draft_run_puzzle_filter_attributes a ON a.puzzle_id=i.puzzle_id AND a.attribute_version=$4
    LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id AND r.difficulty_version=$3
    LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id AND f.feature_version=$5`;
  const base=`i.snapshot_id=$1::bigint AND i.set_id=ANY(ARRAY(SELECT jsonb_array_elements_text($2::jsonb)))
    AND i.pick_number BETWEEN 1 AND CASE WHEN i.set_id='powered-cube' THEN 11 ELSE 10 END`;
  const asCount=value=>{
    const n=Number(value);
    if(value==null||!Number.isSafeInteger(n)||n<0)throw Error("Invalid filtered inventory response.");
    return n;
  };
  function scopeWhere(scope={}){
    const bindings=[...params],extra=[];
    for(const [field,column] of [["excludedSources","i.source_draft_hash"],["excludedPuzzleIds","i.puzzle_id"]]){
      const values=scope[field]||[];
      if(!Array.isArray(values)||values.some(v=>typeof v!=="string"))throw Error("Invalid exclusion scope.");
      if(values.length){bindings.push(JSON.stringify([...new Set(values)]));extra.push(column+" <> ALL(ARRAY(SELECT jsonb_array_elements_text($"+bindings.length+"::jsonb)))");}
    }
    return {bindings,where:[base,...extra].join(" AND ")};
  }
  async function counts(scope={}){
    const {bindings,where}=scopeWhere(scope),sql=predicate.sql;
    const row=(await query(`SELECT count(*) FILTER(WHERE (${sql}) IS TRUE)::text AS picks,
       count(DISTINCT i.source_draft_hash) FILTER(WHERE (${sql}) IS TRUE)::text AS drafts,
       count(*) FILTER(WHERE (${sql}) IS NULL)::text AS unknown_picks,
       count(*) FILTER(WHERE a.puzzle_id IS NULL OR r.puzzle_id IS NULL)::text AS unscored
       ${from} WHERE ${where}`,bindings)).rows[0];
    if(asCount(row?.unscored)>0)throw Object.assign(Error("Filtered practice is refreshing. Please retry shortly."),{status:503});
    return {matchingPicks:asCount(row.picks),matchingDrafts:asCount(row.drafts),unknownPicks:asCount(row.unknown_picks)};
  }
  return {
    filters:predicate.filters,counts,
    countSources:async scope=>(await counts(scope)).matchingDrafts,
    countPuzzles:async scope=>{
      const {bindings,where}=scopeWhere(scope);
      const row=(await query(`SELECT count(*)::text AS n ${from} WHERE ${where} AND (${predicate.sql}) IS TRUE`,bindings)).rows[0];
      return asCount(row?.n);
    },
    puzzleAt:async(scope,offset)=>{
      if(!Number.isSafeInteger(offset)||offset<0)throw Error("Invalid puzzle offset.");
      const {bindings,where}=scopeWhere(scope);bindings.push(offset);
      return (await query(`SELECT i.puzzle_id,i.source_draft_hash ${from} WHERE ${where} AND (${predicate.sql}) IS TRUE
        ORDER BY i.puzzle_id COLLATE "C" OFFSET $${bindings.length}::bigint LIMIT 1`,bindings)).rows[0]||null;
    }
  };
}
