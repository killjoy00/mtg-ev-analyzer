import {publicCardDisplay,cardDisplayName} from './card-metadata.mjs';
import modelVersions from './model-versions.json' with {type:'json'};
import {meetsServingQuality} from './serving-quality.mjs';
import {DRAFT_RUN_MAP_B_TAU,mapBAward} from './map-b.mjs';
import {DAILY_SELECTION_VERSION,dailySetPlan,liveRegularSets} from './daily-selection.mjs';
import { rankCandidates } from './scoring.mjs';
import { seededRandom } from './gameplay.mjs';
import { sortPackByRarity } from './replay-data.mjs';
import {rateDraftRunPuzzle,difficultySlot,SLOT_FALLBACKS,SUPPORT_RATIO_DIFFICULTY_VERSION,LEGACY_DIFFICULTY_VERSION,MAX_REROLL_RATING_DELTA,supportsDifficultyVersion} from './draft-run-difficulty.mjs';
import {DRAFT_RUN_SELECTION_VERSION,PREVIOUS_SELECTION_VERSION,DRAFT_RUN_LENGTH,isEightPickVersion,earlyRoundsForSelection,eligibleRunPuzzle,regularRunSet,chooseRunSet,runDifficultyBands,dailyRequiredSets,releasedRunSets,requiredSetRounds} from './draft-run-policy.mjs';
import {gameDateKey} from './game-date.mjs';
import {trophyDrafterFacts} from './draft-run-feedback.mjs?v=1';
import {approvedTraditionalSource,modelVersionForComponent,supportedComponent,V7_COMPONENT_CARRY} from './corpus-components.mjs';

const EPSILON = 1e-9;
export const DRAFT_RUN_SCORING_VERSION = 'trophy-consensus-v4';
// Hashed into every puzzle id, so a bump publishes a parallel corpus rather
// than editing the old one: existing rows stay resolvable, in-flight sessions
// and old challenges keep working, and recorded scores are untouched.
// scripts/set_policy.py reads this value rather than copying it, and a test
// refuses any stale literal elsewhere - a half-landed bump is what lets the
// importer reuse old payloads under a new label and ship two models as one.
export const DRAFT_RUN_CORPUS_VERSION = 'elite-trophy-colour-stage-v11';
export const V5_CORPUS_VERSION = modelVersions.v5.corpus_version;
export const V5_CONTEXT_MODEL_VERSION = 'strong-player-colour-stage-v5';
export const V6_CORPUS_VERSION = modelVersions.v6.corpus_version;
export const V6_CONTEXT_MODEL_VERSION = 'strong-player-colour-stage-v6';
export const V7_CORPUS_VERSION = modelVersions.v7.corpus_version;
export const V7_CONTEXT_MODEL_VERSION = modelVersions.v7.model_version;
// Pooled validation fitted 2.0 for the old pair model and 1.75 for the
// colour-stage model. Display calibration follows the puzzle's pinned model.
// v7 (J) is close to calibrated and displays its plain probabilities, exponent
// 1.0: owner decision 2026-12-04 (research/POOL-AWARE-V7-SERVING-RULES.md,
// section 4). Its names keep "-colour-stage-", so they are matched first.
export const V7_DISPLAY_CORPORA=Object.freeze([V7_CORPUS_VERSION,...Object.values(V7_COMPONENT_CARRY)]);
export const V7_SUPPORT_SHARPENING=1;
export function supportSharpening(corpusVersion=DRAFT_RUN_CORPUS_VERSION) {
  if(V7_DISPLAY_CORPORA.includes(String(corpusVersion)))return V7_SUPPORT_SHARPENING;
  return supportedComponent(corpusVersion)||String(corpusVersion).includes('-colour-stage-') ? 1.75 : 2;
}
export const SUPPORT_SHARPENING = supportSharpening();
// Retained for callers expressing the equivalent inverse-display formula.
// Awards themselves use the raw ratio to avoid floating-point round trips.
export const SCORE_EXPONENT = 1 / SUPPORT_SHARPENING;
export const POWERED_CUBE_ENVIRONMENT = 'powered-cube';

