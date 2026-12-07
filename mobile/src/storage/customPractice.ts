// The last Custom Practice choice, so the picker reopens where the player left it.
import * as SecureStore from 'expo-secure-store';
import { config } from '@/src/config';
import { knownFilters, type PracticeFilters } from '@/src/customPractice';

const KEY = 'packone.mobile.custom-practice.v1';

export type SavedCustomPractice = { setIds: string[]; filters: PracticeFilters };

async function deviceStore() {
  return config.screenshots.fixtures ? import('@/src/screenshots/storage') : SecureStore;
}

export async function readCustomPractice(): Promise<SavedCustomPractice | null> {
  try {
    const raw = await (await deviceStore()).getItemAsync(KEY);
    const saved = raw ? JSON.parse(raw) as Partial<SavedCustomPractice> : null;
    if (!saved || typeof saved !== 'object') return null;
    const setIds = Array.isArray(saved.setIds) ? saved.setIds.filter((id): id is string => typeof id === 'string') : [];
    return { setIds, filters: knownFilters(saved.filters) };
  } catch {
    return null;
  }
}

export async function saveCustomPractice(choice: SavedCustomPractice) {
  try { await (await deviceStore()).setItemAsync(KEY, JSON.stringify(choice)); } catch { /* Saving is a convenience only. */ }
}
