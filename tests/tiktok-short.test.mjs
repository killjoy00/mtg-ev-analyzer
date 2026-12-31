import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createGithubReceiptLedger } from '../scripts/daily-social-ledger.mjs';
import { editorialPlan } from '../scripts/social-editorial.mjs';
import { liveShort } from '../scripts/shorts-v2/live.mjs';
import { NANO_VOICE } from '../scripts/shorts-v2/plan.mjs';
import {
  originalVideo,
  publicVisibility,
  publishTiktok,
  tiktokCaption,
  tiktokLink,
} from '../scripts/shorts-v2/tiktok.mjs';

const day = '2026-12-24',
  slot = '2026-12-23';
const feature = {
  ...JSON.parse(readFileSync(new URL('./fixtures/social-debate-seven-real.json', import.meta.url))).examples[0],
  day: slot,
  publication_day: day,
};
const data = { feature, plan: editorialPlan(feature), short: liveShort(feature, {}, day, NANO_VOICE) };
const video = Buffer.from('the MP4 YouTube received');
const link = 'https://www.tiktok.com/@pack.one46/video/12345';

function world({ channel = '@pack.one46', linkReady = true, outcome = 'sent' } = {}) {
  const comments = [],
    posts = [],
    calls = [];
  const fail = {};
  const ok = (x, status = 200) => Response.json(x, { status });
  const receipts = createGithubReceiptLedger({
    token: 'fixture',
    repo: 'killjoy00/mtg-ev-analyzer',
    issueNumber: 1135,
    fetchImpl: async (url, init) => {
      if (init.method === 'GET') return ok(comments);
      const { body } = JSON.parse(init.body);
      if (init.method === 'POST') {
        comments.push({ id: comments.length + 1, user: { login: 'github-actions[bot]' }, body });
        return ok(comments.at(-1));
      }
      comments[Number(url.split('/').at(-1)) - 1].body = body;
      return ok({});
    },
  });
  const network = async (url, req = {}) => {
    if (url.startsWith('https://www.tiktok.com/oembed?')) return ok({ author_url: 'https://www.tiktok.com/@pack.one46' });
    assert.equal(req.headers.Authorization, 'Bearer key');
    if (url === 'https://uploads.buffer.com/uploads') {
      calls.push('upload');
      if (fail.upload) return ok({}, 500);
      assert.deepEqual(req.body, video);
      return ok({ id: 'asset', type: 'video', status: 'ready' }, 201);
    }
    assert.equal(url, 'https://api.buffer.com');
    const { query, variables } = JSON.parse(req.body),
      name = query.match(/Tiktok\w+/)[0];
    calls.push(name);
    if (name === 'TiktokAccount') return ok({ data: { account: { organizations: [{ id: 'org' }] } } });
    if (name === 'TiktokChannels')
      return ok({
        data: { channels: [{ id: 'ch', name: channel, service: 'tiktok', isDisconnected: false, isLocked: false }] },
      });
    if (name === 'TiktokPosts')
      return ok({ data: { posts: { edges: posts.map((node) => ({ node })), pageInfo: { hasNextPage: false } } } });
    if (name === 'TiktokDraft') {
      const { input } = variables;
      assert.equal(input.saveToDraft, true);
      const post = {
        id: 'post-' + (posts.length + 1),
        status: 'draft',
        text: input.text,
        channelId: 'ch',
        externalLink: null,
        assets: [{ id: input.assets[0].video.id, type: 'video' }],
        metadata: { __typename: 'TiktokPostMetadata', ...input.metadata.tiktok },
      };
      posts.push(post);
      return ok({ data: { createPost: { __typename: 'PostActionSuccess', post } } });
    }
    assert.equal(name, 'TiktokRelease');
    assert.equal(variables.input.mode, 'shareNow');
    const post = posts.find((p) => p.id === variables.input.id);
    if (fail.releaseLost) throw Error('timeout with provider detail');
    Object.assign(post, { status: outcome, externalLink: outcome === 'sent' && linkReady ? link : null });
    if (fail.releaseAnswer) throw Error('timeout with provider detail');
    return ok({ data: { editPost: { __typename: 'PostActionSuccess', post } } });
  };
  const run = (extra) =>
    publishTiktok({
      data, slot, token: 'key', receipts, network, attempts: 2,
      delay: async () => {}, loadVideo: async () => video, ...extra,
    });
  const count = (name) => calls.filter((x) => x === name).length;
  return { run, comments, posts, count, fail };
}