export {DRAFT_RUN_LENGTH};
const PREVIOUS_PICK_WINDOWS = Object.freeze([
  [1, 1],
  [2, 2],
  [3, 3],
  [3, 5],
  [4, 6],
  [5, 7],
  [5, 8],
  [6, 9],
  [7, 10],
  [8, 11],
]);
// Cube's archive omits complete P1P1 packs. Keep true pick positions and show
// the actual inherited first pick instead of inventing an opening pack.
const PREVIOUS_CUBE_WINDOWS = Object.freeze([
  [2,2], [3,3], [4,4], [4,6], [5,7], [6,8], [6,9], [7,10], [8,11], [9,12],
]);
const TEN_PICK_WINDOWS = Object.freeze([[1,1],[2,2],[3,3],[4,5],[5,6],[6,7],[7,8],[8,9],[8,10],[8,10]]);
const HISTORICAL_EIGHT_WINDOWS = Object.freeze([[1,1],[2,2],[3,3],[4,5],[5,6],[6,8],[7,9],[8,10]]);
export const DRAFT_RUN_PICK_WINDOWS = Object.freeze(Array.from({length:8},(_,i)=>[i+1,i+1]));
export const CUBE_PICK_WINDOWS = Object.freeze(DRAFT_RUN_PICK_WINDOWS.map(([a,b])=>[a+1,b+1]));
// Some public archives begin at P1P2. A custom run drawn only from such sets
// asks two P1P2 decisions (distinct source drafts), then P1P3-P1P8.
export const P1P2_OPENING_PICK_WINDOWS = Object.freeze([[2,2],...DRAFT_RUN_PICK_WINDOWS.slice(1)]);
export function runPickWindows(environment='mixed',version=DRAFT_RUN_SELECTION_VERSION,openingPick=1) {
  if(version===PREVIOUS_SELECTION_VERSION)return environment===POWERED_CUBE_ENVIRONMENT?PREVIOUS_CUBE_WINDOWS:PREVIOUS_PICK_WINDOWS;
  if(openingPick===2&&version===DAILY_SELECTION_VERSION&&environment==='mixed')return P1P2_OPENING_PICK_WINDOWS;
  const windows=version===DAILY_SELECTION_VERSION||version==='eight-pick-player-v1'?DRAFT_RUN_PICK_WINDOWS:version==='eight-pick-v3'?HISTORICAL_EIGHT_WINDOWS:TEN_PICK_WINDOWS;
  return environment===POWERED_CUBE_ENVIRONMENT?windows.map(([a,b])=>[a+1,b+1]):windows;
}

export function draftRunEnvironment(value = 'mixed') {
  if (!['mixed', 'latest', POWERED_CUBE_ENVIRONMENT].includes(value)) throw new Error('Invalid Draft Run environment.');
  return value;
}

export function poolForEnvironment(pool, environment = 'mixed') {
  draftRunEnvironment(environment);
  return pool.filter(p => environment === POWERED_CUBE_ENVIRONMENT ? p.set_id === environment : p.set_id !== POWERED_CUBE_ENVIRONMENT);
}

export function draftRunConsensusCap() {
  // Pick depth is already an input to the contextual model. Penalizing an
  // equally supported alternative again just because it is late is arbitrary.
  return 95;
}

// Stored supports, raised to SUPPORT_SHARPENING and renormalised. This is what a
// player should be shown: normalising the raw values understates the consensus.
// Difficulty ratings deliberately stay on the raw stored values, because they
// are persisted per puzzle and a presentation change must not silently re-band
// the corpus.
export function calibratedSupports(candidates, exponent=SUPPORT_SHARPENING) {
  if(!Number.isFinite(exponent)||exponent<=0)throw Error('Invalid support calibration.');
  const raw = (candidates || []).map(c => Math.max(0, Number(c.model_probability || 0)));
  const sharpened = raw.map(value => value ** exponent);
  const total = sharpened.reduce((sum, value) => sum + value, 0);
  const share = total > EPSILON ? sharpened.map(v => v / total)
    : raw.map(() => 1 / Math.max(1, raw.length));
  return new Map((candidates || []).map((c, index) => [c.id, share[index]]));
}

export const DRAFT_RUN_SCORING_V3_LEGACY_PROFILE='trophy-consensus-v3-calibrated-v1';
export const DRAFT_RUN_SCORING_V3_LINEAR_PROFILE='trophy-consensus-v3-linear-v2';
// v7 (issue #1863, Map B). Stored model_probability values stay the model's
// plain probabilities; the award bends the leader ratio by a fixed exponent per
// environment so grades stay comparable with v6's. Not current until the v7
// corpus is activated: on any corpus outside DRAFT_RUN_MAP_B_CORPORA, v4 awards
// exactly what v3 linear does, so the bump can ship before the corpus switch.
export const DRAFT_RUN_SCORING_V4_PROFILE='trophy-consensus-v4';
export {DRAFT_RUN_MAP_B_TAU,mapBAward};
// Corpora whose stored values are J probabilities. Filled in when the v7
// corpus and component versions are named; frozen once anything is recorded.
// Only `node scripts/v7-corpus.mjs declare` writes this list, in the generated
// rollout commit that also makes the v7 corpus and serving policy current. It
// writes the v7 constants (V7_CORPUS_VERSION, V7_COMPONENT_CARRY), not literals.
// Empty until the owner approves the v7 release: v4 then equals v3 linear.
export const DRAFT_RUN_MAP_B_CORPORA=Object.freeze([V7_CORPUS_VERSION,...Object.values(V7_COMPONENT_CARRY)]);
export const DRAFT_RUN_REPLAY_SCORING_VERSIONS=Object.freeze([
  'trophy-consensus-v2',
  'trophy-consensus-v3',
  DRAFT_RUN_SCORING_V3_LEGACY_PROFILE,
  DRAFT_RUN_SCORING_V3_LINEAR_PROFILE,
  DRAFT_RUN_SCORING_V4_PROFILE,
]);

