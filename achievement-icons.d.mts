export type AchievementIconSpec = {label:string;tone:string;glyph:string};
export const achievementIconIds: readonly string[];
export function achievementIconSpec(id: unknown): AchievementIconSpec | null;
export function achievementMark(id: unknown, options?: {decorative?:boolean;locked?:boolean;compact?:boolean}): string;