test('caption identifies the edition and states AI narration', () => {
  const caption = tiktokCaption(data);
  for (const c of feature.choices) assert.ok(caption.includes(c.name));
  assert.match(caption, /Narration is AI-generated\./);
  assert.doesNotMatch(caption, /fan content|endorsed by Wizards/i);
  assert.match(caption, /Scryfall/);
  assert.doesNotMatch(caption, /undefined|#Shorts|Link in profile/);
  assert.ok(caption.length < 2200);
  assert.doesNotMatch(tiktokCaption({ ...data, short: undefined }), /AI-generated|undefined/);
});

test('posts once with both disclosures, and later runs only read it back', async () => {
  const w = world();
  assert.deepEqual(await w.run(), { status: 'posted', url: link, public: 'confirmed' });
  assert.deepEqual(w.posts[0].metadata, {
    __typename: 'TiktokPostMetadata', isAiGenerated: true, isBrandOrganic: true, isBrandedContent: false,
  });
  assert.match(w.comments[0].body, /status: posted/);
  assert.equal((await w.run()).status, 'already-posted');
  assert.equal(w.count('TiktokRelease'), 1);
  assert.equal(w.posts.length, 1);
});

test('a lost publish answer is reconciled without a second post', async () => {
  const w = world();
  w.fail.releaseAnswer = true;
  await assert.rejects(w.run(), (e) => /publish request: request failed/.test(e.message) && !/provider detail/.test(e.message));
  assert.match(w.comments[0].body, /status: claimed/);
  assert.equal((await w.run()).status, 'posted');
  assert.equal(w.count('TiktokRelease'), 1);
  assert.equal(w.posts.length, 1);
});

test('an unreleased draft is finished rather than duplicated', async () => {
  const w = world();
  w.fail.releaseLost = true;
  await assert.rejects(w.run());
  w.fail.releaseLost = false;
  assert.equal((await w.run()).status, 'posted');
  assert.equal(w.count('upload'), 1);
  assert.equal(w.posts.length, 1);
});

test('failures before publishing can be retried; provider rejections and lost posts are not', async () => {
  const upload = world();
  upload.fail.upload = true;
  await assert.rejects(upload.run(), /HTTP 500/);
  assert.match(upload.comments[0].body, /status: failed/);
  upload.fail.upload = false;
  assert.equal((await upload.run()).status, 'posted');

  const rejected = world({ outcome: 'error' });
  for (let i = 0; i < 2; i++) await assert.rejects(rejected.run(), /No retry was submitted/);
  assert.equal(rejected.count('TiktokRelease'), 1);

  const gone = world();
  gone.fail.releaseAnswer = true;
  await assert.rejects(gone.run());
  gone.posts.length = 0;
  await assert.rejects(gone.run(), /reconcile first/);
  assert.equal(gone.posts.length, 0);
});

test('the wrong profile or a missing original stops before upload', async () => {
  const wrong = world({ channel: 'someone_else' });
  await assert.rejects(wrong.run(), /exactly one connected Pack One/);
  assert.equal(wrong.count('upload'), 0);
  const missing = world();
  await assert.rejects(missing.run({ loadVideo: async () => { throw Error('ENOENT'); } }), /original MP4/);
  assert.equal(missing.count('upload'), 0);
});

test('a sent post without a link is recorded, and a later run reports the link', async () => {
  const w = world({ linkReady: false });
  assert.deepEqual(await w.run(), { status: 'posted', url: null, public: null });
  w.posts[0].externalLink = link;
  assert.deepEqual(await w.run(), { status: 'already-posted', url: link, public: 'confirmed' });
});

const sponsor = { channels: ['youtube'], credit: 'Sponsored by Fictional Cards', digest: 'c'.repeat(64) };
test('a YouTube booking carries its credit and paid partnership label to TikTok', async () => {
  const w = world();
  assert.equal((await w.run({ sponsor })).status, 'posted');
  assert.match(w.posts[0].text, /^Sponsored by Fictional Cards\n/);
  assert.equal(w.posts[0].metadata.isBrandedContent, true);
  assert.equal(w.posts[0].metadata.isBrandOrganic, true);
  assert.doesNotMatch(JSON.stringify(w.comments), /Fictional/);
  const blueskyOnly = world();
  await blueskyOnly.run({ sponsor: { ...sponsor, channels: ['bluesky'] } });
  assert.doesNotMatch(blueskyOnly.posts[0].text, /Sponsored/);
  assert.equal(blueskyOnly.posts[0].metadata.isBrandedContent, false);
});

test('only this edition’s original MP4 with the matching booking is accepted', async () => {
  const manifest = {
    day: slot, puzzle_id: feature.puzzle_id,
    sha256: { video: createHash('sha256').update(video).digest('hex') },
  };
  const from = (m, v = video, s = null) => originalVideo('d', data, s, async (p) => (p.endsWith('.json') ? JSON.stringify(m) : v));
  assert.equal(await from(manifest), video);
  await assert.rejects(from(manifest, Buffer.from('new render')), /does not match/);
  await assert.rejects(from({ ...manifest, puzzle_id: 'other' }), /does not match/);
  const credited = { ...manifest, social_credit_digest: sponsor.digest };
  assert.equal(await from(credited, video, sponsor), video);
  await assert.rejects(from(credited), /current sponsorship/);
  await assert.rejects(from(manifest, video, sponsor), /current sponsorship/);
});

test('public links must belong to the Pack One profile', async () => {
  assert.equal(tiktokLink(link + '?x=1'), link);
  for (const bad of [null, 'nope', 'https://www.tiktok.com/@other/video/1', 'https://evil.test/@pack.one46/video/1'])
    assert.equal(tiktokLink(bad), null);
  const lookup = (response) => publicVisibility(link, async () => response());
  assert.match(await lookup(() => Response.json({ author_url: 'https://www.tiktok.com/@other' })), /another profile, @other/);
  assert.match(await lookup(() => new Response('', { status: 404 })), /HTTP 404/);
  assert.match(await lookup(() => new Response('<html>')), /did not return JSON/);
  assert.match(await lookup(() => Response.json({ message: 'provider detail' })), /named no profile\)$/);
  assert.match(await lookup(() => { throw Error('provider detail'); }), /did not respond\)$/);
});

test('the TikTok step runs last, after YouTube, without other channels’ credentials', () => {
  const workflow = readFileSync(new URL('../.github/workflows/daily-social-post.yml', import.meta.url), 'utf8');
  const step = workflow.split('- name: Publish the same Short to TikTok, once')[1].split('\n\n')[0];
  assert.match(step, /steps\.publish\.outputs\.youtube != ''/);
  assert.doesNotMatch(step, /YOUTUBE_CLIENT|PATREON|\n {6}- /);
  assert.equal(workflow.split('secrets.BUFFER_API_KEY').length, 3);
});
