// December 29 changes only Michael's delivery. Keep the words, art and
// captions shared with pick-v1, but freeze the read in each edition's digest.
import { PICK_SCRIPT, PICK_START, planPick } from './pick.mjs';

export const PICK_V2 = 'pick-v2';
const starts = new Map([
  [PICK_SCRIPT, PICK_START],
  [PICK_V2, '2026-12-29'],
]);

export const isPickScript = (script) => starts.has(script);
export const pickScriptFor = (day) => [...starts].findLast(([, start]) => day >= start)?.[0];

export function versionedPick(feature, oracle, day, script) {
  if (!isPickScript(script) || (day && day < starts.get(script))) throw Error('Unknown pick script for day');
  return { ...planPick(feature, oracle, day), script };
}
