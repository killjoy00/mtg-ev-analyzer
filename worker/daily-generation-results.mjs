import {FLASHBACK_ENVIRONMENT,flashbackEventFor} from './flashback-daily.mjs';

export const DAILY_ENVIRONMENTS=['mixed','powered-cube','latest'];

export function dailyGenerationErrorClass(error) {
  const status=Number(error?.status);
  if(status===503)return 'availability_error';
  if(Number.isInteger(status)&&status>=400&&status<500)return 'request_error';
  if(Number.isInteger(status)&&status>=500&&status<600)return 'server_error';
  return 'internal_error';
}

// The three standing Dailies always run first. The Flashback Draft follows on
// its scheduled days; if its calendar cannot be read, only it is reported as
// failed, so the standing Dailies never depend on it.
export async function generateDailyEnvironmentResults(day,ensure,{now=Date.now,query=null}={}) {
  const results=[];
  let environments=DAILY_ENVIRONMENTS,calendarError=null;
  if(query) {
    try {if(await flashbackEventFor(query,day))environments=[...DAILY_ENVIRONMENTS,FLASHBACK_ENVIRONMENT];}
    catch(error) {calendarError=error;}
  }
  for(const environment of environments) {
    const started=now();
    try {
      const {created}=await ensure(day,environment);
      results.push({environment,status:created?'created':'already_exists',duration_ms:Math.max(0,now()-started)});
    } catch(error) {
      results.push({
        environment,
        status:'failed',
        error_class:dailyGenerationErrorClass(error),
        duration_ms:Math.max(0,now()-started),
      });
    }
  }
  if(calendarError)results.push({environment:FLASHBACK_ENVIRONMENT,status:'failed',error_class:dailyGenerationErrorClass(calendarError),duration_ms:0});
  return results;
}
