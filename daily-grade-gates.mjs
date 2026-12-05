// Selection-only gates for newly generated V7 Dailies (#1981).
// Use the actual Map B awards, not a probability ratio or card strength.
import {DRAFT_RUN_MAP_B_TAU,mapBAward} from './map-b.mjs';

export const DAILY_GRADE_GATE_VERSION='grade-gates-v1';
export const DAILY_GRADE_GATES=Object.freeze({
  'medium-normal':Object.freeze({min:30,max:80,count:1}),
  hard:Object.freeze({min:20,max:70,count:2}),
});

export function dailyGradeGatePasses(puzzle,slot) {
  const gate=DAILY_GRADE_GATES[slot];
  if(!gate)return true;
  const candidates=puzzle.candidates;
  const leader=Math.max(...candidates.map(c=>Number(c.model_probability)));
  if(!(leader>0))return false;
  return new Set(candidates.filter(c=>{
    if(c.id===puzzle.historical_pick_id)return false;
    const grade=mapBAward(c.model_probability,leader,puzzle.set_id);
    return grade>=gate.min&&grade<=gate.max;
  }).map(c=>c.id)).size>=gate.count;
}

// Correlated predicate for the live selector (p=verified puzzle, r=rating).
// CASE avoids unpacking payloads for Easy/Split. The actual trophy always
// gets 100; the remaining awards use the same frozen Map B tau and rounding
// as the server and migration 0090. Never use the old stakes features here.
export function dailyGradeGateSql() {
  const hard=DAILY_GRADE_GATES.hard,normal=DAILY_GRADE_GATES['medium-normal'];
  const tau=`CASE WHEN p.set_id='powered-cube' THEN ${DRAFT_RUN_MAP_B_TAU['powered-cube']}::float8 ELSE ${DRAFT_RUN_MAP_B_TAU.regular}::float8 END`;
  return `(CASE WHEN r.band='hard' OR (r.band='medium' AND (r.rating>64 OR r.rating IS NULL)) THEN (
    SELECT CASE WHEN r.band='hard'
      THEN count(DISTINCT card_id) FILTER (WHERE grade BETWEEN ${hard.min} AND ${hard.max})>=${hard.count}
      ELSE count(DISTINCT card_id) FILTER (WHERE grade BETWEEN ${normal.min} AND ${normal.max})>=${normal.count} END
    FROM (
      SELECT e->>'id' AS card_id,CASE WHEN e->>'id'=p.payload->>'historical_pick_id' THEN 100
        ELSE floor(95*power(least(1,(e->>'model_probability')::float8/nullif(max((e->>'model_probability')::float8) OVER(),0)),1/(${tau}))+0.5) END AS grade
      FROM jsonb_array_elements(p.payload->'candidates') e
    ) grade_options
  ) ELSE TRUE END)`;
}

export const dailyGradeRuleTag=base=>base?base+'+'+DAILY_GRADE_GATE_VERSION:DAILY_GRADE_GATE_VERSION;
