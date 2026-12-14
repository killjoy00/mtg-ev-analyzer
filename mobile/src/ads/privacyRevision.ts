// In-process signal only. Never store or expose a consent string or identifier.
type PrivacyRevision = { revision: number; changing: boolean };
let snapshot: PrivacyRevision = { revision: 0, changing: false };
let pending = 0;
const listeners = new Set<() => void>();
export const getAdPrivacyRevision = () => snapshot;
export function subscribeAdPrivacyRevision(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish() {
  snapshot = { revision: snapshot.revision + 1, changing: pending > 0 };
  for (const listener of listeners) listener();
}
export function beginAdPrivacyChange() {
  pending += 1;
  publish();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    pending -= 1;
    publish();
  };
}
