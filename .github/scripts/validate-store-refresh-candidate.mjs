// Preview-only contract: intentionally disconnected from upload workflows.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const draft = JSON.parse(readFileSync(new URL('../pack-one-store-refresh-candidate-en-US.json', import.meta.url), 'utf8'));
assert.equal(draft.status, 'review-only');
assert.equal(draft.locale, 'en-US');
assert.deepEqual(draft.destination, { appleVersion: null, googlePlayEditableListing: null });
assert.deepEqual(draft.approval, { ownerApproved: false, assetsApproved: false, uploadAuthorized: false });
for (const [name, value, max] of [
  ['Apple name', draft.apple.name, 30], ['Apple subtitle', draft.apple.subtitle, 30],
  ['Apple promotional text', draft.apple.promotionalText, 170], ['Apple keywords', draft.apple.keywords, 100],
  ['Apple description', draft.apple.description, 4000], ['Play title', draft.googlePlay.title, 30],
  ['Play short description', draft.googlePlay.shortDescription, 80], ['Play full description', draft.googlePlay.fullDescription, 4000],
]) {
  assert.equal(typeof value, 'string', name);
  assert.ok(value.trim().length > 0 && [...value].length <= max, name + ' character limit');
  console.log(name + ': ' + [...value].length + '/' + max);
}
assert.equal(draft.apple.name, 'Pack One');
assert.doesNotMatch(draft.apple.keywords, /(?:^|[, ])(?:mtg|magic)(?:$|[, ])/i);
for (const desc of [draft.apple.description, draft.googlePlay.fullDescription]) {
  for (const phrase of ['Three new free Dailies every day', 'no account needed', '100 points', 'up to 95 points', 'not win rates', 'free Pack One account', 'Pack One Elite', 'Custom Practice', 'https://packone.pro/terms/']) assert.ok(desc.includes(phrase), phrase);
}
assert.deepEqual(draft.screenshots.platforms, ['iphone', 'ipad', 'android', 'android-seven-inch', 'android-ten-inch']);
assert.deepEqual(draft.screenshots.slots.map(s => s.id), ['pick', 'reveal', 'dailies', 'competition', 'trophy-deck', 'custom-practice', 'stats']);
assert.equal(draft.screenshots.featureGraphic, 'retain-last-verified');
assert.equal(draft.screenshots.subscriptionReview, 'preserve');
assert.ok(draft.screenshots.slots.every(s => s.required && s.status !== 'approved'));
assert.equal(draft.releaseNotes.status, 'draft-pending-exact-version-diff');
console.log('Review-only copy and seven-slot capture contract passed; no store destination or upload authority.');
