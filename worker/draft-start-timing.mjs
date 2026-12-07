// Bounded, anonymous timings for the isolated capacity preview. No SQL text,
// parameters, account identifiers, or puzzle data cross the gateway.
const rounded=value=>Math.round(value*100)/100;
// These fields are fixed, low-cardinality diagnostic categories. Never carry
// an exception message, stack, SQL text, constraint name or user identifier.
const failureTimings=new WeakMap();
const phasesAllowed=new Set(['player','body','attribution','identity','capability','idempotency','daily_session','daily_schedule','quota','selection','metadata','session_insert','analytics_insert','response','first_puzzle','practice_rating_scope']);
const errorTypes=new Set(['Error','TypeError','ReferenceError','RangeError','SyntaxError','AbortError','TimeoutError']);
export function draftFailureTiming(response,error){
  const attach=error&&typeof error==='object'?failureTimings.get(error):null;
  return attach?attach(response):response;
}
const family=sql=>/pack1_serving_snapshot/.test(sql)?'snapshot':
  /pack1_select_serving_run_v1/i.test(sql)?'candidate':
  /WITH chosen AS/i.test(sql)?'candidate':
  /draft_run_serving_revision/.test(sql)?'revision':
  /ORDER BY p\.distance/i.test(sql)?'reroll':
  /p\.puzzle_id=ANY/i.test(sql)?'metadata':'other';

export function draftStartTiming(enabled,{clock=()=>performance.now(),header='x-pack1-start-timing'}={}) {
  if(!enabled)return {step:(_name,action)=>action(),selectionQuery:query=>query,finish:response=>response,markFailure:error=>error};
  const started=clock(),phases={},selector={};let failedPhase=null;
  const step=async(name,action)=>{
    const at=clock();
    try {return await action();}
    catch(error){if(!failedPhase&&phasesAllowed.has(name))failedPhase=name;throw error;}
    finally {phases[name]=rounded((phases[name]||0)+clock()-at);}
  };
  return {
    step,
    selectionQuery:query=>async(sql,params)=>{
      const name=family(sql),at=clock();
      try {return await query(sql,params);}
      finally {
        const ms=rounded(clock()-at),item=selector[name]||{count:0,sum_ms:0,max_ms:0};
        item.count++;item.sum_ms=rounded(item.sum_ms+ms);item.max_ms=Math.max(item.max_ms,ms);
        selector[name]=item;
      }
    },
    finish(response) {
      response.headers.set(header,JSON.stringify({v:1,total_ms:rounded(clock()-started),phases,selector}));
      return response;
    },
    markFailure(error) {
      if(error&&typeof error==='object') {
        const code=typeof error.pgCode==='string'&&/^[A-Z0-9]{5}$/.test(error.pgCode)?error.pgCode:null;
        const type=errorTypes.has(error.name)?error.name:'Error';
        failureTimings.set(error,response=>{
          response.headers.set(header,JSON.stringify({v:1,total_ms:rounded(clock()-started),phases,selector,
            failure:{phase:failedPhase||'unclassified',type,code}}));
          return response;
        });
      }
      return error;
    },
  };
}
