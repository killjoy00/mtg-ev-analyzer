import { requestJson } from '@/src/api/client';

export type SetCatalogEntry = {
  set_id: string;
  set_name?: string | null;
  release_date?: string | null;
  regular_run: boolean;
  data_date?: string | null;
  training_drafts: number;
  win_rate_cutoff?: number | null;
  qualified_trophy_drafts: number;
  verified_decisions: number;
};

export type SetCatalog = {
  corpus_version: string;
  sets: SetCatalogEntry[];
};

export function loadSetCatalog() {
  return requestJson<SetCatalog>('/draft/v1/set-catalog', { timeoutMs: 15_000 });
}

/** Only the currently eligible, released single-set Practice announcement.
 * Optional and independent of membership/account reads. */
export async function loadCurrentPracticeSet() {
  const response = await requestJson<{ current_practice_set?: { set_id: string; set_name: string } | null }>('/draft/v1/set-catalog?practice=1', { timeoutMs: 8000 });
  const name=response.current_practice_set?.set_name;
  return typeof name==='string'&&name.trim()?name.trim():null;
}
