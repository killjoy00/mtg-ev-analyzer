import {gameDateKey} from './game-date.mjs';
export {gameDateKey} from './game-date.mjs';

function completedDaily(profile, environment, dateKey) {
  return (profile?.daily_history || []).find((row) => (
    String(row?.date || '') === dateKey
    && String(row?.mode || '') === 'draft_run'
    && String(row?.set_id || '') === environment
  )) || null;
}

function statusFor(profile, environment, dateKey) {
  const row = completedDaily(profile, environment, dateKey);
  if (!row) return { complete: false, score: null, rank: null, total: null, percentile: null };
  return {
    complete: true,
    score: Number(row.score || 0),
    rank: Number(row.rank || 0) || null,
    total: Number(row.total || 0) || null,
    percentile: Number(row.percentile || 0) || null,
  };
}

// Today's Flashback Draft as the server lists it, or null. Never inferred
// from a stale profile or another day's status.
export function todayFlashback(profile, dateKey = gameDateKey()) {
  const flashback = profile?.flashback;
  if (!flashback || profile?.day !== dateKey || flashback.environment !== 'flashback'
    || typeof flashback.title !== 'string' || !flashback.title.trim()) return null;
  return { environment: 'flashback', title: flashback.title.trim(), setId: String(flashback.set_id || '') };
}

export function todayStatus(profile, dateKey = gameDateKey()) {
  const draftRun = statusFor(profile, 'mixed', dateKey);
  const cube = statusFor(profile, 'powered-cube', dateKey);
  const latest = statusFor(profile, 'latest', dateKey);
  const event = todayFlashback(profile, dateKey);
  const flashback = event ? { ...statusFor(profile, 'flashback', dateKey), title: event.title } : null;
  return {
    dateKey,
    draftRun,
    cube,
    latest,
    flashback,
    // Progress and handoffs count the three standing Dailies; the Flashback
    // Draft is an extra Daily on its scheduled days.
    completed: Number(draftRun.complete) + Number(cube.complete) + Number(latest.complete),
    streak: Number(profile?.summary?.current_streak || 0),
  };
}

// Player-facing Daily order, shared with native (mobile/src/dailyOrder.ts).
// Display only: format IDs, routes and server generation order are unchanged.
export const DAILY_ENVIRONMENTS = Object.freeze(['mixed', 'latest', 'powered-cube']);

const DAILY_NEXT_ITEMS = {
  mixed:{environment:'mixed',key:'draftRun',label:'Play Daily Draft Run',href:'?game=draft-run&daily=1'},
  latest:{environment:'latest',key:'latest',label:'Play Daily Latest Set',href:'?game=draft-run&set=latest&daily=1'},
  'powered-cube':{environment:'powered-cube',key:'cube',label:'Play Daily Powered Cube',href:'?game=draft-run&set=powered-cube&daily=1'},
};
const DAILY_NEXT_ORDER = DAILY_ENVIRONMENTS.map(environment=>DAILY_NEXT_ITEMS[environment]);
const FLASHBACK_HREF='?game=draft-run&set=flashback&daily=1';
const nextOrder=(profile,day)=>{
  const event=todayFlashback(profile,day);
  return event?[...DAILY_NEXT_ORDER,{environment:'flashback',key:'flashback',label:`Play ${event.title}`,href:FLASHBACK_HREF}]:DAILY_NEXT_ORDER;
};

// Used only after a completed real Daily. Never infer an unfinished game from
// missing/failed status, a stale Pacific date, or a different player's history.
function completedDailyStatus(profile,{completedDay,completedEnvironment,now=new Date()}={},{extra=false}={}) {
  const day=gameDateKey(now);
  const order=extra?nextOrder(profile,day):DAILY_NEXT_ORDER;
  if(completedDay!==day
    || !order.some(item=>item.environment===completedEnvironment)
    || !Array.isArray(profile?.daily_history)
    || (profile.day&&profile.day!==day))return null;
  const status=todayStatus(profile,day);
  // The result currently on screen is complete even if the history endpoint
  // is briefly behind its final write.
  return order.map(item=>({item,complete:item.environment===completedEnvironment||Boolean(status[item.key]?.complete)}));
}

// After the three standing Dailies, the next Daily is today's Flashback Draft.
export function nextUnfinishedDaily(profile,options) {
  return completedDailyStatus(profile,options,{extra:true})?.find(entry=>!entry.complete)?.item||null;
}

export function completedAllDailies(profile,options) {
  return completedDailyStatus(profile,options)?.every(entry=>entry.complete)===true;
}
