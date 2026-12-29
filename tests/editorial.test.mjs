import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const pages = ['index.html','how-it-works/index.html','scoring/index.html','methodology/index.html','learn/index.html','learn/first-pick-discipline/index.html','learn/reading-consensus/index.html','learn/staying-open/index.html','sets/index.html','sets/msh/index.html','sets/sos/index.html','sets/tmt/index.html','sets/ecl/index.html','about/index.html','contact/index.html','privacy/index.html','terms/index.html'];
for (const path of pages) {
  const html = await readFile(path, 'utf8');
  assert.match(html, /<meta name="description"/i, `${path} needs a description`);
  assert.match(html, /rel="canonical"/i, `${path} needs a canonical`);
  assert.doesNotMatch(html, /lorem ipsum/i, `${path} must not contain filler`);
  assert.doesNotMatch(html, /site-nav-menu|top-nav-menu/i, `${path} must not hide Method behind a dropdown`);
  assert.match(html, /class="brand-mark"[^>]*><span>P<\/span><sup>1<\/sup>/i, `${path} needs the shared P1 mark`);
  assert.doesNotMatch(html, /href="\/disclosure\/">Disclosure<\/a>/i, `${path} must not expose a standalone Disclosure footer link`);
}
for (const path of ['how-it-works/index.html','scoring/index.html','methodology/index.html','learn/first-pick-discipline/index.html','learn/reading-consensus/index.html','learn/staying-open/index.html','sets/msh/index.html']) {
  const html = await readFile(path, 'utf8');
  const words = html.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  assert.ok(words >= (path.startsWith('learn/')?260:330), `${path} is too thin for the editorial shell: ${words} words`);
}
const home = await readFile('index.html','utf8');
assert.doesNotMatch(home, /id="home-editorial"/);
assert.equal((home.match(/data-ad-slot="home"/g)||[]).length,1,'home has exactly one dormant ad slot');
assert.match(home, /<main id="app" class="app">\s*<section [^>]*id="startup-status"[^>]*>[\s\S]*?<\/section>\s*<\/main>\s*<aside class="ad-slot" data-ad-slot="home" hidden aria-label="Advertisement"><\/aside>\s*<\/div>\s*<footer class="site-footer app-footer">/,'home ad slot stays directly after main inside app-shell');
assert.match(home, /<script async src="https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js\?client=ca-pub-1217971050094766" crossorigin="anonymous"><\/script>/,
  'homepage carries the intended AdSense verification script');
