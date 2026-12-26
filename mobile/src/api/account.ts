import { ApiError, requestJson } from '@/src/api/client';
import { resetGuestSession } from '@/src/api/guest';
import { carrySharedRunToAccount } from '@/src/storage/sharedRun';
import {
  clearSession,
  writeSession,
  readSession,
  type MobileAccountUser,
  type MobileSession,
} from '@/src/storage/session';

export type AccountState = {
  user: MobileAccountUser;
  session: { expiresAt?: string };
  credentials: { password: boolean; google: boolean; apple: boolean };
  deletion: {
    enabled: boolean;
    available: boolean;
    googleOnly: boolean;
    socialOnly?: boolean;
    method: 'password' | 'email' | 'apple' | null;
  };
};

export type LinkState = {
  ok: boolean;
  merged: boolean;
  newlyClaimed?: boolean;
  validatedDailyScore: boolean;
  playerId: string;
  token: string;
  displayName: string;
  profileKey?: string | null;
  email?: string | null;
  rankingIdentity?: { eligible: boolean; reason?: string | null };
};

export type MobileAuthResponse = {
  user: MobileAccountUser;
  session: { token: string; expiresAt?: string };
  linked: LinkState;
};

export type SignupResponse =
  | MobileAuthResponse
  | { ok: boolean; verificationRequired: true; user?: MobileAccountUser | null };

function isMobileAuthResponse(value: SignupResponse): value is MobileAuthResponse {
  return 'session' in value && typeof value.session?.token === 'string';
}

async function persistAccount(result: MobileAuthResponse, current: MobileSession) {
  const next: MobileSession = {
    playerToken: result.linked.token,
    subjectId: result.linked.playerId,
    accountToken: result.session.token,
    accountExpiresAt: result.session.expiresAt,
    accountUser: result.user,
  };
  const previous=await readSession();
  if(previous?.accountToken&&previous.accountUser?.id&&previous.accountUser.id!==result.user.id){
    // Revoke the old per-device account session, not just its current token row:
    // a late registration request using that session must also become invalid.
    try {
      await requestJson('/growth/v1/mobile/account/signout',{
        method:'POST',mobileSessionToken:previous.playerToken,mobileAccountToken:previous.accountToken,body:{},
      });
    }catch(error){
      if(!(error&&typeof error==='object'&&'status' in error&&error.status===401))
        throw Error('Could not revoke the previous account session. Retry switching accounts.');
    }
    const {clearLocalReminderConsent}=await import('@/src/api/reminders');
    await clearLocalReminderConsent();
  }
  // Signing in to an existing account moves the guest's runs to that account's
  // player. Keep "Your last shared run" pointing at the run before listeners
  // reload; losing the shortcut must never fail the sign-in itself.
  if (result.linked.merged) await carrySharedRunToAccount(current, next).catch(() => undefined);
  await writeSession(next);
  return next;
}

export async function signInWithEmail(
  current: MobileSession,
  email: string,
  password: string,
  validateDailyRunId?: string,
) {
  const result = await requestJson<MobileAuthResponse>('/growth/v1/mobile/account/signin', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: { email, password, validateDailyRunId },
  });
  return { result, session: await persistAccount(result, current) };
}

export async function signUpWithEmail(
  current: MobileSession,
  email: string,
  password: string,
  validateDailyRunId?: string,
) {
  const result = await requestJson<SignupResponse>('/growth/v1/mobile/account/signup', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: { email, password, validateDailyRunId },
  });
  if (!isMobileAuthResponse(result)) return { result, session: null };
  return { result, session: await persistAccount(result, current) };
}

export function linkMobileAccount(
  session: MobileSession,
  validateDailyRunId?: string,
) {
  if (!session.accountToken) throw new Error('Sign in before linking your Pack One account.');
  return requestJson<LinkState>('/growth/v1/mobile/account/link', {
    method: 'POST',
    mobileSessionToken: session.playerToken,
    mobileAccountToken: session.accountToken,
    body: validateDailyRunId ? { validateDailyRunId } : {},
  });
}

export async function startGoogleSignIn(current: MobileSession) {
  return requestJson<{ url: string }>('/growth/v1/mobile/account/google/start', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: {},
  });
}

export async function finishGoogleSignIn(
  current: MobileSession,
  handoffToken: string,
  validateDailyRunId?: string,
) {
  const result = await requestJson<MobileAuthResponse>('/growth/v1/mobile/account/google/finish', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: { handoffToken, validateDailyRunId },
  });
  return { result, session: await persistAccount(result, current) };
}

export async function startAppleSignIn(current: MobileSession) {
  return requestJson<{ flowToken: string; url: string }>('/growth/v1/mobile/account/apple/start', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: {},
  });
}

export async function finishAppleSignIn(
  current: MobileSession,
  handoffToken: string,
  validateDailyRunId?: string,
) {
  const result = await requestJson<MobileAuthResponse>('/growth/v1/mobile/account/apple/finish', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: { handoffToken, validateDailyRunId },
  });
  return { result, session: await persistAccount(result, current) };
}

