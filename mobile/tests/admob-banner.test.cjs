const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const Renderer = require('react-test-renderer');
const { compileModule } = require('./support/compile-module.cjs');
const { act } = Renderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const drain = () => new Promise(resolve => setImmediate(resolve));
const host = name => function MockNativeHost(props) { return React.createElement(name, props, props.children); };

test('Daily-home monetization is mutually exclusive and fails closed', () => {
  const { dailyHomePromotion } = compileModule('src/ads/placement.ts', {});
  assert.equal(dailyHomePromotion(null, true), 'none');
  assert.equal(dailyHomePromotion(false, true), 'none');
  assert.equal(dailyHomePromotion(true, true), 'admob');
  assert.equal(dailyHomePromotion(true, false, 'ios'), 'none', 'iOS never falls back to TCGplayer');
  assert.equal(dailyHomePromotion(true, false, 'android'), 'affiliate', 'Android keeps its existing home slot');
  assert.equal(dailyHomePromotion(true, true, 'ios'), 'admob');
  assert.equal(dailyHomePromotion(false, false, 'android'), 'none');
  for (const platform of ['ios', 'android']) {
    assert.equal(dailyHomePromotion(true, true, platform, true), 'direct');
    assert.equal(dailyHomePromotion(true, false, platform, true), 'direct');
    assert.equal(dailyHomePromotion(true, true, platform, null), 'none');
    assert.equal(dailyHomePromotion(true, false, platform, null), 'none');
    assert.equal(dailyHomePromotion(false, true, platform, true), 'none');
  }
});

async function fixture(t, { consent, storedConsent, eligible = false, enabled = true, initError, att = 'granted', platform = 'ios', visible = true, slotVisible = true, width } = {}) {
  const calls = [];
  const diagnostics = [];
  const onStatus = event => diagnostics.push(event);
  const native = {
    Platform: { OS: platform },
    Pressable: host('Pressable'),
    Text: host('Text'),
    View: host('View'),
    StyleSheet: { create: x => x },
  };
  const ads = {
    __esModule: true,
    BannerAd: host('BannerAd'),
    BannerAdSize: { BANNER: 'BANNER', ANCHORED_ADAPTIVE_BANNER: 'ANCHORED_ADAPTIVE_BANNER' },
    MaxAdContentRating: { G: 'G' },
    AdsConsent: {
      gatherConsent: async () => {
        calls.push('consent');
        return consent ? consent() : { canRequestAds: true, privacyOptionsRequirementStatus: 'NOT_REQUIRED' };
      },
      showPrivacyOptionsForm: async () => { calls.push('privacy'); },
      getConsentInfo: async () => { calls.push('cached-consent'); return storedConsent ? storedConsent() : { canRequestAds: true, privacyOptionsRequirementStatus: 'NOT_REQUIRED' }; },
    },
    default: () => ({
      setRequestConfiguration: async options => {
        assert.equal(options.maxAdContentRating, 'G');
        calls.push('configure');
      },
      initialize: async () => { calls.push('initialize'); if (initError) throw initError; },
    }),
  };
  const { AdMobDailyBanner } = compileModule('src/components/AdMobDailyBanner.tsx', {
    'react-native': native,
    'react-native-google-mobile-ads': ads,
    'expo-tracking-transparency': {
      getTrackingPermissionsAsync: async () => {
        calls.push('att-check');
        return { status: att, granted: att === 'granted' };
      },
      requestTrackingPermissionsAsync: async () => { throw Error('Pack One must not prompt for ATT'); },
    },
    '@/src/components/Text': { Text: host('Text') },
    '@/src/config': { config: { adMob: { iosEnabled: enabled && platform === 'ios', androidEnabled: enabled && platform === 'android',
      iosBannerUnitId: 'ca-app-pub-3940256099942544/2934735716',
      androidBannerUnitId: 'ca-app-pub-3940256099942544/6300978111' }, screenshots: { fixtures: false } } },
    '@/src/theme': { colors: {}, spacing: { sm: 8, md: 16 } },
  });
  let root;
  let props = { eligible, visible, slotVisible, width, onStatus };
  await act(async () => { root = Renderer.create(React.createElement(AdMobDailyBanner, props)); await drain(); });
  t.after(async () => { await act(async () => root.unmount()); });
  const update = async changes => {
    props = { ...props, ...changes };
    await act(async () => { root.update(React.createElement(AdMobDailyBanner, props)); await drain(); await drain(); });
  };
  return {
    calls, diagnostics, root, update,
    setEligible: value => update({ eligible: value }),
  };
}

