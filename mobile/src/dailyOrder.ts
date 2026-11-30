import type { DailyEnvironment } from '@/src/api/draftRun';

// Player-facing order only. Do not use it to change server generation or IDs.
export const DAILY_ENVIRONMENTS: readonly DailyEnvironment[] = ['mixed', 'latest', 'powered-cube'];
