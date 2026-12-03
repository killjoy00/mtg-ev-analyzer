// Reserve dedicated capacity for time-sensitive acknowledgements. Each lane
// claims only one leased record at a time; no unbounded fan-out, and no new
// claim once the soft deadline is reached. A function timeout must still be
// handled by the durable SQL lease recovery path.
export const PLAY_MAINTENANCE_CAPACITY=Object.freeze({
  acknowledgementLanes:3,reconciliationLanes:6,rounds:2,softBudgetMs:40000,requestReserveMs:15000,
});
const safeDeadline=()=>Object.assign(Error('Google Play maintenance time budget reached.'),{
  code:'PLAY_MAINTENANCE_BUDGET',retryable:true,
});
export function maintenanceClient(client,deadline,now=Date.now){
  const wrap=name=>(...args)=>{
    if(now()+PLAY_MAINTENANCE_CAPACITY.requestReserveMs>deadline)throw safeDeadline();
    return client[name](...args);
  };
  return {getSubscription:wrap('getSubscription'),acknowledgeSubscription:wrap('acknowledgeSubscription'),
    listVoidedPurchases:wrap('listVoidedPurchases')};
}

export async function drainPlayMaintenance({acknowledge,reconcile,now=Date.now,deadline=now()+PLAY_MAINTENANCE_CAPACITY.softBudgetMs}){
  const policy=PLAY_MAINTENANCE_CAPACITY;
  const totals={acknowledgement:{},reconciliation:{}};
  const failures=new Set();
  const run=async(name,fn)=>{
    for(let round=0;round<policy.rounds;round++){
      if(now()+policy.requestReserveMs>deadline)return;
      let result;
      try{result=await fn();}
      catch{failures.add(name);return;}
      // Worker results are sanitized aggregate integer counts only.
      if(!result||!Number.isInteger(result.claimed)||result.claimed<0||result.claimed>1||
        Object.values(result).some(v=>!Number.isSafeInteger(v)||v<0)){
        failures.add(name);return;
      }
      for(const [key,n] of Object.entries(result))totals[name][key]=(totals[name][key]||0)+n;
      if(result.claimed===0)return;
    }
  };
  await Promise.all([
    ...Array.from({length:policy.acknowledgementLanes},()=>run('acknowledgement',acknowledge)),
    ...Array.from({length:policy.reconciliationLanes},()=>run('reconciliation',reconcile)),
  ]);
  return {counts:totals,failures:[...failures].sort(),budgetReached:now()+policy.requestReserveMs>deadline};
}
