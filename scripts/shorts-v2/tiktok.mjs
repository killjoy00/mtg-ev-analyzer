// Sends the exact MP4 already uploaded to YouTube to TikTok through Buffer.
// Runs after, and separately from, the YouTube upload in the shared live job.
import { createHash } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createGithubReceiptLedger, discordReceiptKey } from '../daily-social-ledger.mjs';
import { pacificDay } from '../featured-pick.mjs';
import { readSocialSponsor, socialCreditFor } from '../social-sponsor-delivery.mjs';
import { anchorDay, checkLive, FAN_CONTENT_NOTICE, readFrozen } from '../social-motion-publisher.mjs';

export const TIKTOK_START = '2026-12-24'; // First eligible edition; earlier Shorts are never backfilled.
export const TIKTOK_PROFILE = 'pack.one46';
export const TIKTOK_RECEIPT = discordReceiptKey('tiktok:packone-short-v1');
const STATUSES = ['draft', 'needs_approval', 'scheduled', 'sending', 'sent', 'error'];
const FIELDS =
  'id status text channelId externalLink assets { id type } metadata { __typename ... on TiktokPostMetadata { isAiGenerated isBrandOrganic isBrandedContent } }';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sameText = (a, b) => String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();

// Public workflow logs may only contain our own fixed wording, never provider responses.
class SafeFailure extends Error {}
function check(condition, message) {
  if (!condition) throw new SafeFailure(message);
}

// TikTok shows the same video as YouTube, so a YouTube Shorts booking covers both.
const creditFor = (sponsor) => socialCreditFor(sponsor, 'youtube');