// Replay profiles are immutable compatibility code. Keep copies of the ranking,
// epsilon, support calibration, and corpus-calibration rules that produced the
// stored v2/v3 scores instead of depending on mutable current helpers.
const REPLAY_SCORING_EPSILON=1e-9;
function replayRankCandidates(candidates) {
  return [...(candidates||[])].sort((a,b)=>{
    const delta=Number(b.model_probability||0)-Number(a.model_probability||0);
    if(Math.abs(delta)>REPLAY_SCORING_EPSILON)return delta;
    return String(a.name).localeCompare(String(b.name));
  });
}
const REPLAY_COLOUR_STAGE_COMPONENTS=new Set([
  'traditional-premier-v3-v1',
  'traditional-premier-v3-phase2-v1',
  'traditional-cube-p2p7-v3-v1',
  'traditional-premier-v4-phase2-v1',
  'traditional-cube-p2p7-v4-v1',
  'traditional-premier-v5-phase2-v1',
  'traditional-cube-p2p7-v5-v1',
  // Same v5 colour-stage model as the regular v5 component, restricted to P1P1-P1P6.
  'traditional-premier-v5-p1p6-v1',
  // v6 keeps the colour-stage display calibration; only its colour policy changed.
  'traditional-premier-v6-phase2-v1',
  'traditional-premier-v6-p1p6-v1',
  'traditional-cube-p2p7-v6-v1',
]);
// v7 parent and components (J): exponent 1.0, owner decision 2026-12-04
// (serving rules, section 4). No session was recorded on a v7 corpus before it.
const REPLAY_V7_DISPLAY_CORPORA=new Set([V7_CORPUS_VERSION,...Object.values(V7_COMPONENT_CARRY)]);
function replaySupportSharpening(corpusVersion) {
  // Freeze the component inventory that uses colour-stage display calibration.
  // Adding a future component must require a scoring-profile decision rather
  // than silently changing supports on already-recorded v3 sessions.
  if(REPLAY_V7_DISPLAY_CORPORA.has(String(corpusVersion)))return 1;
  return String(corpusVersion).includes('-colour-stage-')
    ||REPLAY_COLOUR_STAGE_COMPONENTS.has(String(corpusVersion))?1.75:2;
}
function replayCalibratedSupports(candidates,exponent) {
  if(!Number.isFinite(exponent)||exponent<=0)throw Error('Invalid support calibration.');
  const raw=(candidates||[]).map(card=>Math.max(0,Number(card.model_probability||0)));
  const sharpened=raw.map(value=>value**exponent);
  const total=sharpened.reduce((sum,value)=>sum+value,0);
  const share=total>REPLAY_SCORING_EPSILON
    ?sharpened.map(value=>value/total)
    :raw.map(()=>1/Math.max(1,raw.length));
  return new Map((candidates||[]).map((card,index)=>[card.id,share[index]]));
}

function draftRunScoringEvidence(puzzle,selectedId) {
  const candidates=puzzle?.candidates||puzzle?.pack||[];
  const ranked=replayRankCandidates(candidates);
  if(!ranked.length)throw new Error('Draft Run puzzle has no candidates.');
  const selected=ranked.find(card=>card.id===selectedId);
  if(!selected)throw new Error(`Selected card ${selectedId} is not in this Draft Run puzzle.`);
  const historicalId=puzzle.historical_pick_id||puzzle.historicalPickId;
  const historical=ranked.find(card=>card.id===historicalId)||null;
  if(!historical||new Set(ranked.map(card=>card.id)).size!==ranked.length||
      ranked.some(card=>!Number.isFinite(Number(card.model_probability))||Number(card.model_probability)<0)||
      !ranked.some(card=>Number(card.model_probability)>REPLAY_SCORING_EPSILON))
    throw new Error('Draft Run puzzle has invalid scoring evidence.');
  return {
    ranked,selected,historicalId,historical,
    leader:ranked[0],
    rank:ranked.findIndex(card=>card.id===selected.id)+1,
  };
}

