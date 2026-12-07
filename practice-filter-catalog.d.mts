export type FilterChoice = 'single' | 'multiple' | 'card-search' | 'type-search';
export type FilterOption = { value: string; label: string };
export type FilterRule = {
  group: string;
  label: string;
  choice: FilterChoice;
  options?: FilterOption[];
  note?: string;
};
export type PracticeFilters = Record<string, string[]>;
export declare const FILTERED_PRACTICE_CONTRACT_VERSION: string;
export declare const FILTERED_PRACTICE_SELECTION_VERSION: string;
export declare const FILTER_GROUPS: ReadonlyArray<{ id: string; label: string }>;
export declare const FILTER_CATALOG: Readonly<Record<string, FilterRule>>;
export declare const FILTER_PRESETS: ReadonlyArray<{ id: string; label: string; filters: PracticeFilters }>;
export declare function normalizePracticeFilters(raw: unknown, options?: { difficultyVersion?: string }): PracticeFilters;
