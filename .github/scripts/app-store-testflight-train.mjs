// Read-only preflight against Apple's current app, public version and TestFlight train inventory.
const intendedAppId = '6814318676';
const intendedBundle = 'pro.packone.app';
const publishedStates = new Set([
  'READY_FOR_SALE', 'READY_FOR_DISTRIBUTION', 'DEVELOPER_REMOVED_FROM_SALE', 'REMOVED_FROM_SALE',
]);
const editableStates = new Set(['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW']);

function parts(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error('Invalid iOS marketing version in train inventory.');
  }
  const result = version.split('.').map(Number);
  if (!result.every(Number.isSafeInteger)) throw new Error('Unsupported iOS marketing version.');
  return [result[0], result[1], result[2] ?? 0];
}

function compare(a, b) {
  const x = parts(a), y = parts(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

async function readAll(read, path, expectedPath) {
  const records = [];
  const seen = new Set();
  while (path) {
    const url = new URL(path, 'https://api.appstoreconnect.apple.com');
    if (url.origin !== 'https://api.appstoreconnect.apple.com' || url.pathname !== expectedPath ||
        seen.has(url.href) || seen.size >= 100) {
      throw new Error('Unexpected App Store Connect inventory pagination.');
    }
    seen.add(url.href);
    const document = await read(url.pathname + url.search);
    if (!Array.isArray(document?.data)) throw new Error('Malformed App Store Connect version inventory.');
    records.push(...document.data);
    path = document.links?.next ?? '';
  }
  return records;
}

export async function verifyTestFlightTrain(read, appId, target) {
  parts(target);
  if (appId !== intendedAppId) throw new Error('Wrong Pack One app.');
  const appPath = `/v1/apps/${appId}`;
  const [app, rawVersions, rawTrains] = await Promise.all([
    read(`${appPath}?fields%5Bapps%5D=bundleId`),
    readAll(read, `${appPath}/appStoreVersions?filter%5Bplatform%5D=IOS&limit=200`, `${appPath}/appStoreVersions`),
    readAll(read, `${appPath}/preReleaseVersions?limit=200`, `${appPath}/preReleaseVersions`),
  ]);
  if (app?.data?.id !== appId || app.data.attributes?.bundleId !== intendedBundle) {
    throw new Error('App Store Connect did not return the expected Pack One identity.');
  }
  const versions = rawVersions.filter(row => row?.attributes?.platform === 'IOS').map(row => ({
    version: row.attributes.versionString,
    state: row.attributes.appVersionState ?? row.attributes.appStoreState,
  }));
  const published = versions.filter(v => publishedStates.has(v.state)).sort((a,b) => compare(b.version,a.version));
  if (!published.length || compare(target, published[0].version) <= 0) {
    throw new Error('The TestFlight version must be newer than the latest published iOS version.');
  }
  const same = versions.filter(v => compare(v.version,target) === 0);
  if (same.length > 1 || versions.some(v => compare(v.version,target) > 0) ||
      same.some(v => !editableStates.has(v.state))) {
    throw new Error('A newer or non-editable App Store version exists; confirm a safe TestFlight train.');
  }
  const trains = rawTrains.filter(row => row?.attributes?.platform === 'IOS').map(row => row.attributes.version);
  const matching = trains.filter(v => compare(v,target) === 0);
  if (matching.length > 1 || trains.some(v => compare(v,target) > 0)) {
    throw new Error('A newer or conflicting TestFlight train exists; do not upload this build.');
  }
  return { target, publishedVersion: published[0].version, existingTestFlightTrain: matching.length === 1 };
}