// Background on the trophy drafter, shown only inside the post-pick analysis.
// The record is this source draft's verified Premier result; the win rate is
// 17Lands' approximate overall figure for the drafter. Keep them separate,
// fall back to the legacy Arena rank only without a win rate, and never
// fabricate losses. Wins alone say nothing: every trophy has seven.
export function trophyDrafterEvidence(puzzle) {
  const losses=puzzle?.event_match_losses;
  const premier=(puzzle?.source_event_type??'PremierDraft')==='PremierDraft';
  const record=premier&&Number(puzzle?.event_match_wins)===7&&losses!=null&&String(losses).trim()!==''
    &&Number.isInteger(Number(losses))&&Number(losses)>=0&&Number(losses)<=2?`7\u2013${Number(losses)}`:null;
  const rate=Number(puzzle?.player_win_rate_bucket);
  const winRate=puzzle?.player_win_rate_bucket!=null&&Number.isFinite(rate)&&rate>=0.5&&rate<=1?Math.round(rate*100):null;
  const tier=String(puzzle?.player_rank_tier||'').toLowerCase();
  const rank=winRate==null&&(tier==='mythic'||tier==='diamond')?tier[0].toUpperCase()+tier.slice(1):null;
  return record||winRate!=null||rank?{record,winRate,rank}:null;
}

// Served payloads mostly lack the loss count, which the verified source
// ledger keeps. Overlay it in memory only; a payload count that disagrees with
// the ledger leaves the record unknown.
export function withSourceDraftRecord(puzzle,losses) {
  if(losses==null||(puzzle?.source_event_type??'PremierDraft')!=='PremierDraft')return puzzle;
  const stored=puzzle.event_match_losses;
  if(stored==null||String(stored).trim()==='')return {...puzzle,event_match_losses:Number(losses)};
  return Number(stored)===Number(losses)?puzzle:{...puzzle,event_match_losses:null};
}

// Answers saved before structured drafter evidence carry one display string,
// which older app builds put in the post-pick headline. Responses drop it and
// send only the structured form.
export function publicDraftRunAnswer(answer) {
  if(!answer||typeof answer!=='object')return answer;
  if(!Object.hasOwn(answer,'trophyRecord')&&!answer.puzzle)return answer;
  const {trophyRecord,...rest}=answer;
  if(Object.hasOwn(answer,'trophyRecord'))rest.trophyDrafter=rest.trophyDrafter??trophyDrafterFacts({trophyRecord});
  if(rest.puzzle&&Array.isArray(rest.puzzle.candidates)&&Array.isArray(rest.puzzle.prior_picks)) {
    const setId=rest.puzzle.set_id;
    const card=original=>publicCardDisplay(original,setId);
    rest.puzzle={...rest.puzzle,candidates:rest.puzzle.candidates.map(card),prior_picks:rest.puzzle.prior_picks.map(card)};
    // Convert only response display strings. Persisted evidence and model
    // grading keep their original 17Lands/Scryfall identity and card IDs.
    for(const field of ['selectedName','historicalName','consensusName','creatorName']) {
      if(typeof rest[field]==='string')rest[field]=cardDisplayName(rest[field],setId);
    }
    if(setId==='trk' && Array.isArray(rest.ranking))rest.ranking=rest.ranking.map(row=>
      row?.name?{...row,name:cardDisplayName(row.name,setId)}:row);
  }
  return rest;
}