export function tiktokCaption(data, sponsor = null) {
  const title = (data.short?.youtube ?? data.plan.youtube).title.replace(/\s*#Shorts$/, '');
  const cards = data.short?.cards ?? data.feature.choices;
  const credit = creditFor(sponsor);
  return [
    ...(credit ? [credit] : []),
    title,
    ...cards.map((card, i) => (card.letter ?? 'ABC'[i]) + '. ' + card.name),
    'Play eight picks free at PackOne.pro.',
    'Card images via Scryfall.' + (data.short ? ' Narration is AI-generated.' : ''),
    FAN_CONTENT_NOTICE,
    '#MTG #MagicTheGathering #MTGDraft',
  ].join('\n');
}

export function tiktokLink(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const m = url.pathname.match(/^\/@([a-z0-9_.]+)\/video\/(\d+)\/?$/i);
  return url.origin === 'https://www.tiktok.com' && m?.[1].toLowerCase() === TIKTOK_PROFILE
    ? 'https://www.tiktok.com/@' + TIKTOK_PROFILE + '/video/' + m[2]
    : null;
}

// TikTok's anonymous embed lookup only describes videos anyone can view.
// Returns 'confirmed' or the reason it could not tell, in our own words.
export async function publicVisibility(link, network = fetch) {
  let r, body;
  try {
    r = await network('https://www.tiktok.com/oembed?url=' + encodeURIComponent(link), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return 'unconfirmed (TikTok lookup did not respond)';
  }
  if (!r.ok) return 'unconfirmed (TikTok lookup returned HTTP ' + r.status + ')';
  try {
    body = await r.json();
  } catch {
    return 'unconfirmed (TikTok lookup did not return JSON)';
  }
  const profile = String(body?.author_url ?? '').match(/^https:\/\/www\.tiktok\.com\/@([\w.]{1,30})\/?(?:\?|$)/)?.[1];
  if (!profile) return 'unconfirmed (TikTok lookup named no profile)';
  return profile.toLowerCase() === TIKTOK_PROFILE
    ? 'confirmed'
    : 'unconfirmed (TikTok lookup named another profile, @' + profile + ')';
}

export async function bufferTiktok(token, network = fetch) {
  check(typeof token === 'string' && token.trim(), 'BUFFER_API_KEY is not configured');
  const authorization = 'Bearer ' + token;
  async function graph(query, variables = {}) {
    const r = await network('https://api.buffer.com', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    check(r.ok, 'Buffer returned HTTP ' + r.status);
    const body = await r.json();
    check(!body.errors?.length && body.data, 'Buffer returned a GraphQL error');
    return body.data;
  }
  const matched = [];
  const { account } = await graph('query TiktokAccount { account { organizations { id } } }');
  for (const { id: organizationId } of account.organizations) {
    const { channels } = await graph(
      'query TiktokChannels($input: ChannelsInput!) { channels(input: $input) { id name service isDisconnected isLocked } }',
      { input: { organizationId } },
    );
    for (const c of channels)
      if (c.service === 'tiktok' && c.name.trim().toLowerCase().replace(/^@/, '') === TIKTOK_PROFILE)
        matched.push({ ...c, organizationId });
  }
  check(
    matched.length === 1 && !matched[0].isDisconnected && !matched[0].isLocked,
    'Expected exactly one connected Pack One TikTok channel in Buffer',
  );
  const { id: channelId, organizationId } = matched[0];

  // Reads the whole channel history unless `until` is satisfied sooner.
  async function posts(until = () => false) {
    const found = [];
    let after = null;
    for (let page = 0; page < 40; page++) {
      const { posts: batch } = await graph(
        'query TiktokPosts($input: PostsInput!, $after: String) { posts(input: $input, first: 50, after: $after) { pageInfo { hasNextPage endCursor } edges { node { ' +
          FIELDS +
          ' } } } }',
        { input: { organizationId, filter: { status: STATUSES, channelIds: [channelId] } }, after },
      );
      found.push(...batch.edges.map((edge) => edge.node));
      if (!batch.pageInfo.hasNextPage || found.some(until)) return found;
      check(
        batch.pageInfo.endCursor && batch.pageInfo.endCursor !== after,
        'Buffer history scan did not advance',
      );
      after = batch.pageInfo.endCursor;
    }
    throw new SafeFailure('Buffer history scan was incomplete');
  }
  return {
    posts,
    async upload(video) {
      const b64 = (s) => Buffer.from(s).toString('base64');
      const r = await network('https://uploads.buffer.com/uploads', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(90000),
        headers: {
          Authorization: authorization,
          'Tus-Resumable': '1.0.0',
          'Content-Type': 'application/offset+octet-stream',
          'Upload-Length': String(video.length),
          'Upload-Metadata':
            'filename ' + b64('pack-one-short.mp4') + ',organizationId ' + b64(organizationId),
        },
        body: video,
      });
      check(r.status === 201, 'Buffer video upload returned HTTP ' + r.status);
      const asset = await r.json();
      check(asset.id && asset.type === 'video' && asset.status === 'ready', 'Buffer did not accept the video');
      return asset.id;
    },
    async draft(text, assetId, tiktok) {
      const { createPost } = await graph(
        'mutation TiktokDraft($input: CreatePostInput!) { createPost(input: $input) { __typename ... on PostActionSuccess { post { ' +
          FIELDS +
          ' } } } }',
        {
          input: {
            channelId,
            text,
            assets: [{ video: { id: assetId } }],
            schedulingType: 'automatic',
            mode: 'addToQueue',
            saveToDraft: true,
            needsApproval: false,
            tagIds: [],
            metadata: { tiktok },
          },
        },
      );
      check(createPost?.__typename === 'PostActionSuccess', 'Buffer did not accept the post');
      return createPost.post;
    },
    // Releasing one known post ID cannot create a second TikTok post.
    async release(id) {
      const { editPost } = await graph(
        'mutation TiktokRelease($input: EditPostInput!) { editPost(input: $input) { __typename ... on PostActionSuccess { post { ' +
          FIELDS +
          ' } } } }',
        { input: { id, mode: 'shareNow', saveToDraft: false, schedulingType: 'automatic' } },
      );
      check(
        editPost?.__typename === 'PostActionSuccess' && editPost.post.id === id,
        'Buffer did not confirm the publish request',
      );
    },
  };
}

function verifyPost(post, disclosures) {
  const meta = post.metadata;
  check(post.assets?.length === 1 && post.assets[0].type === 'video', 'Buffer post does not hold one video');
  check(
    meta?.__typename === 'TiktokPostMetadata' &&
      Object.entries(disclosures).every(([name, value]) => meta[name] === value),
    'Buffer post is missing its TikTok disclosures',
  );
}

export async function publishTiktok({
  data,
  sponsor = null,
  slot,
  token,
  receipts,
  loadVideo,
  network = fetch,
  delay = sleep,
  attempts = 10,
}) {
  const text = tiktokCaption(data, sponsor);
  const disclosures = {
    isAiGenerated: Boolean(data.short),
    isBrandOrganic: true,
    isBrandedContent: Boolean(creditFor(sponsor)),
  };
  let phase = 'receipt',
    claim,
    // Until the release request starts, nothing can have reached TikTok.
    retryable = false;
  try {
    claim = await receipts.claim(slot, TIKTOK_RECEIPT, null, { resume: true });
    retryable = !claim.alreadyPosted && !claim.resumed;
    phase = 'Buffer lookup';
    const buffer = await bufferTiktok(token, network);
    const matches = (await buffer.posts()).filter((p) => sameText(p.text, text));
    check(matches.length <= 1, 'More than one Buffer post matches this edition');
    let post = matches[0];
    if (!post) {
      check(!claim.alreadyPosted, 'The posted edition is no longer in Buffer; nothing was resubmitted');
      check(!claim.resumed, 'An earlier attempt is unconfirmed and has no Buffer post; reconcile first');
      phase = 'original MP4';
      const video = await loadVideo();
      phase = 'Buffer upload';
      const assetId = await buffer.upload(video);
      phase = 'Buffer draft';
      post = await buffer.draft(text, assetId, disclosures);
      check(post?.id && post.status === 'draft' && sameText(post.text, text), 'Buffer did not confirm the draft');
    }
    verifyPost(post, disclosures);
    const { id } = post;
    if (post.status === 'draft' && !claim.alreadyPosted) {
      phase = 'publish request';
      retryable = false;
      await buffer.release(id);
    }
    phase = 'TikTok delivery';
    retryable = false;
    let link = null,
      recorded = claim.alreadyPosted;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt) await delay(15000);
      post = (await buffer.posts((p) => p.id === id)).find((p) => p.id === id);
      check(post, 'The Buffer post disappeared; nothing was resubmitted');
      check(
        !['error', 'needs_approval'].includes(post.status),
        'Buffer could not publish the post; review it in Buffer. No retry was submitted',
      );
      if (post.status !== 'sent') continue;
      if (!recorded) {
        await receipts.markPosted(slot, TIKTOK_RECEIPT, claim);
        recorded = true;
      }
      link = tiktokLink(post.externalLink);
      if (link) break;
    }
    check(post.status === 'sent', 'Buffer is still processing the post; a later run will check it');
    return {
      status: claim.alreadyPosted ? 'already-posted' : 'posted',
      url: link,
      public: link ? await publicVisibility(link, network) : null,
    };
  } catch (error) {
    if (retryable) await receipts.markFailed(slot, TIKTOK_RECEIPT, claim).catch(() => {});
    throw new Error(
      'TikTok ' + phase + ': ' + (error instanceof SafeFailure ? error.message : 'request failed or timed out'),
      { cause: error },
    );
  }
}

