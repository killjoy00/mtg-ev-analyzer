import {CONTENT_DAILY_POLICY,CONTENT_D24_POLICY} from '../../worker/player-daily-content.mjs';

// Fixed grid. Analyze the chronological folds independently before selecting
// a candidate. The raw V7 cap and all non-difficulty eligibility are shared.
const gradeRules=[
  {suffix:'grade-current',bounds:{}},
  {suffix:'medium-max-85',bounds:{normalGradeMax:.85}},
  {suffix:'easy-min-84-medium-max-85',bounds:{easyGradeMin:.84,normalGradeMax:.85}},
  {suffix:'easy-min-85-medium-max-84',bounds:{easyGradeMin:.85,normalGradeMax:.84}},
  {suffix:'medium-miss-max-65',bounds:{normalMissMax:.65}},
];

export const difficultyChallengers=[.85,.90,.95].flatMap(easyMax=>gradeRules.map(rule=>({
  ...CONTENT_DAILY_POLICY,
  name:'easy-'+Math.round(easyMax*100)+'-'+rule.suffix,
  bounds:{...CONTENT_DAILY_POLICY.bounds,easyMax,...rule.bounds},
})));

// Follow-up sensitivities after seeing the predeclared grid. These are not
// confirmation data and should not silently replace that grid's controls.
export const moderateGradeChallengers=[.90,.95].flatMap(easyMax=>[.82,.83].flatMap(easyGradeMin=>[
  ['medium-max-85',{normalGradeMax:.85}],
  ['medium-miss-max-65',{normalMissMax:.65}],
].map(([suffix,bounds])=>({
  ...CONTENT_DAILY_POLICY,
  name:'explore-easy-'+Math.round(easyMax*100)+'-floor-'+Math.round(easyGradeMin*100)+'-'+suffix,
  bounds:{...CONTENT_DAILY_POLICY.bounds,easyMax,easyGradeMin,...bounds},
}))));

export const reviewedCandidate=Object.freeze({...CONTENT_D24_POLICY,name:'reviewed-candidate',
  rawCap:undefined,progressive:'float-first',
  bounds:Object.freeze({...CONTENT_D24_POLICY.bounds,easyMax:.95,normalMissMax:.65}),
  neutralUnrecognized:true,contextPreferenceLimit:1});
