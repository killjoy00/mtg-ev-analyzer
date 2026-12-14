import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {basename, dirname, extname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {gameDateKey} from '../game-date.mjs';

const repository = fileURLToPath(new URL('..', import.meta.url));
const origin = 'https://packone-preview.test';
const previewPath = '/__sponsor-preview/';
const apiPath = previewPath + 'api';
const formats = {mixed:'Draft Run', latest:'Latest Set', 'powered-cube':'Powered Cube'};
const runIds = Object.fromEntries(Object.keys(formats).map((key, index) => [key, '22222222-2222-4222-8222-22222222222' + index]));
const mime = {'.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp',
  '.css':'text/css', '.js':'text/javascript', '.mjs':'text/javascript', '.json':'application/json',
  '.svg':'image/svg+xml', '.woff2':'font/woff2', '.ico':'image/x-icon'};
const placements = ['home', 'results', 'leaderboards'];
const assetKeys = ['desktopBanner', 'mobileBanner', 'lightLogo', 'darkLogo', 'lightIcon', 'darkIcon'];

async function readConfig(file) {
  const input = JSON.parse(await readFile(file, 'utf8'));
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Campaign JSON must contain an object.');
  const sponsorName = typeof input.sponsorName === 'string' ? input.sponsorName.trim() : '';
  if (!sponsorName || sponsorName.length > 100) throw Error('Set sponsorName to a display name of 1–100 characters.');
  const url = typeof input.shopUrl === 'string' && URL.parse(input.shopUrl);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) throw Error('Set shopUrl to the approved HTTPS shop URL.');
  const scope = input.placements;
  if (!Array.isArray(scope) || !scope.length || new Set(scope).size !== scope.length || scope.some(key => !placements.includes(key))) {
    throw Error('Set placements to one or more of home, results, and leaderboards.');
  }
  const required = [
    ...(scope.includes('home') ? ['desktopBanner', 'mobileBanner'] : []),
    ...(scope.some(key => key === 'home' || key === 'results') ? ['lightLogo'] : []),
  ];
  for (const key of required) {
    if (!input.assets?.[key]) throw Error('Add assets.' + key + ' for the selected placements.');
  }
  if (input.assets?.darkIcon && !input.assets.lightIcon) throw Error('Provide lightIcon alongside darkIcon, or omit both marks for text attribution.');
  const artwork = {};
  for (const key of assetKeys) {
    const value = input.assets?.[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value.trim()) throw Error('Set assets.' + key + ' to a local image path.');
    const filePath = resolve(dirname(file), value);
    const extension = extname(filePath).toLowerCase();
    if (!['.png', '.jpeg', '.jpg', '.webp'].includes(extension)) throw Error('Use PNG, JPEG or WebP for assets.' + key + '.');
    if (!(await stat(filePath)).isFile()) throw Error('assets.' + key + ' must name an image file.');
    artwork[key] = {filePath, url:'/assets/sponsors/preview-' + key.toLowerCase() + extension, contentType:mime[extension]};
  }

  const day = input.previewDate ?? gameDateKey();
  const date = new Date(day + 'T18:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw Error('Set previewDate to a valid date in YYYY-MM-DD format.');
  }
  const latestSetName = typeof input.latestSetName === 'string' ? input.latestSetName.trim() : '';
  return {sponsorName, shopUrl:url.href, placements:scope, artwork, day, date, latestSetName:latestSetName || 'Sample Set'};
}

