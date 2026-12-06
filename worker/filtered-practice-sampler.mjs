// One DB call for exact counts and a seeded, source-distinct draw. The
// adapter owns the immutable snapshot scope, filters and Daily exclusions.
export async function sampleFilteredPractice(inventory,seed,{size=8,excludedSources=[],excludedPuzzleIds=[],recentPuzzleIds=[]}={}){
  if(!Number.isInteger(size)||size<1||size>8)throw Error('Invalid filtered sample size.');
  if(typeof seed!=='string'||!seed.length||seed.length>256)throw Error('Invalid filtered sample seed.');
  const unavailable=()=>Object.assign(Error('Practice picks changed. Try again.'),{status:503});
  const result=await inventory.sample(seed,{size,excludedSources,excludedPuzzleIds,recentPuzzleIds});
  if(!Number.isSafeInteger(result?.matchingDrafts)||result.matchingDrafts<0||!Number.isSafeInteger(result?.matchingPicks)||result.matchingPicks<result.matchingDrafts)throw unavailable();
  if(result.matchingDrafts<size)throw Object.assign(Error('Not enough matching picks from different drafts. Choose fewer filters.'),{status:409,matchingDrafts:result.matchingDrafts});
  if(!Array.isArray(result.selected)||result.selected.length!==size)throw unavailable();
  const sources=new Set(excludedSources),puzzles=new Set(excludedPuzzleIds);
  const picked=[];
  for(const row of result.selected){
    if(typeof row?.puzzle_id!=='string'||!row.puzzle_id||typeof row?.source_draft_hash!=='string'||!row.source_draft_hash||sources.has(row.source_draft_hash)||puzzles.has(row.puzzle_id))throw unavailable();
    sources.add(row.source_draft_hash);puzzles.add(row.puzzle_id);
    picked.push({puzzle_id:row.puzzle_id,source_draft_hash:row.source_draft_hash});
  }
  return picked;
}