test('AdMob never requests consent or loads an ad before membership eligibility', async t => {
  const h = await fixture(t);
  assert.deepEqual(h.calls, []);
  assert.equal(h.root.toJSON(), null);
  await h.setEligible(true);
  assert.deepEqual(h.calls, ['consent', 'att-check', 'configure', 'initialize']);
  const banners = h.root.root.findAllByType('BannerAd');
  assert.equal(banners.length, 1);
  assert.equal(banners[0].props.requestOptions.requestNonPersonalizedAdsOnly, true);
  await h.setEligible(false);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
});

test('both platforms use measured adaptive width and preserve the native banner on same-session refresh', async t => {
  for (const platform of ['ios', 'android']) {
    const h = await fixture(t, { eligible: true, platform, visible: false, slotVisible: false, width: 0 });
    assert.deepEqual(h.calls, []);
    await h.update({ visible: true, width: 328 });
    assert.deepEqual(h.calls, [], 'offscreen slot must not start a request');
    await h.update({ slotVisible: true });
    const banner = h.root.root.findByType('BannerAd');
    assert.equal(banner.props.size, 'ANCHORED_ADAPTIVE_BANNER');
    assert.equal(banner.props.width, 328);
    await act(async () => banner.props.onAdLoaded());
    await act(async () => banner.props.onAdImpression());
    assert.equal(h.diagnostics.at(-1).stage, 'banner-impression');
    await h.update({ visible: false });
    assert.equal(h.root.root.findByType('BannerAd'), banner, 'retain rather than destroy the native view');
    const wrapper = h.root.root.findAllByType('View').find(node => node.props.accessibilityLabel === 'Advertisement');
    assert.equal(wrapper.props.importantForAccessibility, 'no-hide-descendants');
    await h.update({ visible: true, slotVisible: true });
    assert.equal(h.root.root.findByType('BannerAd'), banner);
    assert.equal(h.calls.filter(call => call === 'initialize').length, 1);
    assert.equal(h.diagnostics.filter(event => event.stage === 'banner-requested').length, 1);
    await h.setEligible(false);
    assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  }
});

test('retained banner cannot reappear after consent is withdrawn during a hidden visit', async t => {
  const h = await fixture(t, { eligible: true, storedConsent: async () => ({ canRequestAds: false }) });
  await h.update({ visible: false });
  await h.update({ visible: true });
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  assert.equal(h.diagnostics.at(-1).stage, 'consent-blocked');
  assert.equal(h.diagnostics.filter(event => event.stage === 'banner-requested').length, 1);
});

test('privacy options invalidate cached banner generations until all pending forms finish', () => {
  const { getAdPrivacyRevision, subscribeAdPrivacyRevision, beginAdPrivacyChange } = compileModule('src/ads/privacyRevision.ts', {});
  const snapshots = [];
  const unsubscribe = subscribeAdPrivacyRevision(() => snapshots.push(getAdPrivacyRevision()));
  const a = beginAdPrivacyChange();
  const b = beginAdPrivacyChange();
  assert.equal(getAdPrivacyRevision().changing, true);
  a();
  assert.equal(getAdPrivacyRevision().changing, true);
  b();
  b();
  assert.equal(getAdPrivacyRevision().changing, false);
  assert.deepEqual(snapshots.map(x => x.revision), [1, 2, 3, 4]);
  unsubscribe();
  const c = beginAdPrivacyChange(); c();
  assert.equal(snapshots.length, 4);
});

test('transient banner failure retries only while visible, after fresh consent, with bounded backoff', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await fixture(t, { eligible: true });
  const fail = async () => act(async () => h.root.root.findByType('BannerAd').props.onAdFailedToLoad({ code: 'googleMobileAds/error-code-no-fill' }));
  const advance = async ms => act(async () => { t.mock.timers.tick(ms); await drain(); await drain(); });
  await fail();
  await h.update({ visible: false });
  await advance(600_000);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  await h.update({ visible: true, slotVisible: false });
  await advance(600_000);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  await h.update({ slotVisible: true });
  const consentChecksBeforeRetry = h.calls.filter(call => call === 'cached-consent').length;
  await advance(59_999);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  await advance(1);
  assert.equal(h.calls.filter(call => call === 'cached-consent').length, consentChecksBeforeRetry + 1);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 1);
  await fail();
  await advance(120_000);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 1);
  await fail();
  await advance(240_000);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 1);
  await fail();
  await advance(600_000);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  assert.equal(h.diagnostics.filter(event => event.stage === 'banner-requested').length, 4);
  assert.equal(h.calls.filter(call => call === 'initialize').length, 1);
});