export async function finishNativeAppleSignIn(
  current: MobileSession,
  credential: {
    flowToken: string;
    identityToken: string;
    authorizationCode: string;
    firstName?: string | null;
    lastName?: string | null;
  },
  validateDailyRunId?: string,
) {
  const result = await requestJson<MobileAuthResponse>('/growth/v1/mobile/account/apple/native', {
    method: 'POST',
    mobileSessionToken: current.playerToken,
    body: { ...credential, validateDailyRunId },
  });
  return { result, session: await persistAccount(result, current) };
}

export function requestMobilePasswordReset(session: MobileSession, email: string) {
  return requestJson<{ ok: boolean; message: string }>('/growth/v1/mobile/account/request-password-reset', {
    method: 'POST',
    mobileSessionToken: session.playerToken,
    body: { email },
  });
}

export function requestMobileVerificationEmail(session: MobileSession, email: string) {
  return requestJson<{ ok: boolean; message: string }>('/growth/v1/mobile/account/send-verification-email', {
    method: 'POST',
    mobileSessionToken: session.playerToken,
    body: { email },
  });
}

export function resetMobilePassword(session: MobileSession, token: string, newPassword: string) {
  return requestJson<{ ok: boolean }>('/growth/v1/mobile/account/reset-password', {
    method: 'POST',
    mobileSessionToken: session.playerToken,
    body: { token, newPassword },
  });
}

export function changeMobilePassword(session: MobileSession, currentPassword: string, newPassword: string) {
  if (!session.accountToken) throw new Error('Sign in before changing your password.');
  return requestJson<{ ok: boolean; signedOut: boolean }>('/growth/v1/mobile/account/password-change', {
    method: 'POST',
    mobileSessionToken: session.playerToken,
    mobileAccountToken: session.accountToken,
    body: { currentPassword, newPassword },
  });
}

export async function loadMobileAccount(session: MobileSession) {
  if (!session.accountToken) return null;
  return requestJson<AccountState>('/growth/v1/mobile/account/session', {
    mobileSessionToken: session.playerToken,
    mobileAccountToken: session.accountToken,
  });
}

export async function forgetAccountLocally(session: MobileSession) {
  const {clearLocalReminderConsent}=await import('@/src/api/reminders');
  await clearLocalReminderConsent(session.accountUser?.id);
  return resetGuestSession(session);
}

export async function signOutMobileAccount(session: MobileSession) {
  // The account sign-out endpoint revokes both the session and its reminder
  // routing. A separate device DELETE can reject an expired session and block logout.
  if (session.accountToken) {
    try {
      await requestJson<{ ok: boolean }>('/growth/v1/mobile/account/signout', {
        method: 'POST',
        mobileSessionToken: session.playerToken,
        mobileAccountToken: session.accountToken,
        body: {},
      });
    } catch (error) {
      // An expired or already revoked session is already signed out server-side.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
  }
  return forgetAccountLocally(session);
}

export async function startAppleDeletionVerification(session: MobileSession) {
  if (!session.accountToken) throw new Error('Sign in before deleting your account.');
  return requestJson<{ flowToken: string; url: string }>('/growth/v1/mobile/account/delete/apple/start', {
    method: 'POST',
    mobileSessionToken: session.playerToken,
    mobileAccountToken: session.accountToken,
    body: { confirm: true },
  });
}

export async function finishAppleDeletion(
  session: MobileSession,
  handoffToken: string,
) {
  if (!session.accountToken) throw new Error('Sign in before deleting your account.');
  const result = await requestJson<{ ok: boolean; deletion: 'complete' | 'accepted'; operationId?: string }>(
    '/growth/v1/mobile/account/delete/apple/finish',
    {
      method: 'POST',
      mobileSessionToken: session.playerToken,
      mobileAccountToken: session.accountToken,
      body: { confirm: true, handoffToken },
      timeoutMs: 30_000,
    },
  );
  await clearSession();
  return result;
}

export async function startDeletionVerification(session: MobileSession) {
  if (!session.accountToken) throw new Error('Sign in before deleting your account.');
  return requestJson<{ ok: boolean; verification: string; expiresInSeconds: number }>(
    '/growth/v1/mobile/account/delete/verification/start',
    {
      method: 'POST',
      mobileSessionToken: session.playerToken,
      mobileAccountToken: session.accountToken,
      body: { confirm: true },
    },
  );
}

export async function deleteMobileAccount(
  session: MobileSession,
  proof: { currentPassword?: string; code?: string },
) {
  if (!session.accountToken) throw new Error('Sign in before deleting your account.');
  const result = await requestJson<{ ok: boolean; deletion: 'complete' | 'accepted'; operationId?: string }>(
    '/growth/v1/mobile/account/delete',
    {
      method: 'POST',
      mobileSessionToken: session.playerToken,
      mobileAccountToken: session.accountToken,
      body: { confirm: true, ...proof },
      timeoutMs: 30_000,
    },
  );
  await clearSession();
  return result;
}
