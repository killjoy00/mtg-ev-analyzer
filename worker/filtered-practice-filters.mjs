import {maxRunPick} from '../draft-run-policy.mjs';
import {slotPredicate} from '../draft-run-difficulty.mjs';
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
    "medium-split": slotPredicate(V7_VERSION,"medium-split"),
    "medium-normal": slotPredicate(V7_VERSION,"medium-normal")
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
    const distinct=[...new Set(values)].sort();
    if(['packRarity','pickPosition'].includes(key)&&distinct.length>1)throw badFilter('Choose one option for this filter.');
    if(distinct.length)result[key]=distinct;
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
      const condition=rule.array?rule.column+" && "+array:rule.column+" = ANY("+array+")";
      conditions.push(key==="premierRecord"?"(a.source_event_type='PremierDraft' AND "+condition+")":condition);
    }
  }
  return {filters,sql:conditions.length?conditions.map(c=>"("+c+")").join(" AND "):"TRUE",params};
}
// Both counts and sampling use this exact protected scope. Derive the
// calendar day in PostgreSQL, not from a request or a potentially stale client.
// Whole source drafts are excluded: a later pick can reveal an earlier pick.
// The API must still check protected sources/revision at session write and
// access time; a not-yet-built future Daily cannot be predicted by this query.
export const FILTERED_DAILY_PROTECTION_SQL = "SELECT DISTINCT j.puzzle_id,p.source_draft_hash FROM draft_run_schedules s CROSS JOIN LATERAL jsonb_array_elements_text(s.puzzle_ids) j(puzzle_id) LEFT JOIN draft_run_verified_puzzles p ON p.puzzle_id=j.puzzle_id WHERE s.day >= (statement_timestamp() AT TIME ZONE 'America/Los_Angeles')::date";
const unavailable=()=>Object.assign(Error("Filtered Practice is refreshing. Please try again."),{status:503});
const asCount=value=>{
  const n=Number(value);
  if(value==null||!Number.isSafeInteger(n)||n<0)throw unavailable();
  return n;
};
const stringList=(values,limit=4096)=>{
  if(!Array.isArray(values)||values.length>limit||values.some(v=>typeof v!=="string"||!v.length||v.length>256))throw Error("Invalid exclusion scope.");
  return [...new Set(values)];
};
export function createFilteredPracticeInventory(query,{snapshotId,snapshotRevision,difficultyVersion,setIds,filters}){
  if(!/^[1-9][0-9]*$/.test(String(snapshotId))||!/^[0-9]+$/.test(String(snapshotRevision))||typeof difficultyVersion!=="string"||!Array.isArray(setIds)||!setIds.length||setIds.some(s=>typeof s!=="string"||!/^[-a-z0-9]{2,40}$/.test(s)))throw Error("Invalid filtered inventory scope.");
  // The server resolves live sets and the snapshot; callers never pass these
  // identifiers straight through from the client. Empty client sets means all
  // eligible sets for the chosen format, not an empty SQL scope.
  const params=[String(snapshotId),JSON.stringify([...new Set(setIds)].sort()),difficultyVersion,ATTRIBUTE_VERSION,"stakes-v1",String(snapshotRevision),maxRunPick("mixed"),maxRunPick("powered-cube")];
  const predicate=compileFilteredPracticePredicate(filters,params,{difficultyVersion});
  if(!Object.keys(predicate.filters).length)throw Error("Sets-only practice must use the existing selector.");
  const from="FROM draft_run_serving_inventory i "+
    "LEFT JOIN draft_run_puzzle_filter_attributes a ON a.puzzle_id=i.puzzle_id AND a.attribute_version=$4 "+
    "LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id AND r.difficulty_version=$3 "+
    "LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id AND f.feature_version=$5";
  const base="i.snapshot_id=$1::bigint AND i.set_id=ANY(ARRAY(SELECT jsonb_array_elements_text($2::jsonb))) "+
    "AND i.pick_number BETWEEN 1 AND CASE WHEN i.set_id='powered-cube' THEN $8::int ELSE $7::int END "+
    "AND NOT EXISTS(SELECT 1 FROM protected x WHERE x.puzzle_id=i.puzzle_id) "+
    "AND NOT EXISTS(SELECT 1 FROM protected x WHERE x.source_draft_hash=i.source_draft_hash)";
  function buildScope(scope={}){
    const bindings=[...params],extra=[];
    for(const [field,column] of [["excludedSources","i.source_draft_hash"],["excludedPuzzleIds","i.puzzle_id"]]){
      const values=stringList(scope[field]??[]);
      if(values.length){bindings.push(JSON.stringify(values));extra.push(column+" <> ALL(ARRAY(SELECT jsonb_array_elements_text($"+bindings.length+"::jsonb)))");}
    }
    const where=[base,...extra].join(" AND ");
    // Temporary completeness guard until the publication marker is wired.
    // Do not drop it before the consolidated attribute readiness gate exists.
    const sql="WITH guard AS (SELECT EXISTS(SELECT 1 FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision WHERE s.id=$1::bigint AND s.revision=$6::bigint AND s.difficulty_version=$3) AS ok), "+
      "protected AS MATERIALIZED ("+FILTERED_DAILY_PROTECTION_SQL+"), "+
      "scoped AS MATERIALIZED (SELECT i.puzzle_id,i.source_draft_hash,("+predicate.sql+") AS matches, "+
      "(a.puzzle_id IS NULL OR r.puzzle_id IS NULL OR f.puzzle_id IS NULL) AS unscored "+from+" CROSS JOIN guard WHERE guard.ok AND "+where+"), "+
      "summary AS (SELECT count(*) FILTER(WHERE matches IS TRUE)::text AS picks,count(DISTINCT source_draft_hash) FILTER(WHERE matches IS TRUE)::text AS drafts,count(*) FILTER(WHERE matches IS NULL)::text AS unknown_picks,count(*) FILTER(WHERE unscored)::text AS unscored FROM scoped)";
    return {sql,bindings};
  }
  function decode(row){
    if(row?.ok!==true&&row?.ok!=="t")throw unavailable();
    if(asCount(row.unscored)!==0)throw unavailable();
    return {matchingPicks:asCount(row.picks),matchingDrafts:asCount(row.drafts),unknownPicks:asCount(row.unknown_picks)};
  }
  async function counts(scope={}){
    const {sql,bindings}=buildScope(scope);
    return decode((await query(sql+" SELECT summary.*,guard.ok FROM summary CROSS JOIN guard",bindings)).rows[0]);
  }
  async function sample(seed,{size=8,excludedSources=[],excludedPuzzleIds=[],recentPuzzleIds=[]}={}){
    if(typeof seed!=="string"||!seed.length||seed.length>256||!Number.isInteger(size)||size<1||size>8)throw Error("Invalid filtered draw.");
    const {sql,bindings}=buildScope({excludedSources,excludedPuzzleIds});
    bindings.push(seed,JSON.stringify(stringList(recentPuzzleIds)),size);
    const seedParam="$"+(bindings.length-2),recentParam="$"+(bindings.length-1),limitParam="$"+bindings.length;
    // A random ordering of individual puzzles, not of drafts, retains the
    // intended opportunity-weighted draw. Fresh candidates precede repeats
    // within each draft AND across drafts. A second hash shuffles run order.
    const drawSql=", keyed AS (SELECT puzzle_id,source_draft_hash,puzzle_id=ANY(ARRAY(SELECT jsonb_array_elements_text("+recentParam+"::jsonb))) AS recent,hashtextextended(puzzle_id,hashtextextended("+seedParam+"::text,0)) AS ticket FROM scoped WHERE matches IS TRUE), "+
      "one_per_source AS (SELECT DISTINCT ON (source_draft_hash) puzzle_id,source_draft_hash,recent,ticket FROM keyed ORDER BY source_draft_hash,recent,ticket,puzzle_id COLLATE \"C\"), "+
      "chosen AS (SELECT puzzle_id,source_draft_hash FROM one_per_source ORDER BY recent,ticket,puzzle_id COLLATE \"C\" LIMIT "+limitParam+"::int), "+
      "result AS (SELECT coalesce(jsonb_agg(jsonb_build_object('puzzle_id',puzzle_id,'source_draft_hash',source_draft_hash) ORDER BY hashtextextended(puzzle_id,hashtextextended("+seedParam+"::text,1)),puzzle_id COLLATE \"C\"),'[]'::jsonb) AS selected FROM chosen) "+
      "SELECT summary.*,guard.ok,result.selected FROM summary CROSS JOIN guard CROSS JOIN result";
    const row=(await query(sql+drawSql,bindings)).rows[0];
    const counts=decode(row),selected=typeof row.selected==="string"?JSON.parse(row.selected):row.selected;
    if(!Array.isArray(selected))throw unavailable();
    return {...counts,selected};
  }
  return {filters:predicate.filters,counts,sample};
}
