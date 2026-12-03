// v7 (issue #1863) Map B award rule. A leaf module with no imports, so
// serving-quality.mjs can use it without an import cycle through draft-run.mjs.
// draft-run.mjs re-exports both names; the frozen tau values must equal
// research/POOL-AWARE-V7-JOINT-CONFIG.json map_b (tests/draft-run-map-b.test.mjs).
export const DRAFT_RUN_MAP_B_TAU=Object.freeze({regular:1.6366536582849087,'powered-cube':1.749235305033113});
export function mapBTau(setId) {
  return setId==='powered-cube'?DRAFT_RUN_MAP_B_TAU['powered-cube']:DRAFT_RUN_MAP_B_TAU.regular;
}
export function mapBAward(selectedProbability,leaderProbability,setId) {
  const ratio=Math.max(0,Math.min(1,Number(selectedProbability)/Number(leaderProbability)));
  return Math.round(95*ratio**(1/mapBTau(setId)));
}
