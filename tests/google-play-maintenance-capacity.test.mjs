import test from 'node:test';
import assert from 'node:assert/strict';
import {drainPlayMaintenance,maintenanceClient,PLAY_MAINTENANCE_CAPACITY as p} from '../worker/google-play-maintenance-capacity.mjs';

test('synthetic saturated maintenance drains distinct work with bounded concurrency and reserved ACK lanes',async()=>{
  let active=0,peak=0,acked=0,reconciled=0;
  const work=name=>async()=>{
    active++;peak=Math.max(peak,active);
    await Promise.resolve();
    active--;
    if(name==='ack')acked++;else reconciled++;
    return {claimed:1,completed:1};
  };
  const result=await drainPlayMaintenance({acknowledge:work('ack'),reconcile:work('rec'),now:()=>0,deadline:p.softBudgetMs});
  assert.equal(acked,p.acknowledgementLanes*p.rounds);
  assert.equal(reconciled,p.reconciliationLanes*p.rounds);
  assert.equal(peak,p.acknowledgementLanes+p.reconciliationLanes);
  assert.equal(result.counts.acknowledgement.completed,acked);
  assert.equal(result.counts.reconciliation.completed,reconciled);
  assert.deepEqual(result.failures,[]);
});
test('empty queue terminates each lane and acknowledgement failure does not stop reconciliation',async()=>{
  let ack=0,rec=0;
  const r=await drainPlayMaintenance({now:()=>0,deadline:p.softBudgetMs,
    acknowledge:async()=>{ack++;throw Error('synthetic private detail');},
    reconcile:async()=>{rec++;return {claimed:0,completed:0};}});
  assert.equal(ack,p.acknowledgementLanes);assert.equal(rec,p.reconciliationLanes);
  assert.deepEqual(r.failures,['acknowledgement']);
  assert.ok(!JSON.stringify(r).includes('private detail'));
});
test('elapsed budget stops further claims and provider reads; in-flight jobs finish normally',async()=>{
  let clock=0,calls=0;
  const work=async()=>{calls++;await Promise.resolve();clock=p.softBudgetMs;return {claimed:1,completed:1};};
  const r=await drainPlayMaintenance({now:()=>clock,deadline:p.softBudgetMs,acknowledge:work,reconcile:work});
  assert.equal(calls,p.acknowledgementLanes+p.reconciliationLanes);assert.equal(r.budgetReached,true);
  let providerCalls=0;
  const client=maintenanceClient({getSubscription:async()=>{providerCalls++;return {};},
    acknowledgeSubscription:async()=>{providerCalls++;}},p.softBudgetMs,()=>clock);
  assert.throws(()=>client.getSubscription('synthetic'),{code:'PLAY_MAINTENANCE_BUDGET',retryable:true});
  assert.throws(()=>client.acknowledgeSubscription('synthetic'),{code:'PLAY_MAINTENANCE_BUDGET',retryable:true});
  assert.equal(providerCalls,0);
  clock=0;await client.getSubscription('synthetic');assert.equal(providerCalls,1);
});
