import * as SecureStore from 'expo-secure-store';
import { config } from '@/src/config';
import type { MobileSession } from '@/src/storage/session';

async function deviceStore() {
  return config.screenshots.fixtures ? import('@/src/screenshots/storage') : SecureStore;
}


const SHARED_RUN_KEY = 'packone.mobile.shared-run.v1';
const SHARE_ID = /^[a-f0-9]{24}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

type SharedRunRecord = {
  shareId: string;
  runId: string;
  playerId: string;
  /** Null for a run started as a guest. */
  accountUserId: string | null;
};

function playerId(session: MobileSession) {
  const tokenPlayer = session.playerToken.match(/^p1_([a-f0-9-]{36})\./i)?.[1];
  if (!tokenPlayer || !UUID.test(tokenPlayer)) return null;
  if (session.subjectId && (!UUID.test(session.subjectId)
    || session.subjectId.toLowerCase() !== tokenPlayer.toLowerCase())) return null;
  return tokenPlayer.toLowerCase();
}

function accountUserId(session: MobileSession) {
  const id = session.accountUser?.id;
  return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
}

// Shared runs are free to play without an account, so a guest player is a
// complete identity. A signed-in session must still name its account.
function identity(session: MobileSession) {
  const player = playerId(session);
  if (!player) return null;
  if (!session.accountToken) return { player, account: null };
  const account = accountUserId(session);
  return account ? { player, account } : null;
}

function validRecord(value: unknown): value is SharedRunRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<SharedRunRecord>;
  return typeof record.shareId === 'string'
    && SHARE_ID.test(record.shareId)
    && typeof record.runId === 'string'
    && UUID.test(record.runId)
    && typeof record.playerId === 'string'
    && UUID.test(record.playerId)
    && (record.accountUserId === null
      || (typeof record.accountUserId === 'string' && UUID.test(record.accountUserId)));
}

/**
 * Discover this device's last checkpoint only for the player who started it.
 * A guest who then signs in on the same player keeps their run; a run started
 * while signed in stays with that account.
 */
export async function readLatestSharedRunContinuation(session: MobileSession) {
  const current = identity(session);
  if (!current) return null;
  const raw = await (await deviceStore()).getItemAsync(SHARED_RUN_KEY);
  if (!raw) return null;
  try {
    const record: unknown = JSON.parse(raw);
    if (!validRecord(record)) return null;
    if (record.playerId.toLowerCase() !== current.player) return null;
    if (record.accountUserId !== null && record.accountUserId.toLowerCase() !== current.account) return null;
    return { shareId: record.shareId, runId: record.runId.toLowerCase() };
  } catch {
    return null;
  }
}

export async function readSharedRunContinuation(shareId: string, session: MobileSession) {
  if (!SHARE_ID.test(shareId)) return null;
  const saved = await readLatestSharedRunContinuation(session);
  return saved?.shareId === shareId ? saved.runId : null;
}

export async function writeSharedRunContinuation(
  shareId: string,
  runId: string,
  session: MobileSession,
) {
  if (!SHARE_ID.test(shareId) || !UUID.test(runId)) {
    throw new Error('Invalid shared-run continuation.');
  }
  const current = identity(session);
  if (!current) throw new Error('Couldn’t save this shared run. Try again.');
  const record: SharedRunRecord = {
    shareId,
    runId: runId.toLowerCase(),
    playerId: current.player,
    accountUserId: current.account,
  };
  await (await deviceStore()).setItemAsync(SHARED_RUN_KEY, JSON.stringify(record), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
}

/**
 * After the server merges a guest into an existing account, the guest's saved
 * run belongs to that account's player. A run saved while signed in, or by any
 * other guest, is left alone.
 */
export async function carrySharedRunToAccount(guest: MobileSession, signedIn: MobileSession) {
  const previous = playerId(guest);
  const next = identity(signedIn);
  if (!previous || !next?.account || previous === next.player) return;
  const store = await deviceStore();
  const raw = await store.getItemAsync(SHARED_RUN_KEY);
  if (!raw) return;
  let record: unknown;
  try { record = JSON.parse(raw); } catch { return; }
  if (!validRecord(record) || record.accountUserId !== null || record.playerId.toLowerCase() !== previous) return;
  await store.setItemAsync(SHARED_RUN_KEY, JSON.stringify({
    ...record, playerId: next.player, accountUserId: next.account,
  }), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
}

export async function clearSharedRunContinuation() {
  await (await deviceStore()).deleteItemAsync(SHARED_RUN_KEY);
}
