import {FILTER_THRESHOLDS} from './filtered-practice-details.mjs';
import {normalizePracticeFilters} from '../practice-filter-catalog.mjs';
import {maxRunPick} from '../draft-run-policy.mjs';
import {slotPredicate} from '../draft-run-difficulty.mjs';
// Private filtered-Practice query contract. Fixed predicates are allowlisted;
// card names and all runtime inputs are bound parameters. SQL NULL never matches
// a filter unless another explicitly chosen OR alternative matches.
export const FILTERED_PRACTICE_ATTRIBUTE_VERSION="filtered-practice-facts-v2";
const ATTRIBUTE_VERSION=FILTERED_PRACTICE_ATTRIBUTE_VERSION;
const V7_VERSION="gameplay-risk-v1";
const fixed={
  ...{
  "packColorComposition": {
    "has-multicolor": "a.pack_multicolor>=1",
    "multiple-multicolor": "a.pack_multicolor>=2",
    "colorless": "a.pack_colorless>=1"
  },
  "packConcentratedColors": {
    "W": "(a.pack_concentrated_colors::int & 1)<>0",
    "U": "(a.pack_concentrated_colors::int & 2)<>0",
    "B": "(a.pack_concentrated_colors::int & 4)<>0",
    "R": "(a.pack_concentrated_colors::int & 8)<>0",
    "G": "(a.pack_concentrated_colors::int & 16)<>0"
  },
  "packManaCurve": {
    "cheap-heavy": `a.pack_cheap_spells>=${FILTER_THRESHOLDS.manySpells} AND ${FILTER_THRESHOLDS.cheapShareDenominator}*a.pack_cheap_spells>=a.pack_nonland_spells`,
    "expensive-heavy": `a.pack_expensive_spells>=${FILTER_THRESHOLDS.manySpells} AND ${FILTER_THRESHOLDS.expensiveShareDenominator}*a.pack_expensive_spells>=a.pack_nonland_spells`
  },
  "packStrengthQuintile": {
    "1": "pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4)=1",
    "2": "pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4)=2",
    "3": "pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4)=3",
    "4": "pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4)=4",
    "5": "pack1_filter_strength_quintile(a.pack_top3_strength,c.cohort_size,c.cutoff_1,c.cutoff_2,c.cutoff_3,c.cutoff_4)=5"
  },
  "packStrengthTraits": {
    "no-strong": "a.pack_strong_count=0",
    "one-exceptional": "a.pack_exceptional_count=1",
    "multiple-exceptional": "a.pack_exceptional_count>=2",
    "deep": `a.pack_strong_count>=${FILTER_THRESHOLDS.deepStrong}`,
    "strong-common": "a.pack_strong_common",
    "weak-rare-strong-common": "a.pack_weak_rare_strong_common"
  },
  "trophyColors": {
    "W": "(a.trophy_colors::int & 1)<>0",
    "U": "(a.trophy_colors::int & 2)<>0",
    "B": "(a.trophy_colors::int & 4)<>0",
    "R": "(a.trophy_colors::int & 8)<>0",
    "G": "(a.trophy_colors::int & 16)<>0",
    "multicolor": "bit_count((a.trophy_colors)::int::bit(5))>=2",
    "colorless": "a.trophy_colors=0"
  },
  "trophyManaValue": {
    "0-2": "a.trophy_mana_value BETWEEN 0 AND 2",
    "3-4": "a.trophy_mana_value BETWEEN 3 AND 4",
    "5-plus": "a.trophy_mana_value>=5"
  },
  "trophyStrength": {
    "strongest": "a.trophy_strongest",
    "passed-stronger": "a.trophy_passed_stronger"
  },
  "trophyColorFit": {
    "off-color": "f.trophy_off_colour"
  },
  "priorColors": {
    "W": "(a.prior_colors::int & 1)<>0",
    "U": "(a.prior_colors::int & 2)<>0",
    "B": "(a.prior_colors::int & 4)<>0",
    "R": "(a.prior_colors::int & 8)<>0",
    "G": "(a.prior_colors::int & 16)<>0"
  },
  "priorColorPairs": {
    "WU": "(a.prior_colors::int & 3)=3",
    "WB": "(a.prior_colors::int & 5)=5",
    "WR": "(a.prior_colors::int & 9)=9",
    "WG": "(a.prior_colors::int & 17)=17",
    "UB": "(a.prior_colors::int & 6)=6",
    "UR": "(a.prior_colors::int & 10)=10",
    "UG": "(a.prior_colors::int & 18)=18",
    "BR": "(a.prior_colors::int & 12)=12",
    "BG": "(a.prior_colors::int & 20)=20",
    "RG": "(a.prior_colors::int & 24)=24"
  },
  "priorMulticolor": {
    "multicolor": "a.prior_multicolor"
  },
  "priorMana": {
    "cheap-creature": "a.prior_cheap_creature",
    "expensive-spell": "a.prior_expensive_spell"
  },
  "priorFirstStrength": {
    "exceptional": "a.first_exceptional"
  },
  "priorColorCount": {
    "one": "bit_count((a.prior_colors)::int::bit(5))=1",
    "two": "bit_count((a.prior_colors)::int::bit(5))=2",
    "three-plus": "bit_count((a.prior_colors)::int::bit(5))>=3"
  },
  "deckMainColors": {
    "WU": "d.main_colors=3",
    "WB": "d.main_colors=5",
    "WR": "d.main_colors=9",
    "WG": "d.main_colors=17",
    "UB": "d.main_colors=6",
    "UR": "d.main_colors=10",
    "UG": "d.main_colors=18",
    "BR": "d.main_colors=12",
    "BG": "d.main_colors=20",
    "RG": "d.main_colors=24"
  },
  "deckColorCount": {
    "mono": "bit_count(((d.main_colors::int | d.splash_colors::int))::int::bit(5))=1",
    "three-plus": "bit_count(((d.main_colors::int | d.splash_colors::int))::int::bit(5))>=3"
  }
},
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
    "land": "'Land'=ANY(a.trophy_types)"
  },
  "priorRarity": {
    "rare": "a.prior_rare>0",
    "mythic": "a.prior_mythic>0"
  },
  "priorFirstRarity": {
    "common": "a.prior_size>0 AND a.first_rarity='common'",
    "rare-or-mythic": "a.prior_size>0 AND a.first_rarity IN ('rare','mythic')"
  },
  "priorComposition": {
    "creature-heavy": "a.prior_size>0 AND 3*a.prior_creatures>=2*a.prior_size",
    "no-creatures": "a.prior_size>0 AND a.prior_creatures=0"
  }
};
const scalar={
  "packCreatureTypes": {"column":"a.pack_creature_types","array":true,"names":true},
  "deckCardNames": {"column":"d.deck_names","array":true,"names":true},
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
export function normalizeFilteredPracticeFilters(raw,options={}){
  const filters=normalizePracticeFilters(raw,options);
  // A valid shared contract is not yet proof of backend support. Reject an
  // unimplemented criterion; never silently treat it as unrestricted.
  for(const key of Object.keys(filters))if(!Object.hasOwn(fixed,key)&&!Object.hasOwn(scalar,key))throw badFilter("This practice filter is not available.");
  return filters;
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
  // Validated set IDs require no array quoting. Give PostgreSQL an actual
  // typed array instead of an SRF with a generic 100-row estimate.
  const setArray="{"+[...new Set(setIds)].sort().join(",")+"}";
  const params=[String(snapshotId),setArray,difficultyVersion,ATTRIBUTE_VERSION,"stakes-v1",String(snapshotRevision),maxRunPick("mixed"),maxRunPick("powered-cube")];
  const predicate=compileFilteredPracticePredicate(filters,params,{difficultyVersion});
  if(!Object.keys(predicate.filters).length)throw Error("Sets-only practice must use the existing selector.");
  const from="FROM eligible i "+
    "LEFT JOIN draft_run_filtered_practice_facts a ON a.puzzle_id=i.puzzle_id COLLATE \"default\" AND a.attribute_version=$4 "+
    "LEFT JOIN draft_run_puzzle_ratings r ON r.puzzle_id=i.puzzle_id COLLATE \"default\" AND r.difficulty_version=$3 "+
    "LEFT JOIN draft_run_puzzle_selection_features f ON f.puzzle_id=i.puzzle_id COLLATE \"default\" AND f.feature_version=$5"+
    (Object.keys(predicate.filters).some(k=>k.startsWith("deck"))?" LEFT JOIN draft_run_filtered_practice_decks d ON d.set_id=i.set_id AND d.source_draft_hash=i.source_draft_hash AND d.source_event_type=a.source_event_type AND d.attribute_version=$4":"")+
    (Object.hasOwn(predicate.filters,"packStrengthQuintile")?" LEFT JOIN draft_run_filtered_practice_cutoffs c ON c.snapshot_id=i.snapshot_id AND c.set_id=i.set_id AND c.source_event_type=a.source_event_type AND c.pick_number=i.pick_number AND c.attribute_version=$4 AND c.strength_sha256=a.strength_sha256":"");
  const base="i.snapshot_id=$1::bigint AND i.set_id=ANY($2::text[]) "+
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
    // Publication validates all facts and writes one readiness row per set.
    // Writers invalidate markers; the guard checks the current revision and
    // all selected set markers without rescanning the corpus.
    const sql="WITH guard AS (SELECT EXISTS(SELECT 1 FROM draft_run_serving_snapshots s JOIN draft_run_serving_revision v ON v.singleton AND v.revision=s.revision WHERE s.id=$1::bigint AND s.revision=$6::bigint AND s.difficulty_version=$3) AND NOT EXISTS(SELECT 1 FROM unnest($2::text[]) wanted(set_id) WHERE NOT EXISTS(SELECT 1 FROM draft_run_filtered_practice_ready ready WHERE ready.snapshot_id=$1::bigint AND ready.set_id=wanted.set_id AND ready.attribute_version=$4 AND ready.revision=$6::bigint)) AS ok), "+
      "protected AS MATERIALIZED ("+FILTERED_DAILY_PROTECTION_SQL+"), "+
      // Materialize only eligible IDs before touching the large rating/feature tables.
      "eligible AS MATERIALIZED (SELECT i.snapshot_id,i.puzzle_id,i.source_draft_hash,i.set_id,i.pick_number,i.band FROM draft_run_serving_inventory i CROSS JOIN guard WHERE guard.ok AND "+where+"), "+
      "scoped AS MATERIALIZED (SELECT i.puzzle_id,i.source_draft_hash,("+predicate.sql+") AS matches, FALSE AS unscored "+from+"), "+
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