// The source directory is this run's render or, when an earlier run uploaded to
// YouTube, that run's saved copy. A fresh render is never substituted.
export async function originalVideo(dir, data, sponsor = null, read = readFile) {
  const manifest = JSON.parse(await read(dir + '/render.json', 'utf8'));
  const video = await read(dir + '/short.mp4');
  check(
    manifest.day === data.feature.day &&
      manifest.puzzle_id === data.feature.puzzle_id &&
      hash(video) === manifest.sha256?.video,
    'The saved MP4 does not match this edition',
  );
  // The credit in the video and the disclosures on the post must be the same booking.
  check(
    (manifest.social_credit_digest ?? null) === (sponsor?.digest ?? null),
    'The saved MP4 does not match the current sponsorship',
  );
  return video;
}

async function report(result) {
  console.log(JSON.stringify({ channel: 'tiktok', ...result }));
  if (!result.url) console.log('::warning::Buffer reports the TikTok post as sent but has not returned its link yet.');
  else if (result.public !== 'confirmed')
    console.log('::warning::TikTok post public visibility ' + result.public + '. Check ' + result.url);
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      '### TikTok\n\n' +
        (result.url ?? 'Link not available yet') +
        '\n\nPublic visibility: ' +
        (result.public ?? 'not checked') +
        '\n',
    );
}

async function cli(env = process.env) {
  if (process.argv[2] === 'check') {
    const posts = await (await bufferTiktok(env.BUFFER_API_KEY)).posts();
    console.log('Connected TikTok channel verified. Posts in Buffer: ' + posts.length);
    for (const p of posts.filter((x) => x.status === 'sent').slice(0, 10)) {
      const url = tiktokLink(p.externalLink);
      console.log(JSON.stringify({ url, public: url ? await publicVisibility(url) : null }));
    }
    return;
  }
  const now = new Date(),
    day = pacificDay(now);
  if (day < TIKTOK_START || env.TIKTOK_PAUSED === 'true') {
    console.log(JSON.stringify({ channel: 'tiktok', status: 'skipped', reason: day < TIKTOK_START ? 'before start date' : 'paused' }));
    return;
  }
  await checkLive(env, now, fetch);
  const data = await readFrozen(day);
  check(data, 'Frozen edition is missing');
  const sponsor = await readSocialSponsor({ env, now });
  await report(
    await publishTiktok({
      data,
      sponsor,
      slot: anchorDay(day),
      token: env.BUFFER_API_KEY,
      receipts: createGithubReceiptLedger({
        token: env.GITHUB_TOKEN,
        repo: env.GITHUB_REPOSITORY,
        issueNumber: 1135,
      }),
      loadVideo: () => originalVideo(env.TIKTOK_SOURCE, data, sponsor),
    }),
  );
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  cli().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
