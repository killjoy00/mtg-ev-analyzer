const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = process.cwd();
const repo = path.resolve(root, '..');

function read(relative) {
  return fs.readFileSync(path.join(repo, relative), 'utf8');
}

test('store screenshot fixture mode is isolated from production builds', () => {
  const config = read('mobile/src/config.ts');
  const appConfig = read('mobile/app.config.ts');
  const client = read('mobile/src/api/client.ts');
  const session = read('mobile/src/storage/session.ts');
  const screenshotFixtures = read('mobile/src/screenshots/fixtures.ts');
  const draftRun = read('mobile/app/draft-run.tsx');
  const versionGate = read('mobile/src/components/VersionGate.tsx');
  const workflow = read('.github/workflows/mobile-store-screenshots.yml');

  assert.match(config, /process\.env\.EXPO_PUBLIC_PACKONE_ENV/);
  assert.match(config, /screenshotFixtures && resolvedEnvironment !== 'preview'/);
  assert.match(config, /Store screenshot fixtures are allowed only in the preview mobile environment/);
  assert.match(appConfig, /preview: 'pro\.packone\.preview'/);
  assert.match(appConfig, /STORE_IDENTIFIER = 'pro\.packone\.app'/);
  assert.match(appConfig, /screenshotFixtures && profile !== 'preview'/);
  assert.match(appConfig, /PACKONE_BUILD_PROFILE=preview/);
  assert.match(client, /if \(config\.screenshots\.fixtures\)/);
  assert.match(session, /if \(config\.screenshots\.fixtures\)/);
  assert.match(screenshotFixtures, /https:\/\/cards\.scryfall\.io\/normal\/front\//);
  assert.doesNotMatch(screenshotFixtures, /name: 'September Season'/);
  assert.doesNotMatch(screenshotFixtures, /api\.scryfall\.com\/cards\/named/);
  assert.match(draftRun, /config\.screenshots\.fixtures[\s\S]*screenshotFeedbackOverride \|\| params\.screenshot === 'feedback'/);
  assert.match(versionGate, /if \(config\.screenshots\.fixtures\) return <>\{children\}<\/>;/);
  assert.match(workflow, /EXPO_PUBLIC_PACKONE_ENV: preview/);
  assert.match(workflow, /EXPO_PUBLIC_PACKONE_SCREENSHOT_FIXTURES: '1'/);
  assert.match(appConfig, /production \|\| screenshotFixtures\s*\? 'Pack One'/);
  // Screenshot-only sample scoring must agree with the product's 100/95 scoring rule.
  assert.match(screenshotFixtures, /selected\.id === 'hero-in-training' \? 95/);
  assert.match(screenshotFixtures, /id: 'hero-in-training', name: 'Hero in Training', support: 0\.46, score: 95/);
  assert.match(screenshotFixtures, /id: 'web-up', name: 'Web Up', support: 0\.24, score: 100/);
  assert.match(draftRun, /tabletPickGrid = windowWidth >= 840/);
  assert.match(draftRun, /tabletPickCard: \{ width: '32%' \}/);
  const practiceScreen = read('mobile/src/screens/practice.tsx');
  assert.match(practiceScreen, /tabletOptionCard: \{/);
  assert.match(practiceScreen, /contentOffset=\{screenshotFocusModes && !tablet/);
  assert.match(workflow, /PACKONE_BUILD_PROFILE: preview/);
  assert.doesNotMatch(
    workflow.slice(0, workflow.indexOf('jobs:')),
    /EXPO_PUBLIC_PACKONE_SCREENSHOT_FIXTURES/,
  );
  assert.match(workflow, /xcodebuild -list -json -workspace/);
  assert.match(workflow, /pro\.packone\.preview/);
  assert.doesNotMatch(workflow, /-scheme PackOne\b/);
  assert.doesNotMatch(workflow, /Release-iphonesimulator\/PackOne\.app/);
  const layout = read('mobile/app/_layout.tsx');
  const screenshotFeedbackRoute = read('mobile/app/store-screenshot-feedback.tsx');
  const iosCapture = read('mobile/scripts/capture-store-screenshots-ios.sh');
  const androidCapture = read('mobile/scripts/capture-store-screenshots-android.sh');
  const androidComposer = read('mobile/scripts/compose-store-screenshots-android.sh');
  const nativeAcceptance = read('mobile/scripts/native-acceptance.py');
  const nativeAcceptanceRoute = read('mobile/app/native-acceptance.tsx');
  assert.match(androidCapture, /adb shell "am start -W -a android\.intent\.action\.VIEW -d '\$url' -p '\$package_name'"/);
  assert.doesNotMatch(androidCapture, /adb shell am start -W -a android\.intent\.action\.VIEW -d "\$url"/);
  assert.match(androidCapture, /capture "02-reveal-comparison" "packone:\/\/store-screenshot-feedback"/);
  assert.match(androidCapture, /screenshot=decision/);
  assert.match(androidCapture, /capture "04-leaderboard" "packone:\/\/native-acceptance\?scenario=store-leaderboard&destination=leaders"/);
  assert.match(androidCapture, /capture "05-practice" "packone:\/\/native-acceptance/);
  assert.match(androidComposer, /See the trophy drafter's pick/);
  assert.match(androidComposer, /See how you stack up/);
  const fixtures = read('mobile/src/screenshots/fixtures.ts');
  assert.match(fixtures, /scenario === 'store-leaderboard'/);
  assert.match(fixtures, /display_name: 'ManaCurve'/);
  assert.match(workflow, /Compose branded Android screenshot layouts/);
  assert.match(androidCapture, /hide_error_dialogs 1/);
  assert.match(androidCapture, /CLOSE_SYSTEM_DIALOGS/);
  assert.match(androidCapture, /uiautomator dump/);
  assert.match(androidCapture, /decision-vs-reveal/);
  assert.match(androidCapture, /reveal-vs-hub/);
  assert.match(androidCapture, /-lavfi ssim/);
  assert.match(androidCapture, /score >= 0\.98/);
  assert.match(androidCapture, /adb shell wm size 1080x1920/);
  assert.match(androidCapture, /adb shell wm density 420/);
  assert.match(androidCapture, /ffmpeg[\s\S]*\.jpg/);
  assert.match(androidCapture, /expected="1080x1920"/);
  assert.match(screenshotFeedbackRoute, /config\.screenshots\.fixtures/);
  assert.match(screenshotFeedbackRoute, /<DraftRunScreen screenshotFeedback \/>/);
  assert.match(draftRun, /screenshotFeedbackOverride/);
  assert.match(layout, /store-screenshot-feedback/);
  assert.match(layout, /if \(!config\.screenshots\.fixtures\) return;/);
  assert.match(layout, /Platform\.OS === 'android'[\s\S]*Linking\.getInitialURL\(\)[\s\S]*packone:\/\/store-screenshot-feedback[\s\S]*router\.replace\('\/store-screenshot-feedback'\)/);
  assert.match(layout, /Settings\.get\('packoneScreenshotScene'\)/);
  assert.match(layout, /scene === 'reveal-comparison'[\s\S]*router\.replace\('\/store-screenshot-feedback'\)/);
  assert.match(layout, /scene === 'daily-hub'[\s\S]*return;/);
  assert.match(iosCapture, /simctl launch "\$udid" "\$bundle_id" -packoneScreenshotScene "\$scene"/);
  assert.match(iosCapture, /for attempt in 1 2 3; do/);
  assert.match(iosCapture, /minimum_bytes=120000/);
  assert.match(iosCapture, /minimum_bytes=180000/);
  assert.match(iosCapture, /stat -f%z/);
  assert.match(iosCapture, /sips -s format jpeg[\s\S]*\.jpg/);
  assert.match(iosCapture, /iphone:1320x2868/);
  assert.match(iosCapture, /capture "04-leaderboard" "acceptance:store-leaderboard:leaders"/);
  assert.match(iosCapture, /capture "05-practice" "acceptance:elite:practice"/);
  assert.match(draftRun, /screenshotFocusCards = config\.screenshots\.fixtures && \(Settings\?\.get\?\.\('packoneScreenshotScene'\)/);
  assert.match(draftRun, /PACKONE_SCREENSHOT_FOCUS/);
  const insights = read('mobile/src/screens/insights.tsx');
  const practice = read('mobile/src/screens/practice.tsx');
  assert.match(insights, /Settings\?\.get\?\.\('packoneScreenshotScene'\) !== 'acceptance:member-insights:insights'/);
  assert.match(insights, /params\.screenshot !== 'store'/);
  assert.match(insights, /onCaptureLayout=\{focusOnReview\}/);
  assert.match(practice, /screenshotFocusModes = config\.screenshots\.fixtures && \(Settings\?\.get\?\.\('packoneScreenshotScene'\)/);
  assert.match(practice, /params\.screenshot === 'store'/);
  assert.match(practice, /contentOffset=\{screenshotFocusModes/);
  const composer = read('mobile/scripts/compose-store-screenshots-ios.swift');
  for (const heading of ['What would you pick?', "See the trophy drafter's pick", 'Three new Dailies every day', 'See how you stack up', 'More drafts. More reps.']) {
    assert.ok(composer.includes(heading));
  }
  assert.match(workflow, /Compose reviewed iOS 1\.4 caption layouts/);
  assert.match(iosCapture, /ipad:2064x2752/);
  assert.doesNotMatch(iosCapture, /simctl openurl/);
  assert.doesNotMatch(iosCapture, /schemeapproval/);
  assert.match(workflow, /Enable KVM for Android emulator when available/);
  assert.match(workflow, /MODE="0666"/);
  assert.match(workflow, /sudo chmod 666 \/dev\/kvm/);
  assert.match(workflow, /emulator-boot-timeout: 900/);
  assert.match(workflow, /Install Android screenshot image tools/);
  assert.match(workflow, /sudo apt-get install -y --no-install-recommends ffmpeg/);
  assert.match(workflow, /command -v ffprobe/);
  assert.match(workflow, /concurrency:[\s\S]*group: mobile-store-screenshots[\s\S]*cancel-in-progress: true/);
  assert.match(workflow, /adb shell service check package/);
  assert.match(workflow, /for attempt in 1 2 3; do/);
  assert.match(workflow, /adb kill-server/);
  for (const destination of ['about', 'support', 'privacy', 'terms', 'terms-licenses', 'how-to', 'account', 'leaders']) {
    assert.match(nativeAcceptanceRoute, new RegExp(`screen === '${destination}'`));
  }
  assert.match(nativeAcceptance, /native-about-support-privacy-terms-and-font-licenses/);
  assert.match(nativeAcceptance, /Show font licenses/);
  assert.match(nativeAcceptance, /'member','home'/);
  assert.match(nativeAcceptance, /'member','leaders'/);
  assert.match(nativeAcceptance, /'member','account'/);
  assert.match(nativeAcceptance, /'guest','terms-licenses'/);
  assert.match(nativeAcceptance, /assert_no_duplicate_tab_header\(logs\)/);
  assert.match(nativeAcceptance, /Redundant native tab header was mounted/);
  assert.match(nativeAcceptance, /require\('help' not in boxes, 'Legacy Help control is still present in the Home brand row'\)/);
  assert.doesNotMatch(nativeAcceptance, /\['title', 'help'\]/);
  assert.doesNotMatch(nativeAcceptance, /\('help', 'row'\)/);
});

test('store screenshot and App Store configuration encode reviewed release decisions', () => {
  const iosStore = read('mobile/src/iap/apple-store.ios.ts');
  const asc = read('.github/scripts/app-store-elite-config.mjs');
  const request = JSON.parse(read('.github/app-store-elite-request.json'));

  assert.match(iosStore, /displayPrice: '\$7\.00'/);
  assert.match(asc, /const targetTerritories=\['USA','CAN'\]/);
  assert.match(asc, /const targetUsPrice=7/);
  assert.match(asc, /subscriptionAvailability/);
  assert.match(asc, /subscriptionAvailabilities/);
  assert.match(asc, /\/equalizations\?/);
  assert.match(asc, /availableInNewTerritories:false/);
  assert.match(asc, /Refusing to replace an existing/);
  assert.doesNotMatch(asc, /subscriptionPlanAvailabilities/);
  assert.doesNotMatch(asc, /adjustedEqualizations/);
  assert.doesNotMatch(asc, /const planType='MONTHLY'/);
  assert.equal(request.operation, 'configure-pack-one-elite');
  assert.match(request.reason, /United States and Canada only/);
  assert.match(request.reason, /exact United States customer price to \$7\.00/);
});

test('iOS capture launches an explicit preview scene and rejects failed or unexpected launches', () => {
  const { spawnSync } = require('node:child_process');
  const os = require('node:os');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'packone-capture-'));
  try {
    const source = read('mobile/scripts/capture-store-screenshots-ios.sh');
    const capture = source.slice(source.indexOf('capture() {'), source.indexOf('\ncapture "01-'));
    assert.ok(capture.endsWith('}\n'));
    const screenshot = path.join(directory, 'fixture', 'test.jpg');
    const args = path.join(directory, 'args.txt');
    const run = (launchOutput = 'pro.packone.preview: 1234', launchStatus = 0) => {
      fs.rmSync(screenshot, { force: true });
      fs.rmSync(args, { force: true });
      return spawnSync('bash', ['-c', `
        set -euo pipefail
        udid=fixture; bundle_id=pro.packone.preview; out_root="$TEST_OUT_ROOT"; label=fixture
        mkdir -p "$out_root/fixture"
        sleep() { :; }
        xcrun() {
          if [[ "$2" == terminate ]]; then
            return 0
          elif [[ "$2" == launch ]]; then
            printf '%s\\n' "$*" > "$ARGS_MARKER"
            printf '%s\\n' "$LAUNCH_OUTPUT"
            return "$LAUNCH_STATUS"
          elif [[ "$2" == io ]]; then
            touch "\${@: -1}"
            return 0
          fi
          return 2
        }
        sips() {
          local out=""
          while [[ "$#" -gt 0 ]]; do
            if [[ "$1" == "--out" ]]; then
              out="$2"
              break
            fi
            shift
          done
          [[ -n "$out" ]]
          touch "$out"
        }
        stat() { printf '200000\\n'; }
        ${capture}
        capture test practice
      `], { encoding: 'utf8', env: { ...process.env,
        TEST_OUT_ROOT: directory, ARGS_MARKER: args,
        LAUNCH_OUTPUT: launchOutput, LAUNCH_STATUS: String(launchStatus),
      } });
    };

    const success = run();
    assert.equal(success.status, 0, success.stderr);
    assert.ok(fs.existsSync(screenshot));
    assert.match(fs.readFileSync(args, 'utf8'), /simctl launch fixture pro\.packone\.preview -packoneScreenshotScene practice/);

    const unexpected = run('different.bundle: 1234');
    assert.notEqual(unexpected.status, 0);
    assert.ok(!fs.existsSync(screenshot));

    const failed = run('', 1);
    assert.notEqual(failed.status, 0);
    assert.ok(!fs.existsSync(screenshot));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test('App Store screenshot upload is protected, source-pinned, and non-submitting', () => {
  const workflow = read('.github/workflows/app-store-screenshots.yml');
  const uploaderPath = path.join(repo, '.github/scripts/app-store-upload-screenshots.mjs');
  const uploader = fs.readFileSync(uploaderPath, 'utf8');
  const syntax = require('node:child_process').spawnSync(process.execPath, ['--check', uploaderPath], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);
  const request = JSON.parse(read('.github/app-store-screenshot-upload-request.json'));

  assert.match(workflow, /environment: pack-one-mobile-release/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /mobile-store-screenshots\.yml/);
  assert.match(workflow, /capture iPhone and iPad/);
  assert.match(workflow, /pack-one-ios-store-screenshots/);
  assert.match(uploader, /APP_IPHONE_67/);
  assert.match(uploader, /versionString === '1.4'/);
  assert.match(uploader, /04-leaderboard\.jpg/);
  assert.match(uploader, /APP_IPAD_PRO_3GEN_129/);
  assert.match(uploader, /iap-review-membership\.jpg/);
  assert.match(uploader, /PREPARE_FOR_SUBMISSION/);
  assert.doesNotMatch(uploader, /relationships\/appScreenshots[\s\S]*method: 'PATCH'/);
  assert.match(uploader, /subscriptionAppStoreReviewScreenshots/);
  assert.doesNotMatch(uploader, /reviewSubmissions/);
  assert.equal(request.operation, 'upload-pack-one-app-store-screenshots');
  // The App Store target version changes independently of Android and capture runs.
  // Validate an immutable, explicit source pin without hardcoding an obsolete upload.
  const storeRelease = JSON.parse(read('mobile/store-release.json'));
  // iOS 1.5 screenshots go through the separate approved-six publisher (#1767);
  // this legacy request stays pinned to the last version it uploaded.
  assert.ok([storeRelease.appStoreVersion, '1.4'].includes(request.versionString));
  assert.ok(Number.isSafeInteger(request.screenshotRunId) && request.screenshotRunId > 0);
  assert.match(request.screenshotHeadSha, /^[a-f0-9]{40}$/);
});

test('preview Daily and Practice picks retain the submitted puzzle and card on every round', async () => {
  const { compileModule } = require('./support/compile-module.cjs');
  const storage = new Map();
  const fixture = compileModule('src/screenshots/fixtures.ts', {
    '@/src/screenshots/storage': {
      getItemAsync: async key => storage.get(key),
      setItemAsync: async (key, value) => storage.set(key, value),
      deleteItemAsync: async key => storage.delete(key),
    },
    '@/src/screenshots/session': { readScreenshotSession: async () => ({}) },
    '@/src/screenshots/insights': {},
    '@/src/config': { config: { screenshots: { fixtures: true } } },
    '@/src/dailyClock': { pacificDay: () => '2026-12-12' },
  });
  const post = (path, body) => fixture.requestScreenshotFixture('/draft/v1/runs' + path, { method: 'POST', body });
  for (const daily of [true, false]) {
    await fixture.configureScreenshotScenario('guest');
    let run = await post('', { daily });
    for (let round = 0; round < 8; round++) {
      const puzzleId = run.current.puzzle_id;
      const cardId = run.current.candidates[round % 2].id;
      run = await post('/' + run.id + '/pick', { round, revision: run.revision, puzzleId, cardId });
      assert.equal(run.answers[round].puzzle.puzzle_id, puzzleId);
      assert.equal(run.answers[round].selectedId, cardId);
      assert.equal(run.complete, round === 7);
    }
    assert.equal(new Set(run.answers.map(answer => answer.puzzle.puzzle_id)).size, 8);
  }
});
