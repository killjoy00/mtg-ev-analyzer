import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const [growth,draft]=await Promise.all([
  readFile(new URL('../growth.mjs',import.meta.url),'utf8'),
  readFile(new URL('../draft-run-product.mjs',import.meta.url),'utf8'),
]);

test('account access renders one contextual email mode with explicit Google continue copy',()=>{
  assert.match(growth,/\$\{providerVerb\} with Google/);
  const render=growth.slice(growth.indexOf('export async function renderAccount'),growth.indexOf('function shareCompletedAnalytics'));
  assert.doesNotMatch(render,/account-columns/,'auth screen must not render both email columns');
  assert.match(render,/validatingDaily\|\|upgradingElite\|\|activatingPatreon\?'signup':'signin'/);
  assert.match(render,/intent==='patreon-activate'/);
  assert.match(render,/hasPatreonActivationIntent\(\)/);
  assert.match(render,/rememberPatreonActivation\(source\)/);
  assert.match(render,/New to Pack One\? .*Create account/);
  assert.match(render,/Already have an account\? .*Sign in/);
});

test('Google errors have an independent surface and account analytics keep source',()=>{
  assert.match(growth,/id="account-google-error"/);
  assert.doesNotMatch(growth,/#account-signin \.form-error/);
  assert.match(growth,/event\('auth_sign_up',\{source\}\)/);
  assert.match(growth,/event\('auth_sign_in',\{source\}\)/);
  assert.match(growth,/event\('daily_score_validated',\{source\}\)/);
});

test('verification-required signup offers resend and expired-link recovery',()=>{
  assert.match(growth,/We sent a verification link to/);
  assert.doesNotMatch(growth,/Check your email\. We sent a verification link/);
  assert.match(growth,/Verification links expire after 15 minutes/);
  assert.match(growth,/account-verification-success/);
  assert.match(growth,/account-verification-resend/);
  assert.match(growth,/requestVerificationEmail\(data\.email\)/);
  assert.match(growth,/renderVerificationRecovery/);
  assert.match(growth,/status==='verify'/);
  assert.match(growth,/auth_verification_failed/);
  assert.match(growth,/auth_verification_completed/);
  assert.match(growth,/account-verification-signin/);
  assert.match(growth,/accountAuthCompleted\(auth\)/);
  assert.match(growth,/EMAIL_NOT_VERIFIED/);
  assert.match(growth,/account-signin-verification-resend/);
  assert.match(growth,/Send a new verification link/);
  assert.match(growth,/setVerificationRequestStatus/);
  assert.match(growth,/VERIFICATION_COOLDOWN/);
  assert.match(growth,/You just asked for a link/);
  assert.doesNotMatch(growth.slice(growth.indexOf('function formMarkup'),growth.indexOf('async function openEliteLanding')),/Display name<input/);
  assert.match(growth,/id="account-ready"/);
  assert.match(growth,/Shown on Daily leaderboards and your public profile\./);
  assert.match(growth,/name="email" autocomplete="username"/);
  assert.match(growth,/Your account is ready\./);
  assert.match(growth,/account-ready-skip/);
  assert.match(growth,/linked\?\.newlyClaimed/);
});

test('Daily auth preserves origin and returns to the completed result',()=>{
  assert.match(draft,/const id=run\.id;[\s\S]*?if\(run\?\.id!==id\|\|run\.day!==gameDateKey\(\)\)[\s\S]*?validateDailyRunId:id,source/);
  assert.match(draft,/addScore\('daily_result'\)/);
  assert.match(draft,/addScore\('daily_set_complete'\)/);
  assert.match(draft,/hasAccountSession\(\)\?'Add score to leaderboard':'Sign in to add score'/);
  assert.match(draft,/Signed in\.<\/strong> Add this score to today’s leaderboard/);
  assert.match(draft,/export async function returnToValidatedDaily/);
  assert.match(draft,/Score added to today's leaderboard/);
  assert.match(draft,/View leaderboard/);
  assert.match(growth,/returnToValidatedDaily\(validationRunId,linked,source\)/);
});
