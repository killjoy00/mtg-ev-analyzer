import type { DraftRunState } from '@/src/api/draftRun';
import { config } from '@/src/config';

// Device-local presentation state, read only after the API authorizes the run.
// No answers, tokens or account identifiers are stored.
const revealResumeCache = new Map<string, string | null>();
const revealResumeWrites = new Map<string, Promise<void>>();
function revealResumeKey(run: DraftRunState) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(run.id) ? `packone.mobile.pending-reveal.v1.${run.id}` : null;
}
async function revealResumeStore() {
  return config.screenshots.fixtures ? import('@/src/screenshots/storage') : import('expo-secure-store');
}
export async function restoreRevealResume(run: DraftRunState): Promise<number | null | undefined> {
  const key = revealResumeKey(run);
  if (!key || !run.answers.length) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = async () => revealResumeCache.has(key) ? revealResumeCache.get(key) : await (await revealResumeStore()).getItemAsync(key);
    const raw = await Promise.race([read(), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 800); })]);
    const saved = JSON.parse(raw || 'null');
    if (!saved || saved.count !== run.answers.length) return undefined;
    if (saved.round === null) return null;
    if (Number.isInteger(saved.round) && saved.round >= 0 && saved.puzzleId
      && run.answers[saved.round]?.puzzle?.puzzle_id === saved.puzzleId) return saved.round;
  } catch { /* Unavailable device storage must not block play. */ }
  finally { if (timer !== undefined) clearTimeout(timer); }
  return undefined;
}
export function saveRevealResume(run: DraftRunState, round: number | null, rememberAdvanced = false) {
  const key = revealResumeKey(run);
  if (!key) return;
  const raw = round === null && (!rememberAdvanced || run.complete) ? null
    : JSON.stringify({ count: run.answers.length, round, puzzleId: round === null ? null : run.answers[round]?.puzzle?.puzzle_id });
  revealResumeCache.set(key, raw);
  // Serialize writes per run so a slower earlier save cannot overwrite Next.
  const previous = revealResumeWrites.get(key) ?? Promise.resolve();
  const pending = previous.then(async () => {
    const store = await revealResumeStore();
    if (raw === null) await store.deleteItemAsync(key);
    else await store.setItemAsync(key, raw);
  }).catch(() => undefined);
  revealResumeWrites.set(key, pending);
  void pending.then(() => { if (revealResumeWrites.get(key) === pending) revealResumeWrites.delete(key); });
}