function scoredDraftRunPick(puzzle,selectedId,profile) {
  const {ranked,selected,historicalId,historical,leader,rank}=draftRunScoringEvidence(puzzle,selectedId);
  const historicalMatch=Boolean(historicalId&&selected.id===historicalId);
  let selectedSupport,leaderSupport,supportRatio,score;

  if(profile==='trophy-consensus-v2') {
    // Frozen v2 implementation from before 40aebee: raw supports and a literal
    // 95-point alternative cap. Do not route through mutable current helpers.
    selectedSupport=Math.max(0,Number(selected.model_probability||0));
    leaderSupport=Math.max(0,Number(leader.model_probability||0));
    supportRatio=Math.max(0,Math.min(1,selectedSupport/leaderSupport));
    score=historicalMatch?100:Math.round(95*supportRatio);
  } else if(profile===DRAFT_RUN_SCORING_V3_LEGACY_PROFILE) {
    // Frozen first v3 implementation from 40aebee. Although algebraically
    // equivalent to the linear ratio, its sharpen-then-root floating-point
    // path has observable rounding boundaries and therefore is replay data.
    const calibrated=replayCalibratedSupports(ranked,2);
    selectedSupport=calibrated.get(selected.id)||0;
    leaderSupport=calibrated.get(leader.id)||0;
    supportRatio=Math.max(0,Math.min(1,selectedSupport/leaderSupport));
    score=historicalMatch?100:Math.round(95*supportRatio**0.5);
  } else if(profile===DRAFT_RUN_SCORING_V3_LINEAR_PROFILE||profile===DRAFT_RUN_SCORING_V4_PROFILE) {
    // Current v3 implementation from 26039b7 onward: display calibration stays
    // corpus-pinned, while awards use the raw ratio to avoid round-trip drift.
    const calibrated=replayCalibratedSupports(ranked,replaySupportSharpening(puzzle.corpus_version));
    selectedSupport=calibrated.get(selected.id)||0;
    leaderSupport=calibrated.get(leader.id)||0;
    supportRatio=Math.max(0,Math.min(1,selectedSupport/leaderSupport));
    const rawRatio=Math.max(0,Math.min(1,Number(selected.model_probability)/Number(leader.model_probability)));
    score=historicalMatch?100
      :profile===DRAFT_RUN_SCORING_V4_PROFILE&&DRAFT_RUN_MAP_B_CORPORA.includes(String(puzzle.corpus_version))
        ?mapBAward(selected.model_probability,leader.model_probability,puzzle.set_id)
        :Math.round(95*rawRatio);
  } else {
    throw new Error(`Unsupported Draft Run scoring version: ${profile}`);
  }

  return {
    score,
    selectedId:selected.id,
    selectedName:selected.name,
    selectedSupport,
    historicalId:historical?.id||historicalId||null,
    historicalName:historical?.name||puzzle.historical_pick_name||null,
    historicalMatch,
    trophyDrafter:trophyDrafterEvidence(puzzle),
    consensusId:leader.id,
    consensusName:leader.name,
    consensusSupport:leaderSupport,
    consensusRank:rank,
    consensusCap:95,
    supportRatio,
    pickNumber:Number(puzzle.pick_number||puzzle.pickNumber||1),
  };
}

export function replayScoringProfilesForVersion(scoringVersion) {
  if(scoringVersion==='trophy-consensus-v2')return ['trophy-consensus-v2'];
  if(scoringVersion==='trophy-consensus-v3')
    return [DRAFT_RUN_SCORING_V3_LEGACY_PROFILE,DRAFT_RUN_SCORING_V3_LINEAR_PROFILE];
  if([DRAFT_RUN_SCORING_V3_LEGACY_PROFILE,DRAFT_RUN_SCORING_V3_LINEAR_PROFILE,DRAFT_RUN_SCORING_V4_PROFILE].includes(scoringVersion))
    return [scoringVersion];
  return [];
}

export function gradeDraftRunPickForVersion(puzzle,selectedId,scoringVersion) {
  const profile=scoringVersion==='trophy-consensus-v3'
    ?DRAFT_RUN_SCORING_V3_LINEAR_PROFILE
    :scoringVersion;
  return scoredDraftRunPick(puzzle,selectedId,profile);
}

export function gradeDraftRunPick(puzzle,selectedId) {
  return gradeDraftRunPickForVersion(puzzle,selectedId,DRAFT_RUN_SCORING_VERSION);
}

export function summarizeDraftRun(puzzles, selectedIds) {
  if (!Array.isArray(puzzles) || ![8,10].includes(puzzles.length)) throw new Error('Draft Run requires eight puzzles, or ten for a historical run.');
  if (!Array.isArray(selectedIds) || selectedIds.length !== puzzles.length) {
    throw new Error(`Draft Run requires ${puzzles.length} selections.`);
  }
  const results = puzzles.map((puzzle, index) => gradeDraftRunPick(puzzle, selectedIds[index]));
  const score = Math.round(results.reduce((sum, result) => sum + result.score, 0) / results.length);
  const historicalMatches = results.filter((result) => result.historicalMatch).length;
  const consensusLeaders = results.filter((result) => result.consensusRank === 1).length;
  return { score, historicalMatches, consensusLeaders, results };
}

export function normalizedSupportEntropy(candidates) {
  const values = (candidates || [])
    .map((card) => Math.max(0, Number(card.model_probability || 0)))
    .filter((value) => Number.isFinite(value));
  if (values.length <= 1) return 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= EPSILON) return 1;
  const entropy = values.reduce((sum, value) => {
    if (value <= EPSILON) return sum;
    const p = value / total;
    return sum - p * Math.log(p);
  }, 0);
  return Math.max(0, Math.min(1, entropy / Math.log(values.length)));
}

