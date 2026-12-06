// Filtered Practice selection core (#1992). No SQL or payload scans here.
// The inventory adapter MUST bind one immutable serving revision and the same
// eligibility + filter predicate for all three methods. countSources counts
// distinct source drafts; countPuzzles counts distinct puzzle IDs; puzzleAt
// returns a zero-based offset in a stable C-collated puzzle_id order, with
// identical exclusion semantics. Revision checks and session writes belong
// to the caller. Only the caller supplies the repository's seeded PRNG.
//
// Sequential draws are uniform over eligible puzzles after source exclusions,
// not uniform over drafts. A fresh puzzle always wins preference over a repeat;
// after all fresh sources are exhausted, repeats fill only the remaining slots.
// For a reroll, use size:1 and exclude all sources already seen in that run.
export async function sampleFilteredPractice(inventory, random, {size=8, excludedSources=[], excludedPuzzleIds=[], recentPuzzleIds=[]}={}) {
  if(!Number.isInteger(size)||size<1||size>8)throw Error('Invalid filtered sample size.');
  const sources=new Set(excludedSources),puzzles=new Set(excludedPuzzleIds),recent=new Set(recentPuzzleIds);
  const scope=avoidRecent=>({
    excludedSources:[...sources],
    excludedPuzzleIds:[...new Set([...puzzles,...(avoidRecent?recent:[])])],
  });
  const count=value=>{
    const n=Number(value);
    if(value==null||!Number.isSafeInteger(n)||n<0)throw Error('Invalid filtered inventory count.');
    return n;
  };
  const draw=n=>{
    const ticket=random();
    if(!Number.isFinite(ticket)||ticket<0||ticket>=1)throw Error('Invalid random draw.');
    return Math.floor(ticket*n);
  };
  const unavailable=()=>Object.assign(Error('Practice picks changed. Try again.'),{status:503});
  const available=count(await inventory.countSources(scope(false)));
  if(available<size)throw Object.assign(Error('Not enough matching picks from different drafts. Choose fewer filters.'),{status:409,matchingDrafts:available});
  const result=[];
  let avoidRecent=recent.size>0;
  for(let round=0;round<size;round++){
    let current=scope(avoidRecent),n=count(await inventory.countPuzzles(current));
    if(!n&&avoidRecent){
      avoidRecent=false;
      current=scope(false);
      n=count(await inventory.countPuzzles(current));
    }
    if(!n)throw unavailable();
    const row=await inventory.puzzleAt(current,draw(n));
    if(typeof row?.puzzle_id!=='string'||!row.puzzle_id||typeof row?.source_draft_hash!=='string'||!row.source_draft_hash||
       current.excludedSources.includes(row.source_draft_hash)||current.excludedPuzzleIds.includes(row.puzzle_id))throw unavailable();
    result.push(row);
    sources.add(row.source_draft_hash);
    puzzles.add(row.puzzle_id);
  }
  // Fresh picks are preferred at selection time, not placed earlier in the run.
  for(let i=result.length-1;i>0;i--){
    const j=draw(i+1);
    [result[i],result[j]]=[result[j],result[i]];
  }
  return result;
}
