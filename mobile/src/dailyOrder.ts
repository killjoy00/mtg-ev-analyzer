import type { DailyEnvironment } from '@/src/api/draftRun';

// Player-facing order only. Do not use it to change server generation or IDs.
export const DAILY_ENVIRONMENTS: readonly DailyEnvironment[] = ['mixed', 'latest', 'powered-cube'];

// The Flashback Draft is an extra, unranked Daily that the server lists only on
// its scheduled days. It is never a leaderboard or Practice environment.
export const FLASHBACK_ENVIRONMENT = 'flashback';

type FlashbackListing = { day?: string; flashback?: { environment: string; set_id?: string; title: string } | null };
export type FlashbackDaily = { environment: typeof FLASHBACK_ENVIRONMENT; set_id: string; title: string };

// Mirrors today-status.mjs todayFlashback: only a well-formed listing for the
// status day counts, so a stale or partial response never adds a fourth Daily.
export function todayFlashback(status: FlashbackListing | null | undefined, day?: string): FlashbackDaily | null {
  const flashback = status?.flashback;
  if (!flashback || (day && status?.day !== day) || flashback.environment !== FLASHBACK_ENVIRONMENT
    || typeof flashback.title !== 'string' || !flashback.title.trim()) return null;
  return { environment: FLASHBACK_ENVIRONMENT, set_id: String(flashback.set_id ?? ''), title: flashback.title.trim() };
}
