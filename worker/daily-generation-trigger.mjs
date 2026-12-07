import {zonedDateTime} from './neon-trigger.mjs';
import {GAME_TIME_ZONE} from '../game-date.mjs';

// Each named Neon trigger works at one Pacific wall-clock time. The prebuild
// pair creates the next game day's Dailies an hour before rollover, so the
// first player after midnight reads a stored schedule instead of generating
// it. The midnight pair stays as an idempotent backstop, and player requests
// remain the last fallback.
export const DAILY_TRIGGERS=new Map([
  ['pack1-daily-prebuild',Object.freeze({hour:23,minute:7,dayOffset:1})],
  ['pack1-daily-prebuild-retry',Object.freeze({hour:23,minute:37,dayOffset:1})],
  ['pack1-daily-primary',Object.freeze({hour:0,minute:7,dayOffset:0})],
  ['pack1-daily-retry',Object.freeze({hour:0,minute:37,dayOffset:0})],
]);
export const DAILY_TRIGGER_NAMES=new Set(DAILY_TRIGGERS.keys());

export function addGameDays(day,days) {
  const date=new Date(day+'T12:00:00Z');
  date.setUTCDate(date.getUTCDate()+days);
  return date.toISOString().slice(0,10);
}

// The game day to generate for this invocation, or null when Neon fired the
// DST-paired UTC hour that is not this trigger's Pacific time, or when the
// delivery arrived after the game day it was scheduled for had ended.
export function dailyTriggerDay(name,scheduledAt,today) {
  const slot=DAILY_TRIGGERS.get(name);
  if(!slot)return null;
  const local=zonedDateTime(scheduledAt,GAME_TIME_ZONE);
  if(local.hour!==slot.hour||local.minute!==slot.minute||local.date!==today)return null;
  return addGameDays(local.date,slot.dayOffset);
}