export function draftRunDifficulty(puzzle) {
  const rated = rateDraftRunPuzzle(puzzle);
  if (!puzzle?.candidates && !puzzle?.pack && puzzle?.candidate_count) return {
    ...rated,
    pickNumber: Number(puzzle.pick_number), candidateCount: Number(puzzle.candidate_count),
    topGap: Number(puzzle.consensus_top_gap), entropy: Number(puzzle.support_entropy),
    priorPoolSize: Number(puzzle.pick_number) - 1,
  };
  const candidates = rankCandidates(puzzle?.candidates || puzzle?.pack || []);
  const first = Math.max(0, Number(candidates[0]?.model_probability || 0));
  const second = Math.max(0, Number(candidates[1]?.model_probability || 0));
  const topGap = Math.max(0, first - second);
  const priorPoolSize = Array.isArray(puzzle?.prior_picks)
    ? puzzle.prior_picks.length
    : Math.max(0, Number(puzzle?.prior_pool_size || 0));
  return {
    ...rated,
    pickNumber: Number(puzzle?.pick_number || puzzle?.pickNumber || 1),
    candidateCount: candidates.length,
    topGap,
    entropy: normalizedSupportEntropy(candidates),
    priorPoolSize,
  };
}

export function draftRunRerollDistance(source, candidate) {
  const a = draftRunDifficulty(source);
  const b = draftRunDifficulty(candidate);
  const pickDistance = Math.abs(a.pickNumber - b.pickNumber) / 3;
  const countDistance = Math.abs(a.candidateCount - b.candidateCount) / Math.max(1, a.candidateCount, b.candidateCount);
  const gapDistance = Math.abs(a.topGap - b.topGap);
  const entropyDistance = Math.abs(a.entropy - b.entropy);
  const poolDistance = Math.abs(a.priorPoolSize - b.priorPoolSize) / Math.max(1, a.priorPoolSize, b.priorPoolSize);
  return (pickDistance * 0.35) + (countDistance * 0.15) + (gapDistance * 0.25) + (entropyDistance * 0.15) + (poolDistance * 0.10);
}

export function eligiblePickForRound(roundIndex, pickNumber, environment = 'mixed', selectionVersion=DRAFT_RUN_SELECTION_VERSION, openingPick=1) {
  const window = runPickWindows(environment,selectionVersion,openingPick)[Number(roundIndex)];
  if (!window) return false;
  const pick = Number(pickNumber);
  return Number.isInteger(pick) && pick >= window[0] && pick <= window[1];
}

// Imports use the current version by default. Existing sessions explicitly
// supply the version pinned when they were created; a release does not rewrite
// their immutable evidence or make their still-present puzzles unreadable.
export function validateDraftRunPuzzle(puzzle, expectedVersion = DRAFT_RUN_CORPUS_VERSION) {
  if(puzzle?.corpus_version===V5_CORPUS_VERSION && puzzle.model_version!==V5_CONTEXT_MODEL_VERSION)return false;
  if(puzzle?.corpus_version===V6_CORPUS_VERSION && puzzle.model_version!==V6_CONTEXT_MODEL_VERSION)return false;
  if(puzzle?.corpus_version===V7_CORPUS_VERSION && puzzle.model_version!==V7_CONTEXT_MODEL_VERSION)return false;
  const cards = puzzle?.candidates || [];
  const prior = puzzle?.prior_picks || [];
  const pick = Number(puzzle?.pick_number);
  const legacySkill = ['stx','mid','vow'].includes(puzzle?.set_id) &&
    puzzle?.skill_evidence === 'earliest_game_arena_rank' &&
    ['diamond','mythic'].includes(puzzle?.player_rank_tier) && puzzle?.player_win_rate_bucket == null;
  const rateSkill = puzzle?.skill_evidence === 'win_rate_bucket' &&
    Number(puzzle?.player_win_rate_bucket) >= 0.6 && Number(puzzle?.player_win_rate_bucket) <= 1;
  return typeof expectedVersion === 'string' && expectedVersion.length > 0 &&
    puzzle?.corpus_version === expectedVersion &&
    Number(puzzle.pack_number??1)===1 &&
    ((puzzle.source_event_type??'PremierDraft')==='PremierDraft'
      ? Number(puzzle.event_match_wins)===7 && (puzzle.event_match_losses==null||[0,1,2].includes(Number(puzzle.event_match_losses)))
      : puzzle.source_event_type==='TradDraft' && approvedTraditionalSource(puzzle) &&
        puzzle.model_version===modelVersionForComponent(puzzle.corpus_version) && puzzle.model_source_event==='PremierDraft' &&
        Number(puzzle.event_match_wins)===3 && puzzle.event_match_losses===0 && pick<=8 && rateSkill) &&
    Number(puzzle.player_games_lower_bound) >= 100 &&
    (legacySkill || rateSkill) && puzzle.source_evidence === 'official_archive_trajectory' &&
    Number.isInteger(pick) && pick >= (puzzle.set_id === POWERED_CUBE_ENVIRONMENT ? 2 : 1) &&
    pick <= (puzzle.set_id === POWERED_CUBE_ENVIRONMENT ? 12 : 11) && prior.length === pick - 1 &&
    prior.every(c => c.id && c.name && c.order_known !== false) && cards.length >= 4 &&
    new Set(cards.map(c => c.id)).size === cards.length &&
    cards.every(c => c.id && c.name && Number.isFinite(Number(c.model_probability)) && Number(c.model_probability) >= 0) &&
    cards.some(c => c.id === puzzle.historical_pick_id) && cards.some(c => Number(c.model_probability) > 0);
}