function fixtureApi(config, options, url) {
  const {mode, format = 'mixed', complete = false} = options;
  const signedIn = mode !== 'home' || complete;
  const endpoint = url.pathname.slice(apiPath.length);
  const score = 87;

  switch (endpoint) {
    case '/v1/session': return {token:'preview-token'};
    case '/v1/account/session': return signedIn ? {user:{id:'preview-player'}} : {};
    case '/v1/profile/me': return {player:{display_name:'Preview Drafter',claimed:signedIn}, summary:{games:0}, achievements:[]};
    case '/v1/patreon/status': return {connected:false,ads_allowed:true};
    case '/v1/daily-status': {
      const completed = complete ? Object.keys(formats) : mode === 'result' ? [format] : [];
      const dailyHistory = completed.map((id, i) => ({date:config.day,mode:'draft_run',set_id:id,run_id:runIds[id],score:[87,90,83][i]}));
      return {day:config.day, latest_daily_set_name:config.latestSetName, daily_history:dailyHistory,
        player:{claimed:signedIn}, capabilities:signedIn ? ['account','unlimited_regular_practice'] : [],
        ranking_identity:{eligible:signedIn}, daily_streak:signedIn ? 4 : 0};
    }
    case '/v1/sponsorships': {
      const home = url.searchParams.get('surface') === 'home';
      if (!config.placements.includes(home ? 'home' : 'results')) return {creatives:{}};
      const slot = home ? 'home_banner' : 'daily_result:' + format;
      return {creatives:{[slot]:{
        campaign_id:'11111111-1111-4111-8111-111111111111',
        view_id:'33333333-3333-4333-8333-333333333333',
        expires_at:new Date(config.date.getTime() + 300000).toISOString(),
        placement:slot, sponsor:config.sponsorName, message:'', cta:'Visit sponsor',
        destination:config.shopUrl, logo_path:config.artwork.lightLogo.url,
        disclosure:home ? 'Paid sponsorship' : 'Daily ' + formats[format] + ' sponsored by ' + config.sponsorName,
      }}};
    }
    case '/v1/leaderboard':
      return {period:'daily', rows:['IslandGo','SeventhPick','ManaMap','Oakheart','PackRat','LanternMage','RiverDraft','FirstPickFox']
        .map((display_name,i) => ({display_name, rank:i+1, days:1, score:[100,98,96,95,94,93,91,90][i]}))};
    case '/v1/runs/' + runIds[format]: {
      const cards = [
        ['fdn','Burst Lightning',100], ['fdn','Vampire Nighthawk',74], ['dsk','Patchwork Beastie',85],
        ['otj','Bonny Pall, Clearcutter',100], ['fdn','Llanowar Elves',100], ['tla','Accumulate Wisdom',100],
        ['tla','Airbending Lesson',67], ['dsk','Overlord of the Mistmoors',70],
      ];
      const answers = cards.map(([setId, selectedName, points], i) => ({
        puzzle:{set_id:format === 'powered-cube' ? format : setId,puzzle_id:'preview-pick-' + i},
        pickNumber:i + 1, selectedName, historicalMatch:points === 100, score:points,
      }));
      return {id:runIds[format], environment:format, day:config.day, leaderboard_eligible:true, ranked_name:'Preview Drafter',
        ranking_identity:{eligible:true}, run_length:8, set_reroll_allowed:false, revision:8, round:9,
        answers, rerolls:{set:0,pack:0}, complete:true, score, current:null, standing:{rank:12,total:88,percentile:14,final:false}};
    }
    default: return {ok:true};
  }
}

async function installRoutes(page, config, options) {
  const markup = (await readFile(join(repository,'index.html'),'utf8'))
    .replace('</head>', '<link rel="stylesheet" href="/sponsorship.css"><link rel="stylesheet" href="' + previewPath + 'placement.css"></head>')
    .replace('</body>', '<script type="module" src="' + previewPath + 'placement.mjs"></script></body>');
  const assetUrls = Object.fromEntries(Object.entries(config.artwork).map(([key, image]) => [key,image.url]));
  const images = new Map(Object.values(config.artwork).map(image => [image.url,image]));
  const moduleConfig = Object.entries({sponsorName:config.sponsorName, placements:config.placements, assets:assetUrls})
    .map(([key,value]) => 'export const ' + key + ' = ' + JSON.stringify(value) + ';').join('\n');

  // This virtual origin and the mocked API exist only within this browser context.
  // Block third-party images, analytics and all production requests.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/') return route.fulfill({contentType:'text/html', body:markup});
    if (path === '/leaderboard-config.js') {
      const api = origin + apiPath;
      return route.fulfill({contentType:mime['.js'], body:'window.PACK1_API = ' + JSON.stringify({firstParty:false, url:api, draftRunUrl:api, growthUrl:api})});
    }
    if (path === '/sponsorship-config.js') {
      return route.fulfill({contentType:mime['.js'], body:'globalThis.PACKONE_SPONSORSHIPS = Object.freeze({enabled:true});'});
    }
    if (path === previewPath + 'config.mjs') return route.fulfill({contentType:mime['.mjs'], body:moduleConfig});
    if ([previewPath + 'placement.mjs', previewPath + 'placement.css'].includes(path)) {
      return route.fulfill({path:join(repository,'scripts','sponsor-preview',basename(path)),contentType:mime[extname(path)]});
    }
    if (path.startsWith(apiPath + '/')) return route.fulfill({json:fixtureApi(config, options, url)});
    const image = images.get(path);
    if (image) return route.fulfill({path:image.filePath,contentType:image.contentType});

    const target = resolve(repository, '.' + path);
    if (!target.startsWith(resolve(repository) + sep) || !mime[extname(target)] || !existsSync(target)) {
      return route.fulfill({status:404,body:'Unavailable in local preview'});
    }
    return route.fulfill({path:target,contentType:mime[extname(target)]});
  });
}

