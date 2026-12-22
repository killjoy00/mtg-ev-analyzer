import { requestJson } from '@/src/api/client';
import type { PlayableDailyEnvironment } from '@/src/api/draftRun';
import { readSession } from '@/src/storage/session';

export type LeaderboardPeriod = 'daily' | 'week' | 'season' | 'all' | 'flashback';

export type LeaderboardRow = {
  rank: number;
  score: number;
  rating?: number;
  average_score?: number;
  days: number;
  display_name: string;
  profile_key?: string | null;
  showcase_achievement?: string | null;
};

export type DraftRunLeaderboard = {
  period: LeaderboardPeriod;
  environment: PlayableDailyEnvironment;
  start: string | null;
  flashback?: { title: string; start: string; end: string } | null;
  scoring?: { version: string } | null;
  best_of?: number | null;
  today: string;
  rows: LeaderboardRow[];
  season?: {
    id: string;
    name: string;
    set_id: string;
    start_date: string;
    end_date?: string | null;
  } | null;
};

export async function loadDraftRunLeaderboard(
  period: LeaderboardPeriod,
  environment: PlayableDailyEnvironment,
) {
  const query = new URLSearchParams({ period, environment });
  const session=await readSession().catch(()=>null);
  return requestJson<DraftRunLeaderboard>(`/draft/v1/leaderboard?${query.toString()}`, {
    timeoutMs: 15_000,
    mobileSessionToken: session?.playerToken ?? null,
  });
}
