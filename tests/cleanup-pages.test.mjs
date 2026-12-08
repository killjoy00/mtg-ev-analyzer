import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read=(path)=>readFile(new URL('../'+path,import.meta.url),'utf8');

test('Practice copy and Learn guide cleanup are present',async()=>{
  const [practice,practiceHtml,learn,guide]=await Promise.all([
    read('practice-page.mjs'),
    read('practice/index.html'),
    read('learn/index.html'),
    read('learn/card-strength-vs-fit/index.html'),
  ]);
  assert.doesNotMatch(practice,/included with your free account/);
  assert.match(practiceHtml,/Unlimited eight-pick runs from real trophy drafts\./);
  assert.match(practiceHtml,/Play as many regular Draft Runs as you want with a free account\. <a href="\/elite\/\?from=practice_intro">Elite<\/a> adds custom set practice and unlimited Powered Cube runs\./);
  assert.match(learn,/When to take the card that fits your deck/);
  assert.match(learn,/\/learn\/card-strength-vs-fit\//);
  assert.match(guide,/Would you take Countersculpt or Fatehold Chronologist with those four cards\?/);
  assert.match(guide,/If you already had three copies of Echoes, would you still take another over Plan\?/);
});

test('Elite acquisition routes through the Pack One Elite landing page',async()=>{
  const [html,page,growth,myPack,profile,activation]=await Promise.all([
    read('elite/index.html'),
    read('patreon-page.mjs'),
    read('growth.mjs'),
    read('my-pack-one.mjs'),
    read('profile-product.mjs'),
    read('patreon-activation.mjs'),
  ]);
  assert.match(html,/<h1>Elite lets you practice the sets you want\.<\/h1>/);
  assert.match(html,/Already subscribed/);
  assert.match(html,/<h2 id="plan-free">Free<\/h2>/);
  assert.match(html,/<h2 id="plan-elite">Elite<\/h2>/);
  assert.match(html,/Having trouble with membership access/);
  assert.match(html,/Already subscribed\? Don.t pay again/);
  assert.match(html,/https:\/\/www\.patreon\.com\/c\/PackOne/);
  assert.match(html,/data-patreon-creator href="https:\/\/www\.patreon\.com\/cw\/PackOne"/);
  assert.match(page,/getAuthSession/);
  assert.match(page,/loadPatreonStatus/);
  assert.match(page,/startPatreonOAuth\('patreon_landing'\)/);
  assert.match(page,/Open Practice/);
  assert.match(page,/Refresh Patreon access/);
  assert.match(page,/Connect Patreon to check your membership benefits/);
  assert.match(page,/Patreon connected/);
  assert.match(growth,/location\.assign\('\/elite\/'\)/);
  assert.doesNotMatch(growth,/handoffToPatreon/);
  assert.match(myPack,/membershipUrl=elite\?supportUrl:'\/elite\/\?from=my_pack_one'/);
  assert.match(profile,/membershipUrl=elite\?supportUrl:'\/elite\/\?from=account_membership'/);
  assert.match(activation,/export async function startPatreonOAuth/);
  assert.doesNotMatch(profile,/Upgrade to Elite on Patreon|Become Elite on Patreon/);
});