test('retry cannot bypass withdrawn consent or a permanent request error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await fixture(t, { eligible: true, storedConsent: async () => ({ canRequestAds: false }) });
  await act(async () => h.root.root.findByType('BannerAd').props.onAdFailedToLoad({ code: 'googleMobileAds/error-code-network-error' }));
  await act(async () => { t.mock.timers.tick(60_000); await drain(); });
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  assert.equal(h.diagnostics.at(-1).stage, 'consent-blocked');
  const permanent = await fixture(t, { eligible: true });
  await act(async () => permanent.root.root.findByType('BannerAd').props.onAdFailedToLoad({ code: 'googleMobileAds/error-code-invalid-request' }));
  await act(async () => { t.mock.timers.tick(600_000); await drain(); });
  assert.equal(permanent.calls.includes('cached-consent'), false);
  assert.equal(permanent.root.root.findAllByType('BannerAd').length, 0);
});

test('denied UMP permission prevents SDK initialization and ad load', async t => {
  const h = await fixture(t, { eligible: true, consent: async () =>
    ({ canRequestAds: false, privacyOptionsRequirementStatus: 'NOT_REQUIRED' }) });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(h.calls, ['consent']);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
});

test('becoming ad-free during UMP consent prevents late SDK initialization', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const h = await fixture(t, { eligible: true, consent: () => pending });
  await h.setEligible(false);
  await act(async () => {
    finish({ canRequestAds: true, privacyOptionsRequirementStatus: 'NOT_REQUIRED' });
    await drain(); await drain();
  });
  assert.deepEqual(h.calls, ['consent']);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
});

test('privacy-options requirement is visible alongside eligible ads', async t => {
  const h = await fixture(t, { eligible: true, consent: async () =>
    ({ canRequestAds: true, privacyOptionsRequirementStatus: 'REQUIRED' }) });
  await act(async () => { await drain(); await drain(); });
  const button = h.root.root.findAllByType('Pressable').find(x => x.props.accessibilityLabel === 'Ad privacy choices');
  assert.ok(button);
  await act(async () => { button.props.onPress(); await drain(); await drain(); });
  assert.ok(h.calls.includes('privacy'));
});

for (const att of ['denied', 'restricted']) {
  test(`iOS ATT ${att}: UMP-eligible guests get a non-personalized banner without an ATT prompt`, async t => {
    const h = await fixture(t, { eligible: true, att });
    await act(async () => { await drain(); await drain(); });
    assert.deepEqual(h.calls, ['consent', 'att-check', 'configure', 'initialize']);
    const banners = h.root.root.findAllByType('BannerAd');
    assert.equal(banners.length, 1);
    assert.equal(banners[0].props.requestOptions.requestNonPersonalizedAdsOnly, true);
  });
}

test('undetermined iOS ATT never prompts and requests only non-personalized ads', async t => {
  const h = await fixture(t, { eligible: true, att: 'undetermined' });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(h.calls, ['consent', 'att-check', 'configure', 'initialize']);
  const banners = h.root.root.findAllByType('BannerAd');
  assert.equal(banners.length, 1);
  assert.equal(banners[0].props.requestOptions.requestNonPersonalizedAdsOnly, true);
});

test('UMP refresh failure reuses only previously permitted consent', async t => {
  const h = await fixture(t, {
    eligible: true,
    consent: async () => { throw Error('offline'); },
    storedConsent: async () => ({ canRequestAds: true, privacyOptionsRequirementStatus: 'NOT_REQUIRED' }),
  });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(h.calls, ['consent', 'cached-consent', 'att-check', 'configure', 'initialize']);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 1);
  assert.ok(h.diagnostics.some(event => event.consent === 'reused'));
});

