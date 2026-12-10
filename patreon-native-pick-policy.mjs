// A separately reviewed release may set an unused future Wednesday here
// only after the native editor and legacy-journal preflight are verified.
// Do not move a previously emitted edition between transports. A future native-only date fences old PostyBirb writers even if the new
// draft-review mode has not been enabled. No legacy fallback after cutover.
export const NATIVE_PICK_FROM='2026-12-16';
export function nativePickEdition(day,from=NATIVE_PICK_FROM){
 if(from===null)return false;
 if(typeof from!=='string'||!/^20\d\d-\d\d-\d\d$/.test(from)||new Date(from+'T12:00:00Z').toISOString().slice(0,10)!==from||new Date(from+'T12:00:00Z').getUTCDay()!==3)throw Error('native-pick-cutover-date');
 return typeof day==='string'&&day>=from;
}
// Older local helpers require read_check==='ok'. A new frozen edition
// marked native-only is ineligible to them, even if they are not upgraded.
// Never switch an already published or frozen edition midweek.
export function frozenPickTransport(feed,day,from=NATIVE_PICK_FROM){
 const native=nativePickEdition(day,from);
 if(feed?.read_check==='native-only'){
  if(!native)throw Error('native-pick-cutover-rollback');
  return 'native-only';
 }
 if(feed?.read_check==='ok'&&native)throw Error('native-pick-existing-legacy-edition');
 return native?'native-only':'ok';
}
