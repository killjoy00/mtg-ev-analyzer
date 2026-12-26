import type { DailyPeerStats, DraftRunAnswer } from '@/src/api/draftRun';

// The DOM-free ranking rules are the same module the website uses.
export { revealCardChoices, modelSupportLabel, scoreRankLabel } from '../../draft-run-reveal.mjs';
export type RevealChoice = { id: string; label: string };

export function trophyRevealSentence(answer: Pick<DraftRunAnswer, 'historicalMatch' | 'historicalName'>) {
  if (answer.historicalMatch) return 'You matched the trophy pick.';
  return `The trophy drafter took ${answer.historicalName || 'another card'}.`;
}

export function dailyPeerStatsText(answer: Pick<DraftRunAnswer, 'historicalMatch'>, stats: DailyPeerStats) {
  if (answer.historicalMatch) return `You matched the trophy drafter, along with ${stats.trophy_pick_pct}% of players. (${stats.players} players)`;
  return `${stats.matching_pick_pct}% of players picked this · ${stats.trophy_pick_pct}% matched the trophy drafter (${stats.players} players)`;
}

export function compactRevealFeedback(answer: Pick<DraftRunAnswer, 'historicalMatch' | 'selectedName'>) {
  if (answer.historicalMatch) return '';
  return answer.selectedName ? `You picked ${answer.selectedName}.` : '';
}

// Points stay the saved, version-pinned game scores. A card missing from the
// ranking falls back to the answer's own saved values, never a regrade.
export function revealChoiceScore(answer: Pick<DraftRunAnswer, 'ranking' | 'historicalId' | 'selectedId' | 'score'>, cardId: string) {
  const ranked = answer.ranking?.find((item) => item.id === cardId);
  if (ranked?.score != null) return Number(ranked.score);
  if (cardId === answer.historicalId) return 100;
  if (cardId === answer.selectedId) return answer.score;
  return null;
}

// Trophy pick first, then model support, as in the web "Compare all" table.
export function compareAllRanking(answer: Pick<DraftRunAnswer, 'ranking' | 'historicalId'>) {
  return [...(answer.ranking ?? [])].sort(
    (a, b) => Number(b.id === answer.historicalId) - Number(a.id === answer.historicalId)
      || Number(b.support) - Number(a.support),
  );
}

export const SCORING_COPY = 'The trophy pick earns 100 points. Other picks can earn up to 95.';
export const MODEL_NOTE = 'The model’s top pick is rated 100%. Other cards are rated against it. These aren’t win rates.';