test('UMP refresh failure cannot bypass missing or denied previous consent', async t => {
  const h = await fixture(t, {
    eligible: true,
    consent: async () => { throw Error('offline'); },
    storedConsent: async () => ({ canRequestAds: false, privacyOptionsRequirementStatus: 'NOT_REQUIRED' }),
  });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(h.calls, ['consent', 'cached-consent']);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  assert.equal(h.diagnostics.at(-1).stage, 'consent-error');
});

test('AdMob initialization failure is diagnosed without exposing raw error messages', async t => {
  const h = await fixture(t, {
    eligible: true, initError: { code: 'googleMobileAds/error-code-internal', message: 'personal-data-must-not-leak' },
  });
  await act(async () => { await drain(); await drain(); });
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  assert.equal(h.diagnostics.at(-1).stage, 'sdk-error');
  assert.equal(h.diagnostics.at(-1).code, 'googleMobileAds/error-code-internal');
  assert.doesNotMatch(JSON.stringify(h.diagnostics), /personal-data-must-not-leak/);
});

test('Google no-fill and banner load states are visible without duplicate ad requests', async t => {
  const h = await fixture(t, { eligible: true });
  await act(async () => { await drain(); await drain(); });
  const banner = h.root.root.findByType('BannerAd');
  await act(async () => { banner.props.onAdLoaded(); });
  assert.equal(h.diagnostics.at(-1).stage, 'banner-loaded');
  await act(async () => { banner.props.onAdFailedToLoad({ code: 'googleMobileAds/error-code-no-fill', message: 'sensitive-data' }); });
  assert.equal(h.diagnostics.at(-1).stage, 'banner-no-fill');
  assert.equal(h.diagnostics.at(-1).code, 'googleMobileAds/error-code-no-fill');
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0);
  assert.doesNotMatch(JSON.stringify(h.diagnostics), /sensitive-data/);
  assert.equal(h.calls.filter(call => call === 'initialize').length, 1);
});

test('unknown ad failure formats are redacted in diagnostics', async t => {
  const h = await fixture(t, { eligible: true });
  await act(async () => { await drain(); await drain(); });
  const banner = h.root.root.findByType('BannerAd');
  await act(async () => { banner.props.onAdFailedToLoad({ code: 'private:user@mail.com' }); });
  assert.equal(h.diagnostics.at(-1).stage, 'banner-error');
  assert.equal(h.diagnostics.at(-1).code, 'unknown');
});

test('disabled AdMob never starts UMP or the SDK', async t => {
  const h = await fixture(t, { eligible: true, enabled: false });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(h.calls, []);
  assert.equal(h.root.toJSON(), null);
});


test('Android banner uses adaptive sizing and consent, without iOS ATT', async t => {
  const h = await fixture(t, { eligible: true, platform: 'android' });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(h.calls, ['consent', 'configure', 'initialize']);
  const banner = h.root.root.findByType('BannerAd');
  assert.equal(banner.props.size, 'ANCHORED_ADAPTIVE_BANNER');
  assert.equal(banner.props.unitId, 'ca-app-pub-3940256099942544/6300978111');
  assert.equal(banner.props.requestOptions.requestNonPersonalizedAdsOnly, true);
  await h.setEligible(false);
  assert.equal(h.root.root.findAllByType('BannerAd').length, 0,
    'ad-free account changes must immediately unmount the Android ad');
});

test('Android denied consent and disabled flag never start Google ads', async t => {
  const denied = await fixture(t, {
    platform: 'android', eligible: true,
    consent: async () => ({ canRequestAds: false, privacyOptionsRequirementStatus: 'NOT_REQUIRED' }),
  });
  await act(async () => { await drain(); await drain(); });
  assert.deepEqual(denied.calls, ['consent']);
  assert.equal(denied.root.root.findAllByType('BannerAd').length, 0);
  const disabled = await fixture(t, { platform: 'android', eligible: true, enabled: false });
  assert.deepEqual(disabled.calls, []);
  assert.equal(disabled.root.toJSON(), null);
});