export function interestingDraftRunPuzzle(puzzle) {
  const ranked = rankCandidates(puzzle.candidates || []);
  const a = Number(ranked[0]?.model_probability || 0);
  const b = Number(ranked[1]?.model_probability || 0);
  // v7 (owner decision, 2026-12-03): J corpora keep only the four-card
  // minimum. The leader cap and runner-up minimum were tuned to v6's
  // under-confident supports; the findability floor is in the serving policy.
  if(DRAFT_RUN_MAP_B_CORPORA.includes(String(puzzle?.corpus_version)))return ranked.length >= 4 && a > 0;
  // Keep real decisions, including near ties, while excluding forced picks and
  // overwhelming bombs. This filter does not favor agreement with the target.
  return ranked.length >= 4 && a > 0 && a <= 0.75 && b / a >= 0.2;
}

export function selectDraftRun(pool, seed, environment = 'mixed', {daily=false,day=gameDateKey(),selectionVersion=DRAFT_RUN_SELECTION_VERSION,metadata=null}={}) {
  const random = seededRandom(seed);
  const released=new Set(releasedRunSets(day));
  const live=metadata?new Set(metadata.filter(s=>s.status==='Live').map(s=>s.set_id)):null;
  const sorted = poolForEnvironment(pool, environment).filter(p=>meetsServingQuality(p)&&(!live||live.has(p.set_id))&&eligibleRunPuzzle(p)&&(environment==='powered-cube'||regularRunSet(p.set_id))&&(!daily||selectionVersion===DAILY_SELECTION_VERSION||!isEightPickVersion(selectionVersion)||environment==='powered-cube'||released.has(p.set_id))).sort((a,b) => a.puzzle_id.localeCompare(b.puzzle_id));
  const bandsByPuzzle = new Map(sorted.map(p=>{const r=rateDraftRunPuzzle(p);return [p.puzzle_id,difficultySlot(r.rating,r.version)];}));
  // Shuffle the composition, so difficulty does not disclose the round's role.
  // An unavailable Easy slot can fall back to Medium.
  const bands = runDifficultyBands(random,selectionVersion,sorted[0]?.difficulty_version),windows=runPickWindows(environment,selectionVersion);
  const required=daily&&environment==='mixed'&&selectionVersion===DAILY_SELECTION_VERSION?dailySetPlan(metadata||[],day,random):daily&&environment==='mixed'&&isEightPickVersion(selectionVersion)?dailyRequiredSets(day):[];
  const forced=requiredSetRounds(sorted.map(p=>({set_id:p.set_id,pick_number:p.pick_number,band:bandsByPuzzle.get(p.puzzle_id),n:1})),bands,windows,random,required);
  const selected = [], sources = new Set(), sets = new Set();
  for (let round = 0; round < windows.length; round++) {
    let available = sorted.filter(p => eligiblePickForRound(round,p.pick_number,environment,selectionVersion) && !sources.has(p.source_draft_hash) && (forced.has(round)?p.set_id===forced.get(round):!required.includes(p.set_id)));
    const band = bands[round];
    let matching = available.filter(p => bandsByPuzzle.get(p.puzzle_id) === band);
    for (const fallback of SLOT_FALLBACKS[band] || []) {
      if (matching.length) break;
      matching = available.filter(p => bandsByPuzzle.get(p.puzzle_id) === fallback);
    }
    available = matching;
    const fresh = available.filter(p => !sets.has(p.set_id));
    if (fresh.length && !forced.has(round)) available = fresh;
    else {
      const different = available.filter(p => p.set_id !== selected.at(-1)?.set_id);
      if (different.length) available = different;
    }
    // Set weights are independent of corpus size; large sets cannot crowd out small sets.
    const setIds = [...new Set(available.map(p => p.set_id))].sort();
    const setId = chooseRunSet(setIds,random,daily,selectionVersion,day,metadata);
    available = available.filter(p => p.set_id === setId);
    if (!available.length) throw new Error('Not enough verified puzzles for a balanced run.');
    const chosen = available[Math.floor(random() * available.length)];
    selected.push(chosen); sources.add(chosen.source_draft_hash); sets.add(chosen.set_id);
  }
  return selected;
}

