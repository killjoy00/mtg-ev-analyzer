import test from 'node:test';
import assert from 'node:assert/strict';
import {DAILY_TRIGGERS,DAILY_TRIGGER_NAMES,addGameDays,dailyTriggerDay} from '../worker/daily-generation-trigger.mjs';
import {NEON_SCHEDULERS} from '../scripts/reconcile-neon-schedulers.mjs';

test('prebuild triggers create the next game day an hour before Pacific midnight in PDT and PST',()=>{
  // PDT: 23:07 Pacific is 06:07 UTC the next calendar day.
  assert.equal(dailyTriggerDay('pack1-daily-prebuild','2041-06-16T06:07:00Z','2041-06-15'),'2041-06-16');
  assert.equal(dailyTriggerDay('pack1-daily-prebuild-retry','2041-06-16T06:37:00Z','2041-06-15'),'2041-06-16');
  // PST: 23:07 Pacific is 07:07 UTC.
  assert.equal(dailyTriggerDay('pack1-daily-prebuild','2041-01-15T07:07:00Z','2041-01-14'),'2041-01-15');
  assert.equal(dailyTriggerDay('pack1-daily-prebuild-retry','2041-01-15T07:37:00Z','2041-01-14'),'2041-01-15');
  // Month and year boundaries.
  assert.equal(dailyTriggerDay('pack1-daily-prebuild','2042-01-01T07:07:00Z','2041-12-31'),'2042-01-01');
  assert.equal(addGameDays('2040-02-28',1),'2040-02-29');
});

test('each DST-paired UTC hour does work at exactly one trigger time',()=>{
  // PDT 07:07 UTC is 00:07 Pacific: primary works, prebuild skips.
  assert.equal(dailyTriggerDay('pack1-daily-prebuild','2041-06-16T07:07:00Z','2041-06-16'),null);
  assert.equal(dailyTriggerDay('pack1-daily-primary','2041-06-16T07:07:00Z','2041-06-16'),'2041-06-16');
  // PST 06:07 UTC is 22:07 Pacific: prebuild skips.
  assert.equal(dailyTriggerDay('pack1-daily-prebuild','2041-01-15T06:07:00Z','2041-01-14'),null);
  // PST 07:07 UTC is 23:07 Pacific: primary skips, prebuild works.
  assert.equal(dailyTriggerDay('pack1-daily-primary','2041-01-15T07:07:00Z','2041-01-14'),null);
  assert.equal(dailyTriggerDay('pack1-daily-primary','2041-01-15T08:07:00Z','2041-01-15'),'2041-01-15');
});

test('a delivery after its game day ends, or an unknown trigger, generates nothing',()=>{
  // Scheduled for 23:07 on the 15th but delivered after rollover to the 16th.
  assert.equal(dailyTriggerDay('pack1-daily-prebuild','2041-06-16T06:07:00Z','2041-06-16'),null);
  assert.equal(dailyTriggerDay('pack1-daily-primary','2041-06-15T07:07:00Z','2041-06-16'),null);
  assert.equal(dailyTriggerDay('unexpected','2041-06-16T06:07:00Z','2041-06-15'),null);
});

test('every Daily scheduler definition has a handler slot and both UTC hours',()=>{
  const daily=NEON_SCHEDULERS.filter(row=>row.function_path==='/internal/daily-generation');
  assert.deepEqual(daily.map(row=>row.name).sort(),[...DAILY_TRIGGER_NAMES].sort());
  for(const row of daily) {
    const slot=DAILY_TRIGGERS.get(row.name);
    const [minute,hours]=row.schedule.cron.split(' ');
    assert.equal(Number(minute),slot.minute,row.name);
    // The two UTC hours are the PDT and PST offsets of the Pacific hour.
    assert.deepEqual(hours.split(',').map(Number),[(slot.hour+7)%24,(slot.hour+8)%24],row.name);
  }
});