test('Android live AdMob manifest audit requires opted-in real IDs and advertising ID disclosure', () => {
  const { spawnSync } = require('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'packone-android-admob-'));
  const appId = 'ca-app-pub-1234567890123456~0123456789';
  const bannerId = 'ca-app-pub-1234567890123456/0123456789';
  const runAudit = ({ enabled = false, adId = false, manifestAppId = appId, envAppId = appId, envBannerId = bannerId }) => {
    const manifest = [
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="pro.packone.app">',
      adId ? '  <uses-permission android:name="com.google.android.gms.permission.AD_ID" />' : '',
      '  <application>',
      '    <meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="' + manifestAppId + '" />',
      '  </application>',
      '</manifest>',
    ].join('\n');
    const manifestPath = join(dir, 'AndroidManifest.xml');
    const reportPath = join(dir, 'audit.json');
    writeFileSync(manifestPath, manifest);
    const env = { ...process.env, PACKONE_GOOGLE_PLAY_BILLING_NATIVE: '0', PACKONE_ADMOB_ANDROID_ENABLED: enabled ? '1' : '0',
      PACKONE_ADMOB_ANDROID_APP_ID: envAppId, PACKONE_ADMOB_ANDROID_BANNER_ID: envBannerId };
    const result = spawnSync('python3', ['scripts/audit-android-manifest.py', manifestPath, '--output', reportPath], {
      cwd: process.cwd(), env, encoding: 'utf8',
    });
    return { result, report: JSON.parse(readFileSync(reportPath, 'utf8')) };
  };
  try {
    const disabled = runAudit({ enabled: false });
    assert.equal(disabled.result.status, 0, disabled.result.stderr);
    assert.equal(disabled.report.android_admob_enabled, false);
    const undeclared = runAudit({ enabled: false, adId: true });
    assert.notEqual(undeclared.result.status, 0);
    assert.ok(undeclared.report.forbidden_permissions_present.includes('com.google.android.gms.permission.AD_ID'));

    const enabled = runAudit({ enabled: true, adId: true });
    assert.equal(enabled.result.status, 0, enabled.result.stderr);
    assert.equal(enabled.report.android_admob_enabled, true);
    assert.equal(enabled.report.android_admob_app_id_matches, true);
    assert.deepEqual(enabled.report.android_admob_policy_errors, []);

    const wrongApp = runAudit({ enabled: true, adId: true, manifestAppId: 'ca-app-pub-3940256099942544~3347511713' });
    assert.notEqual(wrongApp.result.status, 0);
    assert.match(wrongApp.result.stderr, /App ID does not match/);
    const missingAdId = runAudit({ enabled: true, adId: false });
    assert.notEqual(missingAdId.result.status, 0);
    assert.match(missingAdId.result.stderr, /missing the expected AD_ID/);
    const demoIds = runAudit({ enabled: true, adId: true,
      envAppId: 'ca-app-pub-3940256099942544~3347511713',
      envBannerId: 'ca-app-pub-3940256099942544/6300978111',
      manifestAppId: 'ca-app-pub-3940256099942544~3347511713' });
    assert.notEqual(demoIds.result.status, 0);
    assert.match(demoIds.result.stderr, /non-demo App ID/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Play Billing manifest audit independently enforces opt-in, billing permission, and store identity', () => {
  const { spawnSync }=require('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync, rmSync }=require('node:fs');
  const { tmpdir }=require('node:os');
  const { join }=require('node:path');
  const dir=mkdtempSync(join(tmpdir(),'packone-play-manifest-'));
  try {
    const audit=(mode,billing,packageName='pro.packone.app')=>{
      const manifest=join(dir,'AndroidManifest.xml'),report=join(dir,'audit.json');
      writeFileSync(manifest,'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="'+packageName+'">'+
        (billing?'<uses-permission android:name="com.android.vending.BILLING" />':'')+'<application /></manifest>');
      const run=spawnSync('python3',['scripts/audit-android-manifest.py',manifest,'--output',report],{
        cwd:process.cwd(),env:{...process.env,PACKONE_GOOGLE_PLAY_BILLING_NATIVE:mode,PACKONE_ADMOB_ANDROID_ENABLED:'0'},encoding:'utf8',
      });
      return {run,report:JSON.parse(readFileSync(report,'utf8'))};
    };
    assert.equal(audit('0',false).run.status,0);
    assert.notEqual(audit('0',true).run.status,0);
    assert.equal(audit('1',true).run.status,0);
    assert.match(audit('1',false).run.stderr,/missing billing permission/);
    assert.match(audit('1',true,'pro.packone.preview').run.stderr,/store package/);
    assert.notEqual(audit('unexpected',false).run.status,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