export function selectDraftRunReroll(pool, source, { type, round, seed, excludedSources = [], environment = 'mixed', difficultyVersion = source?.difficulty_version??SUPPORT_RATIO_DIFFICULTY_VERSION, selectionVersion=DRAFT_RUN_SELECTION_VERSION,daily=false,day=gameDateKey(), anchor = null, openingPick = 1, servingPolicyVersion }) {
  if (!['set','pack'].includes(type)) throw new Error('Invalid reroll.');
  if (environment === POWERED_CUBE_ENVIRONMENT && type === 'set') throw new Error('Cube rerolls stay within Powered Cube.');
  const excluded = new Set([...excludedSources,source.source_draft_hash]);
  const sourceRating = rateDraftRunPuzzle(source);
  const origin = anchor || sourceRating;
  if (!supportsDifficultyVersion(difficultyVersion)) throw Error('Unsupported difficulty version.');
  const previous=selectionVersion===PREVIOUS_SELECTION_VERSION;
  const released=new Set(releasedRunSets(day));
  const eligible = poolForEnvironment(pool, environment).filter(p=>meetsServingQuality(p,servingPolicyVersion)).filter(p=>previous||(eligibleRunPuzzle(p)&&(environment==='powered-cube'||regularRunSet(p.set_id))&&(round<earlyRoundsForSelection(selectionVersion)||rateDraftRunPuzzle(p).band!=='easy'))).filter(p=>(!daily||selectionVersion===DAILY_SELECTION_VERSION||!isEightPickVersion(selectionVersion)||environment==='powered-cube'||released.has(p.set_id)) && !excluded.has(p.source_draft_hash) &&
    (type === 'set' ? p.set_id !== source.set_id : p.set_id === source.set_id) &&
    eligiblePickForRound(round,p.pick_number,environment,selectionVersion,openingPick) && Math.abs(p.pick_number-source.pick_number) <= 1)
    .filter(p => {
      if(difficultyVersion===LEGACY_DIFFICULTY_VERSION)return true;
      const rating=rateDraftRunPuzzle(p);
      return rating.band===sourceRating.band && rating.band===origin.band &&
        Math.abs(rating.rating-sourceRating.rating)<=MAX_REROLL_RATING_DELTA &&
        Math.abs(rating.rating-origin.rating)<=MAX_REROLL_RATING_DELTA;
    })
    .map(p => ({ puzzle:p, distance:draftRunRerollDistance(source,p) }))
    .filter(p => Number.isFinite(p.distance) && p.distance <= 0.16)
    .sort((a,b) => a.distance-b.distance || a.puzzle.puzzle_id.localeCompare(b.puzzle.puzzle_id));
  if (!eligible.length) return null; // Never spend a token on a failed reroll.
  const best = eligible.slice(0,20);
  const random=seededRandom(`${seed}:${round}:${type}:${source.puzzle_id}`);
  if(previous||!daily||type==='pack')return best[Math.floor(random()*best.length)].puzzle;
  const setId=chooseRunSet([...new Set(best.map(p=>p.puzzle.set_id))].sort(),random,true,selectionVersion,day);
  const sameSet=best.filter(p=>p.puzzle.set_id===setId);
  return sameSet[Math.floor(random()*sameSet.length)].puzzle;
}

export function publicDraftRunPuzzle(puzzle) {
  return draftRunPuzzleView(puzzle,puzzle.set_id);
}

export function storedDraftRunPuzzle(puzzle) {
  return draftRunPuzzleView(puzzle,null);
}

function draftRunPuzzleView(puzzle,setId) {
  const card = original=>publicCardDisplay(original,setId);
  return {
    puzzle_id:puzzle.puzzle_id, set_id:puzzle.set_id, pack_number:1, pick_number:Number(puzzle.pick_number),
    prior_picks:puzzle.prior_picks.map(card), candidates:sortPackByRarity(puzzle.candidates.map(card)),
  };
}