async function checkBanner(page, width, shopUrl, config) {
  const slot = page.locator('.sponsor-preview-banner');
  const layout = await slot.locator('img').evaluate(image => {
    const box = image.getBoundingClientRect();
    return {url:new URL(image.currentSrc).pathname, nativeRatio:image.naturalWidth / image.naturalHeight, displayRatio:box.width / box.height};
  });
  const mobile = width <= 600;
  assert.equal(layout.url, config.artwork[mobile ? 'mobileBanner' : 'desktopBanner'].url);
  const expected = mobile ? 2 : 4;
  assert.ok(Math.abs(layout.nativeRatio / expected - 1) <= 0.02, 'Use a ' + expected + ':1 image for the selected banner.');
  assert.ok(Math.abs(layout.displayRatio - layout.nativeRatio) < 0.02, 'Banner aspect ratio changed.');
  assert.equal(await slot.locator('a.sponsor-preview-banner-link').getAttribute('href'),shopUrl);
  assert.equal(await slot.getByText('Paid sponsorship',{exact:true}).count(),0);
  assert.equal(await page.locator('.daily-home-action .button:visible').count(),3);
  assert.equal(await page.locator('.sponsor-format:visible').count(),0);
  const credit = page.locator('.sponsor-preview-datebar time + .sponsor-preview-attribution');
  assert.equal(await credit.locator('img:visible').count(),1);
  const [date, mark] = await Promise.all([page.locator('.sponsor-preview-datebar time').boundingBox(),credit.boundingBox()]);
  assert.ok(mark.x >= date.x + date.width - 1 && mark.x - (date.x + date.width) <= 20, 'Place the credit immediately after the date.');
  return slot;
}

async function checkResult(page, shopUrl, format, sponsorName) {
  const slot = page.locator('.sponsor-result > .sponsor-preview-result');
  assert.equal(await slot.locator('img:visible').count(),1);
  assert.equal(await slot.locator('.sponsor-preview-result-link').getAttribute('href'),shopUrl);
  assert.equal(await slot.locator('.direct-sponsor-disclosure').textContent(),'Daily ' + formats[format] + ' sponsored by ' + sponsorName);
  const [actions, card, recap] = await Promise.all([
    page.locator('.run-result-actions').boundingBox(),slot.boundingBox(),page.locator('.sponsor-result + h2').boundingBox(),
  ]);
  assert.ok(actions.y + actions.height < card.y && card.y + card.height < recap.y, 'Place the sponsor card before the recap.');
  return slot;
}

async function capture(browser, directory, config, options) {
  const {mode, width, height, theme, name, detail, complete = false, format = 'mixed'} = options;
  const mobile = width <= 600;
  const page = await browser.newPage({viewport:{width,height}, deviceScaleFactor:mobile ? 2 : 1, isMobile:mobile, hasTouch:mobile,
    reducedMotion:'reduce', serviceWorkers:'block',
    ...(mobile ? {userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 Version/18.3 Mobile/15E148 Safari/604.1'} : {}),
  });
  try {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(config.date);
    await page.addInitScript(({signedIn, theme}) => {
      localStorage.setItem('packone-appearance-v1', theme);
      if (signedIn) localStorage.setItem('pack1-auth-session-v1','preview-account');
    }, {signedIn:mode !== 'home' || complete, theme});
    await installRoutes(page, config, options);
    const set = format === 'mixed' ? '' : '&set=' + format;
    const path = {home:'/', board:'/?game=draft-run&board=daily' + set, result:'/?game=draft-run&daily=1&run=' + runIds[format] + set}[mode];
    await page.goto(origin + path);
    const selector = {home:'.sponsor-preview-datebar', result:'.sponsor-preview-result', board:'.sponsor-preview-board-attribution'}[mode];
    await page.locator(selector).waitFor({timeout:10000});
    await page.locator('#account-nav:is([data-account-state="signed-in"],[data-account-state="signed-out"])').waitFor();
    if (mode === 'result') await page.locator('.post-game-daily-cue').waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      const visible = [...document.images].filter(image => image.getClientRects().length);
      await Promise.all(visible.map(async image => {
        image.loading = 'eager';
        await image.decode();
      }));
    });
    assert.deepEqual(errors, []);
    const fits = await page.locator(selector).evaluate(node => {
      const root = document.documentElement;
      return root.scrollWidth <= root.clientWidth + 1 && node.scrollWidth <= node.clientWidth + 1;
    });
    assert.ok(fits,'The ' + mode + ' sponsorship overflows at ' + width + ' pixels.');

    let slot;
    if (mode === 'home') slot = await checkBanner(page, width, config.shopUrl, config);
    if (mode === 'result') slot = await checkResult(page, config.shopUrl, format, config.sponsorName);
    if (mode === 'board') {
      const credit = page.locator('.sponsor-preview-board-heading h1 + .sponsor-preview-board-attribution');
      assert.equal(await credit.locator('strong').textContent(), config.sponsorName);
      assert.equal(await credit.locator('img:visible').count(), config.artwork.lightIcon ? 1 : 0);
      const [mark, tabs] = await Promise.all([credit.boundingBox(), page.locator('.run-board-games').boundingBox()]);
      assert.ok(mark.y + mark.height <= tabs.y);
      assert.equal(await page.locator('.sponsor-preview-banner, .sponsor-preview-result').count(),0);
    }

    if (name) await page.screenshot({path:join(directory,name + '.png'),fullPage:true,animations:'disabled'});
    if (detail) await page.locator(selector).screenshot({path:join(directory,detail + '.png'),animations:'disabled'});
    if (slot) {
      const info = slot.locator('summary');
      const target = await info.boundingBox();
      assert.ok(target.width >= 44 && target.height >= 44, 'The info control needs a 44 × 44 hit area.');
      await info.focus();
      await info.press('Enter');
      assert.ok(await slot.getByText('Report inappropriate ad').isVisible());
    }
    if (complete) assert.doesNotMatch(await page.locator(selector).innerText(), /of 3 complete/);
  } finally {
    await page.close();
  }
}

