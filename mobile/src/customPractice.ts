// Custom Practice choices shared by the picker and the Draft Run screen.
// Mirrors custom-practice.mjs on the web; the server re-validates every request.
import { FILTER_CATALOG, FILTER_PRESETS, type PracticeFilters } from '../../practice-filter-catalog.mjs';

export type { PracticeFilters };

// Same wording as the web screen and the server's 409 message.
// Before the filter routes are live, or while sets are being processed, the
// API answers 404 or 503. Both read as an update: filters are off, but
// sets-only runs never depend on them, so the message points to Clear filters.
export const FILTERS_UPDATING = 'Filters are updating. Clear filters to practice these sets now.';
export const SETS_ONLY_UPDATING = 'Filters are updating. You can still practice your chosen sets.';
export const filterReadinessError = (error: unknown): boolean => Boolean(error && typeof error === 'object' && [404,503].includes(Number((error as { status?: unknown }).status)));
export function filterErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && (error as { status?: unknown }).status === 404) return FILTERS_UPDATING;
  return error instanceof Error && error.message ? error.message : fallback;
}

export const NOT_ENOUGH_PICKS = 'Not enough picks match these filters. Try removing a filter or choosing more sets.';
export const SEARCH_KIND: Record<string, 'card' | 'creature-type'> = { 'card-search': 'card', 'type-search': 'creature-type' };

// Keep only filters the current catalog still offers.
export function knownFilters(raw: unknown): PracticeFilters {
  const out: PracticeFilters = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, values] of Object.entries(raw as Record<string, unknown>)) {
    const rule = FILTER_CATALOG[key];
    if (!rule || !Array.isArray(values)) continue;
    const allowed = rule.options?.map((o) => o.value);
    const kept = values.filter((v): v is string => typeof v === 'string' && Boolean(v) && (!allowed || allowed.includes(v)));
    if (kept.length) out[key] = rule.choice === 'single' ? kept.slice(0, 1) : [...new Set(kept)];
  }
  return out;
}

export function sameFilters(a: PracticeFilters, b: PracticeFilters) {
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i]
    && [...(a[k] ?? [])].sort().join('\u0000') === [...(b[k] ?? [])].sort().join('\u0000'));
}

export function activePreset(filters: PracticeFilters) {
  if (!Object.keys(filters).length) return null;
  return FILTER_PRESETS.find((preset) => sameFilters(filters, preset.filters))?.id ?? null;
}

export function withValues(filters: PracticeFilters, key: string, values: string[]) {
  const next = { ...filters };
  if (values.length) next[key] = values;
  else delete next[key];
  return next;
}

export function toggleValue(filters: PracticeFilters, key: string, value: string) {
  const rule = FILTER_CATALOG[key];
  const current = filters[key] ?? [];
  if (rule?.choice === 'single') return withValues(filters, key, current.includes(value) ? [] : [value]);
  return withValues(filters, key, current.includes(value) ? current.filter((v) => v !== value) : [...current, value]);
}

export function matchCountText(picks: number) {
  return `${Number(picks).toLocaleString('en-US')} ${picks === 1 ? 'pick matches' : 'picks match'}`;
}

// Route params are strings, so filters travel as JSON and are checked again here.
export function encodeFilters(filters: PracticeFilters) {
  return Object.keys(filters).length ? JSON.stringify(filters) : '';
}

export function decodeFilters(value: unknown): PracticeFilters {
  if (typeof value !== 'string' || !value || value.length > 4000) return {};
  try { return knownFilters(JSON.parse(value)); } catch { return {}; }
}

type NamedSet = { set_id: string; set_name?: string; release_date?: string | null };

// Newest sets first, as players look for the latest set. Same order as the web.
export function orderSets<T extends NamedSet>(sets: T[]) {
  return [...sets].sort((a, b) => String(b.release_date ?? '').localeCompare(String(a.release_date ?? ''))
    || String(a.set_name ?? a.set_id).localeCompare(String(b.set_name ?? b.set_id)));
}

// The closed Sets row names what's chosen without listing thirty sets. Same wording as the web.
export function setSummary(names: string[], total: number) {
  if (!names.length) return 'None chosen';
  if (total > 1 && names.length === total) return `All sets (${total})`;
  if (names.length <= 2) return names.join(', ');
  return `${names[0]} +${names.length - 1} more`;
}

// The line under the summary: what "+N more" covers when it's short enough to read. Matches the web.
export function setNote(names: string[], total: number, latestOnly: boolean) {
  if (latestOnly) return 'Latest set';
  if (!names.length) return 'Choose at least one set.';
  if (names.length > 2 && names.length <= 4 && names.length < total) return names.slice(1).join(', ');
  return '';
}
