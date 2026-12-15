declare module '*/draft-run-reveal.mjs' {
  type Answer = import('@/src/api/draftRun').DraftRunAnswer;
  export function revealCardChoices(answer: Pick<Answer, 'historicalId' | 'selectedId' | 'ranking'>): { id: string; label: string }[];
  export function modelSupportLabel(support: number | null | undefined, leader: number | null | undefined): string;
  export function scoreRankLabel(answer: Pick<Answer, 'ranking' | 'selectedId' | 'score' | 'puzzle'>): string;
}
