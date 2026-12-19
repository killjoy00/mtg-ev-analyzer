import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyTestFlightTrain } from '../.github/scripts/app-store-testflight-train.mjs';

const appId = '6814318676';
const storeRelease = (versionString, appVersionState) => ({ attributes: { platform: 'IOS', versionString, appVersionState } });
const train = version => ({ attributes: { platform: 'IOS', version } });

function readFixture({ stores = [storeRelease('1.9', 'READY_FOR_DISTRIBUTION')], trains = [train('1.9')], bundle = 'pro.packone.app', next } = {}) {
  return async path => {
    if (path.startsWith('/v1/apps/6814318676?')) return { data: { id: appId, attributes: { bundleId: bundle } } };
    if (path.includes('/appStoreVersions?')) return { data: stores, links: { next } };
    if (path.includes('/preReleaseVersions?')) return { data: trains };
    throw new Error('Unexpected preflight path: ' + path);
  };
}

test('admits a first upload on a newer unused iOS train', async () => {
  assert.deepEqual(await verifyTestFlightTrain(readFixture(), appId, '1.9.1'),
    { target: '1.9.1', publishedVersion: '1.9', existingTestFlightTrain: false });
});

test('admits a later build on the same open TestFlight train', async () => {
  const check = await verifyTestFlightTrain(readFixture({ trains: [train('1.9.1')] }), appId, '1.9.1');
  assert.equal(check.existingTestFlightTrain, true);
});

test('rejects the distributed train and newer competing trains or release records', async () => {
  await assert.rejects(verifyTestFlightTrain(readFixture(), appId, '1.9.0'), /newer than/);
  await assert.rejects(verifyTestFlightTrain(readFixture({ trains: [train('1.10')] }), appId, '1.9.1'), /conflicting TestFlight train/);
  await assert.rejects(verifyTestFlightTrain(readFixture({ stores: [
    storeRelease('1.9', 'READY_FOR_DISTRIBUTION'), storeRelease('1.9.1', 'WAITING_FOR_REVIEW'),
  ] }), appId, '1.9.1'), /non-editable/);
});

test('rejects a wrong app and unsafe pagination without following it', async () => {
  await assert.rejects(verifyTestFlightTrain(readFixture({ bundle: 'com.example.other' }), appId, '1.9.1'), /identity/);
  await assert.rejects(verifyTestFlightTrain(readFixture({ next: 'https://example.org/appStoreVersions' }), appId, '1.9.1'), /pagination/);
});