function capturePlan(scope) {
  const desktop = {width:1440,height:960}, mobile = {width:390,height:844};
  const narrow = {...mobile,width:320}, tablet = {width:768,height:900};
  const pages = [];
  if (scope.includes('home')) {
    for (const [size, viewport] of [['Desktop', desktop], ['Mobile',mobile]]) {
      for (const theme of ['light','dark']) {
        pages.push({mode:'home',...viewport,theme,name:'Daily-Home-' + size + '-' + (theme === 'light' ? 'Light' : 'Dark')});
      }
    }
    pages.push({mode:'home',...narrow,theme:'light',complete:true,detail:'Daily-Home-Completed-Header-Detail'},
      {mode:'home',...narrow,theme:'dark'}, {mode:'home',...tablet,theme:'dark',complete:true});
  }
  if (scope.includes('results')) {
    pages.push({mode:'result',...desktop,theme:'light',name:'Daily-Results-Desktop'},
      {mode:'result',...mobile,theme:'dark',name:'Daily-Results-Mobile',detail:'Daily-Results-Sponsor-Detail'},
      {mode:'result',...narrow,theme:'light',format:'latest'},
      {mode:'result',...tablet,theme:'dark',format:'powered-cube'});
  }
  if (scope.includes('leaderboards')) {
    pages.push({mode:'board',...desktop,theme:'dark',name:'Leaderboard-Desktop'},
      {mode:'board',...mobile,theme:'light',name:'Leaderboard-Mobile'},
      {mode:'board',...narrow,theme:'dark'});
  }
  return pages;
}

async function main() {
  const {values, positionals} = parseArgs({allowPositionals:true,options:{out:{type:'string'},help:{type:'boolean',short:'h'}}});
  if (values.help) {
    process.stdout.write('Usage: node scripts/capture-sponsor-preview.mjs <campaign.json> [--out <new-directory>]\nSee docs/SPONSORSHIP-PLACEMENTS.md for the campaign JSON and capture set.\n');
    return;
  }
  if (positionals.length !== 1) throw Error('Provide one campaign JSON file. Use --help for usage.');
  const config = await readConfig(resolve(positionals[0]));
  const output = values.out ? resolve(values.out) : null;
  if (output && existsSync(output)) throw Error('Choose a new output directory.');
  const parent = output ? dirname(output) : tmpdir();
  await mkdir(parent, {recursive:true});
  const {chromium} = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({headless:true,
    ...(process.env.PACKONE_SCREENSHOT_CHROMIUM ? {executablePath:process.env.PACKONE_SCREENSHOT_CHROMIUM} : {}),
  });
  let directory;
  try {
    directory = await mkdtemp(join(parent,'pack-one-sponsor-'));
    const pages = capturePlan(config.placements);
    for (const page of pages) await capture(browser, directory, config, page);
    const manifest = {
      sponsorName:config.sponsorName, placements:config.placements, previewDate:config.day,
      assets:Object.fromEntries(Object.entries(config.artwork).map(([key, image]) => [key,basename(image.filePath)])),
      checked:pages.map(({mode,width,theme,format,complete,name,detail}) => ({mode,width,theme,format,complete,...(name ? {screenshot:name + '.png'} : {}),...(detail ? {closeup:detail + '.png'} : {})})),
    };
    await writeFile(join(directory,'preview-manifest.json'),JSON.stringify(manifest,null,2) + '\n');
    if (output) await rename(directory,output);
    process.stdout.write('Sponsor previews saved to ' + (output || directory) + '\n');
  } catch (error) {
    if (directory) await rm(directory,{recursive:true,force:true});
    throw error;
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  process.stderr.write('Sponsor preview failed. ' + error.message + '\n');
  process.exitCode = 1;
});