assert.equal((home.match(/pagead\/js\/adsbygoogle\.js/g)||[]).length,1,'homepage has only one verification script');
assert.match(home, /href="visual-c\.css\?v=19"/,'home must bust the CSS cache for the hydration, mobile-nav, and sponsorship styles');
assert.match(home, /id="how-nav"[^>]*href="\/how-it-works\/"[^>]*>How To Play<\/a>/);
assert.doesNotMatch(home, /href="\/methodology\/"[^>]*>Method<\/a>/);
assert.match(home, /class="topbar"/);
assert.match(home, /id="daily-nav"[^>]*>Daily Run<\/button>/);
assert.match(home, /id="elite-nav" href="\/elite\/\?from=nav">Elite<\/a>/);
assert.doesNotMatch(home, /id="learn-nav"/);
assert.match(home, /<nav aria-label="Footer"><a href="\/learn\/">Learn<\/a>/);
assert.doesNotMatch(home, /id="leaderboard-nav"[^>]*>Leaders<\/button>/, 'guest home must not expose Leaders before identity resolves');
assert.match(home, /<main id="app" class="app">\s*<section [^>]*id="startup-status"[^>]*>[\s\S]*?<\/section>\s*<\/main>/, 'the app shell should not announce every full-page rerender as a live region');
assert.match(home, /Impact-Site-Verification: 3e227a68-dfc4-4be8-a619-b13df4f67e25/);
assert.doesNotMatch(home, /impact-site-verification'\s+value=/i);
assert.doesNotMatch(home, /Draft data from|No 17Lands endorsement/i, 'home footer should stay visually minimal');
const editorialCss = await readFile('editorial.css','utf8');
assert.match(editorialCss, /body\[data-page="editorial"\]\s*>\s*\.topbar\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?top:\s*0;[\s\S]*?z-index:\s*20;/, 'editorial pages should keep the shared header visible while scrolling');
assert.doesNotMatch(home, /<body[^>]*data-page="editorial"/i, 'the gameplay/home shell must not opt into the sticky editorial header');
const howTo = await readFile('how-it-works/index.html','utf8');
assert.match(howTo, /<h1>How to Play Pack One<\/h1>/);
assert.match(howTo, /class="topbar"/);
assert.match(howTo, />Daily Run<\/a>/);
assert.doesNotMatch(howTo, />Leaders<\/a>/, 'guest How To Play nav should stay focused');
assert.match(howTo, />How To Play<\/a>/);
assert.match(howTo, /id="account-nav" href="\/\?account=1">Sign in<\/a>/);
assert.match(howTo, /class="quick-start"/);
assert.match(howTo, /class="quick-start-action"/);
assert.match(howTo, /class="quick-start-action">[\s\S]*href="\/\?game=draft-run&daily=1">Play Daily Draft Run<\/a>[\s\S]*No account required\./);
assert.match(howTo, /No account required/);
assert.match(howTo, /src="\/site-nav\.mjs\?v=4"/);
assert.match(howTo, /sign in before midnight Pacific and add your score/);
assert.match(howTo, /<h2>Scoring<\/h2>/);
assert.match(howTo, /href="\/scoring\/">View scoring<\/a>/);
assert.match(howTo, /<h2>Method<\/h2>/);
assert.match(howTo, /href="\/methodology\/">View method<\/a>/);
assert.match(howTo, /<h2>Sets<\/h2>/);
assert.match(howTo, /href="\/sets\/">View sets<\/a>/);
const publicStaticTopbarPages = [
  'how-it-works/index.html',
  'scoring/index.html',
  'methodology/index.html',
  'learn/index.html',
  'learn/first-pick-discipline/index.html',
  'learn/reading-consensus/index.html',
  'learn/staying-open/index.html',
  'sets/index.html',
  'sets/msh/index.html',
  'sets/sos/index.html',
  'sets/tmt/index.html',
  'sets/ecl/index.html',
  'about/index.html',
  'contact/index.html',
  'privacy/index.html',
  'terms/index.html'
];
for (const path of publicStaticTopbarPages) {
  const html = await readFile(path, 'utf8');
  assert.match(html, /href="\/visual-c\.css\?v=19"/, `${path} needs the refreshed app header styles`);
  assert.match(html, /class="topbar"/, `${path} needs the standard app topbar`);
  assert.match(html, /data-site-nav/, `${path} needs account-aware navigation`);
  assert.match(html, /class="top-nav-button" href="\/elite\/\?from=nav">Elite<\/a>/);
  assert.match(html, /<nav aria-label="Footer"><a href="\/learn\/">Learn<\/a>/);
  assert.match(html, /href="\/\?game=draft-run&daily=1">Daily Run<\/a>/, `${path} needs Daily Run navigation`);
  assert.doesNotMatch(html, /href="\/\?game=draft-run&board=daily">Leaders<\/a>/, `${path} guest markup must not expose Leaders`);
  assert.match(html, /href="\/how-it-works\/"[^>]*>How To Play<\/a>/, `${path} needs How To Play navigation`);
  assert.match(html, /id="account-nav" href="\/\?account=1">Sign in<\/a>/, `${path} needs Sign in navigation`);
  assert.match(html, /src="\/site-nav\.mjs\?v=4"/, `${path} needs signed-in navigation enhancement`);
  assert.doesNotMatch(html, /class="site-header"|class="admin-brand"/, `${path} must not use a legacy top-level header`);
}
const adminTopbar = await readFile('admin/index.html','utf8');
assert.match(adminTopbar, /class="top-actions"[^>]*data-site-nav/, 'admin uses shared account-aware navigation');
assert.match(adminTopbar, /href="\/\?game=draft-run&daily=1">Daily Run<\/a>/);
assert.match(adminTopbar, /href="\/how-it-works\/"[^>]*>How To Play<\/a>/);
assert.match(adminTopbar, /id="account-nav" href="\/\?account=1">Sign in<\/a>/, 'guest fallback stays a sign-in link');
assert.doesNotMatch(adminTopbar, /href="\/\?game=draft-run&board=daily">Leaders<\/a>/, 'guest fallback stays minimal');
assert.match(adminTopbar, /src="\/site-nav\.mjs\?v=4"/, 'admin hydrates the shared signed-in account navigation');
assert.match(adminTopbar, /href="\/visual-c\.css\?v=19"/, 'admin receives responsive signed-in navigation styles');
for (const path of ['about/index.html','contact/index.html','privacy/index.html','terms/index.html']) {
  const html = await readFile(path, 'utf8');
  assert.doesNotMatch(html, /Make the decision before you read the answer\./, `${path} should not use the coaching CTA`);
  assert.match(html, /class="article-return"[^>]*>[\s\S]*Back to Pack One/, `${path} needs a quiet return to the product`);
}
const siteNav = await readFile('site-nav.mjs','utf8');
assert.match(siteNav, /link\('\/practice\/'\s*,\s*'Practice'/);
assert.match(siteNav, /'Leaders'/);
assert.doesNotMatch(siteNav, /'Learn'/);
assert.match(siteNav, /'Elite'/);
assert.match(siteNav, /'My Pack One'/);
assert.match(siteNav, /'How To Play'/);
const dailyHome = await readFile('daily-home.mjs','utf8');
assert.match(dailyHome, /Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took\./);
assert.doesNotMatch(dailyHome, /trophy drafter chose —/);
assert.match(dailyHome, /Start here/);
assert.match(dailyHome, /Free · No account required/);
assert.match(dailyHome, /p1-card/);
assert.match(dailyHome, /A mix of draft sets\./);
assert.match(dailyHome, /Picks from Arena Cube drafts\./);
assert.match(dailyHome, /profile\.latest_daily_set_name\.trim\(\)/);
assert.match(dailyHome, /title: 'Latest Set', description: ''/);
assert.doesNotMatch(dailyHome, /All three Dailies are free\. No account needed\./);
assert.doesNotMatch(dailyHome, /Free practice|Elite practice|data-home-elite/);
const learnHub = await readFile('learn/index.html','utf8');
assert.match(learnHub, /<h1>How Pack One works\.<\/h1>/);
assert.match(learnHub, /<h2>How to Play<\/h2>/);
assert.match(learnHub, /<h2>Scoring<\/h2>/);
assert.match(learnHub, /<h2>Method<\/h2>/);
assert.match(learnHub, /<h2>Sets<\/h2>/);
assert.ok(learnHub.indexOf('Play today’s Daily') < learnHub.indexOf('Drafting guides'), 'Daily CTA must appear before the guide directory');
const practiceHub = await readFile('practice/index.html','utf8');
assert.match(practiceHub, /<title>Practice · Pack One<\/title>/);
assert.match(practiceHub, /Play as many regular Draft Runs as you want with a free account\. <a href="\/elite\/\?from=practice_intro">Elite<\/a> adds custom set practice and unlimited Powered Cube runs\./, 'Practice hero explains free and Elite modes accurately');
assert.doesNotMatch(practiceHub, /With Elite, you can also practice Powered Cube or choose your sets/, 'old longer Practice hero copy is removed');
assert.match(practiceHub, /src="\/practice-page\.mjs\?v=16"/,'Practice entrypoint must use the same versioned module across navigations');
assert.match(practiceHub, /href="\/practice\.css\?v=7"/);
const practicePage = await readFile('practice-page.mjs','utf8');
assert.match(practiceHub, /<h2>Regular Draft Run<\/h2>/);
assert.match(practiceHub, /<h2>Powered Cube<\/h2>/);
assert.match(practiceHub, /<h2>Choose your sets<\/h2>/);
assert.match(practicePage, /import \{ eliteSource \} from '\/membership-source\.mjs'/);
const membershipSource = await readFile('membership-source.mjs','utf8');
assert.match(membershipSource, /unlimited_cube_practice/);
assert.match(membershipSource, /custom_corpus/);
assert.doesNotMatch(practicePage, /—/);
assert.doesNotMatch(howTo, /—/);
assert.doesNotMatch(learnHub, /—/);
const bootstrap = await readFile('bootstrap.mjs','utf8');
assert.match(home, /id="practice-nav"[^>]*href="\/practice\/"[^>]*>Practice<\/a>/,'home pre-seeds the signed-in nav slot so hydration does not shift layout');
assert.match(bootstrap, /dynamicNavIds=\['leaderboard-nav'\]/);
assert.match(bootstrap, /else if \(params\.has\('account'\)\)[\s\S]*?renderAccount\(\{source:'route'\}\)/);
const about = await readFile('about/index.html','utf8');
assert.match(about, /Three free Dailies/);
assert.match(about, /Every day there are three challenges: Draft Run, Latest Set, and Powered Cube/);
assert.match(about, /Independent project\./);
assert.match(about, /independent Magic: The Gathering fan project/i);
assert.match(about, /CC BY 4\.0/);
assert.match(about, /Not approved\/endorsed by Wizards/);
assert.match(about, /Terms<\/a> for full source attribution and license details/i);
assert.doesNotMatch(about, /Magic: The Gathering card names, art, symbols, trademarks/, 'detailed legal attribution belongs in Terms, not About');
const contact = await readFile('contact/index.html','utf8');
assert.match(contact, /mailto:partner@packone\.pro/);
assert.match(contact, /mailto:admin@packone\.pro/);
assert.doesNotMatch(contact, /keeps advertising outside active gameplay/i);
const scoring = await readFile('scoring/index.html','utf8');
assert.match(scoring, /signing in before the Daily resets at midnight Pacific/);
assert.doesNotMatch(scoring, /href="\/scoring\/">View scoring<\/a>/, 'Scoring should not link to itself in related content');
const method = await readFile('methodology/index.html','utf8');
assert.doesNotMatch(method, /class="method-directory"/);
assert.doesNotMatch(method, /href="\/methodology\/">View method<\/a>/, 'Method should not link to itself in related content');
assert.match(method, /Some 3-0 Traditional drafts show up in Pack One/);
assert.match(method, /aren't used to train the scoring model/);
assert.match(method, /See the <a href="\/terms\/">Terms<\/a> for full attribution and source-license information/);
assert.doesNotMatch(method, /No endorsement is implied|card rights remain with their owners/i);
const sets = await readFile('sets/index.html','utf8');
assert.match(sets, /id="set-archive-grid"/);
assert.match(sets, /\/sets\/catalog\.mjs\?v=8/, 'Set catalog changes invalidate cached module');
{
  // Crawlers must reach every guide from the served HTML, not only from the API-built catalog.
  const {GUIDE_IDS} = await import('../set-guides.mjs');
  const staticIndex = sets.match(/<!-- set-guide-index:start -->([\s\S]*?)<!-- set-guide-index:end -->/);
  assert.ok(staticIndex, 'set archive keeps the generated set-guide index markers');
  for (const id of GUIDE_IDS) assert.match(staticIndex[1], new RegExp(`<a href="/sets/${id}/guide/">[^<]+</a>`), `served set archive links the ${id} guide`);
  assert.equal((staticIndex[1].match(/<a href=/g) || []).length, GUIDE_IDS.length, 'static guide index links each guide once');
}
assert.match(sets, /class="quick-start-action">\s*<a class="button-link" href="\/\?game=draft-run">Play a mixed-set Draft Run<\/a>/, 'mixed practice CTA lives once above the archive');
assert.ok(sets.indexOf('Play a mixed-set Draft Run') < sets.indexOf('id="set-archive-summary"'), 'mixed practice CTA appears above the catalog summary');
assert.doesNotMatch(sets, /href="\/sets\/">View sets<\/a>/, 'Sets should not link to itself in related content');
{
  // Cloudflare Web Analytics counts visits to the static information pages; the
  // homepage and game keep their own first-party analytics and a strict CSP.
  const beacon = /<script type='module' src='https:\/\/static\.cloudflareinsights\.com\/beacon\.min\.js' data-cf-beacon='\{"token": "1e5f4bc7354743d6be1c6382ad704dd2"\}'><\/script>/g;
  const sitemapPaths = [...(await readFile('sitemap.xml','utf8')).matchAll(/<loc>https:\/\/packone\.pro\/([^<]*)<\/loc>/g)].map(match => match[1]);
  for (const path of sitemapPaths.filter(Boolean)) {
    const html = await readFile(`${path}index.html`,'utf8');
    assert.equal((html.match(beacon) || []).length, 1, `${path} loads the Cloudflare Web Analytics beacon once`);
  }
  assert.doesNotMatch(await readFile('index.html','utf8'), /cloudflareinsights/, 'homepage keeps first-party analytics only');
  assert.match(await readFile('privacy/index.html','utf8'), /uses Cloudflare Web Analytics to count visits/);
}
const setCatalog = await readFile('sets/catalog.mjs','utf8');
assert.match(sets, /leaderboard-config\.js/);
assert.match(setCatalog, /v1\/set-catalog/);
assert.match(setCatalog, /verified_decisions/);
assert.doesNotMatch(setCatalog, /replay seats/);
assert.doesNotMatch(sets, /custom=1/);
assert.doesNotMatch(setCatalog, /custom=1/);
assert.doesNotMatch(setCatalog, /Play a mixed-set Draft Run/, 'standard set cards must not repeat the same mixed-practice action');
assert.match(setCatalog, /Elite Cube Practice/, 'separate Cube practice keeps its specific action');
const admin = await readFile('admin/index.html','utf8');
assert.match(admin, /class="brand-mark"[^>]*><span>P<\/span><sup>1<\/sup>/i);
const ads = await readFile('ad-config.js','utf8');
assert.match(ads, /enabled:\s*false/);
assert.match(ads, /client:\s*'ca-pub-1217971050094766'/);
assert.match(ads, /home:\s*'1543495960'/);
const homeCss = await readFile('visual-c.css','utf8');
assert.match(homeCss, /\.ad-slot\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
assert.match(homeCss, /\.tcg-affiliate-promo\s*\{/);
assert.match(homeCss, /\.tcg-affiliate-disclosure\s*\{/);
assert.match(homeCss, /\.top-actions\.is-signed-nav #daily-nav,[\s\S]*?\[data-nav="daily"\]\s*\{display:none\}/, 'signed mobile nav should omit redundant Daily Run');
assert.match(homeCss, /@media \(max-width: 760px\)[\s\S]*?\.tcg-affiliate-link\s*\{[\s\S]*?grid-template-columns:\s*96px minmax\(0, 1fr\)/, 'mobile affiliate creative should use the compact two-column layout');
const logoRule=(homeCss.match(/\.tcg-affiliate-logo\s*\{([\s\S]*?)\}/)||[])[1]||'';
assert.match(logoRule, /height:\s*auto/,'TCGplayer logo must retain its supplied aspect ratio');
assert.doesNotMatch(logoRule, /filter|box-shadow|transform|rotate|opacity/i,'TCGplayer logo must not receive visual effects');
const logoAsset = await readFile('assets/tcgplayer-logo-primary-stroke.webp');
assert.ok(logoAsset.length>1000,'official TCGplayer logo asset must be present');
const tcg = await readFile('tcgplayer.mjs','utf8');
assert.match(tcg, /rel = 'sponsored noopener'/);
assert.match(tcg, /tcgplayer_click/);
assert.match(tcg, /categories\/trading-and-collectible-card-games\/magic-the-gathering/);
const adLoader = await readFile('ads.mjs','utf8');
assert.match(adLoader, /dataset\.tcgplayerSurface='daily_home_banner'/);
assert.match(adLoader, /\/assets\/tcgplayer-logo-primary-stroke\.webp/);
assert.match(adLoader, /Affiliate link\. Pack One may earn a commission from purchases\./);
const tcgConfig = await readFile('tcgplayer-config.js','utf8');
assert.match(tcgConfig, /partner\.tcgplayer\.com\/c\/7742974\/1780961\/21018\?u=\{url\}/);
assert.match(tcgConfig, /homeBannerEnabled:\s*true/);
assert.match(tcgConfig, /homeDestination:\s*'https:\/\/www\.tcgplayer\.com\/categories\/trading-and-collectible-card-games\/magic-the-gathering'/);
assert.doesNotMatch(tcgConfig, /impactDeepLinkTemplate:\\s*''/);
const terms = await readFile('terms/index.html','utf8');
assert.match(terms, /id="advertising-and-affiliates"/i);
assert.match(terms, /participates in TCGplayer's affiliate program through Impact/i);
assert.match(terms, /commission/i);
assert.match(terms, /Commerce relationships do not influence consensus support/i);
assert.match(terms, /Display advertising, if enabled/i);
assert.match(terms, /Material model, corpus, selection, and scoring changes are versioned/i);
assert.doesNotMatch(terms, /and versions material model/i);
const disclosureRedirect = await readFile('disclosure/index.html','utf8');
assert.match(disclosureRedirect, /http-equiv="refresh" content="0; url=\/terms\/#advertising-and-affiliates"/i);
assert.match(disclosureRedirect, /rel="canonical" href="https:\/\/packone\.pro\/terms\/#advertising-and-affiliates"/i);
assert.match(disclosureRedirect, /location\.replace\('\/terms\/#advertising-and-affiliates'\)/i);
const privacy = await readFile('privacy/index.html','utf8');
assert.match(privacy, /Google advertising is currently disabled on the website/i);
assert.match(privacy, /from one of our Google ads, the website loads a Google tag/i);
assert.match(privacy, /We do not send Google your name, email address, picks, or scores/i);
assert.match(await readFile('mobile/src/nativeEditorial.ts','utf8'), /from one of our Google ads, the website loads a Google tag/i);
assert.match(privacy, /TCGplayer promotion through Impact affiliate links/i);
assert.match(privacy, /Google AdMob banner on the Daily home/i);
assert.match(privacy, /verified Supporter or Elite membership prevents Google ad requests/i);
assert.match(privacy, /records outbound clicks on the website promotion/i);
assert.match(privacy, /first-party cookies for player and account sessions and request security/i);
assert.match(privacy, /Email\/password signup requires email verification/i);
assert.match(privacy, /Resend for account and optional emails/i);
assert.match(privacy, /keeps ordinary account and gameplay records to provide account features, saved history, leaderboards, and product operations/i);
assert.match(privacy, /Account deletion removes attributable data as described below/i);
assert.doesNotMatch(privacy, /does not currently state a fixed retention period/i);
assert.match(privacy, /Decision reports do not include email addresses, passwords, or auth tokens/i);
assert.ok(privacy.indexOf('<h2>What Pack One stores</h2>') < privacy.indexOf('<h2 id="accounts">Accounts and sign-in</h2>'), 'storage overview should lead the policy');
assert.ok(privacy.indexOf('<h2 id="accounts">Accounts and sign-in</h2>') < privacy.indexOf('<h2>Gameplay, analytics, and decision reports</h2>'), 'Accounts should be the second substantive section');
assert.doesNotMatch(privacy, /may earn a commission|membership cannot be verified/i);

const patreonPageHtml = await readFile('elite/index.html','utf8');
assert.match(patreonPageHtml, /<a [^>]*data-patreon-creator href="https:\/\/www\.patreon\.com\/cw\/PackOne" target="_blank" rel="noopener noreferrer"/);
assert.match(patreonPageHtml, /Hide display ads and promotions/i);
assert.match(patreonPageHtml, /<strong>\$3<\/strong>\s*<small>\/ month on Patreon<\/small>/);
assert.match(patreonPageHtml, /<strong>\$7<\/strong>\s*<small>\/ month on Patreon<\/small>/);
assert.match(patreonPageHtml, /Includes ad-free browsing and all Supporter benefits/i);
assert.doesNotMatch(patreonPageHtml, /eligible entitlement/i);

const noEmDashCopyFiles = [
  'index.html','ads.mjs','growth.mjs','draft-run-feedback.mjs','draft-run-product.mjs',
  'daily-home.mjs','practice-page.mjs','profile-product.mjs','home-today.mjs','share-cards.mjs',
  'how-it-works/index.html','learn/index.html','learn/first-pick-discipline/index.html',
  'learn/reading-consensus/index.html','learn/staying-open/index.html','scoring/index.html',
  'methodology/index.html','sets/index.html','sets/msh/index.html','sets/sos/index.html',
  'sets/tmt/index.html','sets/ecl/index.html','about/index.html','contact/index.html',
  'privacy/index.html','terms/index.html','disclosure/index.html','reset-password/index.html',
  'patreon-activation.mjs','site-nav.mjs','bootstrap.mjs',
  'admin/users.mjs','admin/admin.mjs','admin/corpus.mjs'
];
for (const path of noEmDashCopyFiles) {
  const source = await readFile(path,'utf8');
  assert.doesNotMatch(source,/—/, `${path} must not use em dashes in user-facing copy`);
}

const sitemap = await readFile('sitemap.xml','utf8');
assert.match(sitemap, /\/sets\/msh\//);
assert.match(sitemap, /\/learn\/first-pick-discipline\//);
assert.doesNotMatch(sitemap, /\/disclosure\//);
console.log('Editorial and monetization shell guardrails passed.');

// Expanded public Learn guides preserve static discoverability, evidence and native links.
const learnGuides = [
  'first-pick-discipline', 'reading-consensus', 'staying-open', 'card-strength-vs-fit',
  'abandon-first-pick', 'mana-fixing', 'choosing-removal', 'counting-payoffs',
];
const nativeLearnLinks = await readFile('mobile/src/contentLinks.ts','utf8');
for (const slug of learnGuides) {
  const route = '/learn/' + slug + '/';
  const html = await readFile(route.slice(1) + 'index.html','utf8');
  assert.ok(learnHub.includes('href="'+route+'"'), route+' is linked from Learn');
  assert.ok(sitemap.includes('<loc>https://packone.pro'+route+'</loc>'), route+' is in the sitemap');
  assert.ok(html.includes('rel="canonical" href="https://packone.pro'+route+'"'), route+' has the right canonical');
  assert.equal((html.match(/class="guide-example"/g)||[]).length,2,route+' has two real pick examples');
  assert.ok((html.match(/<img src="https:\/\/cards\.scryfall\.io\//g)||[]).length>=4,route+' has actual card images');
  assert.match(html,/Estimated pick rate/);
  assert.match(html,/CC BY 4\.0/);
  assert.match(html,/estimated how likely experienced drafters were to take each card given the pack and earlier picks/);
  assert.match(html,/Observed picks count actual choices\. Model ratings compare cards with the top pick\. Win rates come from game results\./);
  assert.match(html,/href="\/learn\/">All drafting guides/);
  assert.ok(nativeLearnLinks.includes(route), route+' is available to native Learn');
  assert.doesNotMatch(html,/—/);
}
