// Validates a seeded, source-distinct draw from the filtered inventory. The
// adapter owns the immutable snapshot scope, filters and Daily exclusions.
export const NOT_ENOUGH_PICKS_MESSAGE='Not enough picks match these filters. Try removing a filter or choosing more sets.';
export async function sampleFilteredPractice(inventory,seed,{size=8,excludedSources=[],excludedPuzzleIds=[],recentPuzzleIds=[],ratingBounds=null}={}){
  if(!Number.isInteger(size)||size<1||size>8)throw Error('Invalid filtered sample size.');
  if(typeof seed!=='string'||!seed.length||seed.length>256)throw Error('Invalid filtered sample seed.');
  const unavailable=()=>Object.assign(Error('Filters are updating. Clear filters to practice these sets now.'),{status:503,retryAfter:5});
  const result=await inventory.sample(seed,{size,excludedSources,excludedPuzzleIds,recentPuzzleIds,...(ratingBounds?{ratingBounds}:{})});
  if(!Array.isArray(result?.selected)||result.selected.length>size)throw unavailable();
  if(result.selected.length<size)throw Object.assign(Error(NOT_ENOUGH_PICKS_MESSAGE),{status:409});
  const sources=new Set(excludedSources),puzzles=new Set(excludedPuzzleIds);
  const picked=[];
  for(const row of result.selected){
    if(typeof row?.puzzle_id!=='string'||!row.puzzle_id||typeof row?.source_draft_hash!=='string'||!row.source_draft_hash||sources.has(row.source_draft_hash)||puzzles.has(row.puzzle_id))throw unavailable();
    sources.add(row.source_draft_hash);puzzles.add(row.puzzle_id);
    picked.push({puzzle_id:row.puzzle_id,source_draft_hash:row.source_draft_hash});
  }
  return picked;
}
