import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { selectSocialSponsor } from '../scripts/social-sponsor-delivery.mjs';
import { editorialPlan } from '../scripts/social-editorial.mjs';
import { liveShort, firstSlot, verifyTimeline } from '../scripts/shorts-v2/live.mjs';
import {
  motionHash,
  verifyMotionMedia,
  verifyFrozen,
  readFrozen,
  publishMotion,
  receiptRecord,
} from '../scripts/social-motion-publisher.mjs';

const day = '2026-12-14';
const feature = {
  ...JSON.parse(readFileSync(new URL('./fixtures/social-debate-seven-real.json', import.meta.url)))
    .examples[0],
  day: '2026-12-13',
  publication_day: day,
};
const short = liveShort(feature, {}, day),
  plan = editorialPlan(feature);
const data = { feature, short, plan, oracle: {}, publication_day: day };
const hash = (x) => createHash('sha256').update(x).digest('hex');
const image = Buffer.alloc(1000),
  video = Buffer.alloc(110000);
let frame = 0;
const cues = short.scenes.flatMap((scene) =>
  scene.clips.map((c) => {
    const start = frame;
    frame += scene.kind === 'choose' ? 90 : 45;
    return {
      start,
      end: frame,
      caption: c.caption,
      kind: scene.kind,
      highlight: c.highlight ?? null,
      letter: scene.letter ?? null,
    };
  }),
);
const manifest = {
  day: feature.day,
  puzzle_id: feature.puzzle_id,
  template: plan.version,
  seconds: frame / 30,
  width: 1080,
  height: 1920,
  frames_per_second: 30,
  choices: feature.tier,
  real_card_art: true,
  preview_only: false,
  sha256: { plan: motionHash(plan), image: hash(image), video: hash(video) },
  question_image: { width: 1200, height: 1500, bytes: image.length, shows_results: false },
  audio: { narration: true, original: true, voice: short.voice },
  cues,
  short_digest: motionHash(short),
  youtube_credit: false,
};
test('V2 starts with a new slot, keeps existing receipt identities and rejects script edits', () => {
  assert.equal(firstSlot, day);
  assert.throws(() => liveShort({ ...feature, publication_day: '2026-12-13' }, {}, '2026-12-13'));
  const { short: removed, ...legacy } = data;
  assert.equal(verifyFrozen(legacy, day), legacy);
  assert.notEqual(receiptRecord(data).digest, receiptRecord(legacy).digest);
  assert.equal(verifyFrozen(data, day), data);
  assert.throws(() => verifyFrozen({ ...data, short: { ...short, preview: true } }, day));
  assert.throws(() => verifyFrozen({ ...data, short: { ...short, youtube: { title: 'Other video' } } }, day));
});
test('release requires exact narration, captions, choice timing and channel-specific attribution', () => {
  assert.ok(verifyMotionMedia(data, manifest, { day }));
  for (const patch of [
    { audio: { ...manifest.audio, narration: false } },
    { preview_only: true },
    { short_digest: 'bad' },
    { seconds: 99 },
    { cues: cues.slice(1) },
    { cues: cues.map((c) => (c.kind === 'votes' ? { ...c, caption: 'wrong vote' } : c)) },
  ]) {
    assert.throws(() => verifyMotionMedia(data, { ...manifest, ...patch }, { day }));
  }
  const sponsor = { digest: 'b'.repeat(64), credit: 'Sponsored by Fictional Cards', channels: ['youtube'] };
  const m = { ...manifest, social_credit_digest: sponsor.digest };
  assert.throws(() => verifyMotionMedia(data, m, { day, sponsor }));
  assert.ok(verifyMotionMedia(data, { ...m, youtube_credit: true }, { day, sponsor }));
  assert.ok(verifyMotionMedia(data, m, { day, sponsor: { ...sponsor, channels: ['bluesky'] } }));
  assert.throws(() => verifyMotionMedia(data, m, { day }));
});
async function publicationFixture({ channels = [], disclosure = true, visibility = 'public', paused = false, missing = false } = {}) {
  const booking = {id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',revision:1,sponsor:'Fictional Cards',
    starts_at:day+'T00:00:00Z',ends_at:day+'T23:59:59Z',channels};
  const sponsor = channels.length ? selectSocialSponsor([booking],new Date(day+'T16:00:00Z')) : null;
  const paid = channels.includes('youtube');
  const env = {
    GITHUB_REPOSITORY: 'killjoy00/mtg-ev-analyzer',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    MANUAL_LIVE: 'true',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_SHA: 'a'.repeat(40),
    GITHUB_TOKEN: 'fixture',
    SOCIAL_MOTION_ACTIVE: 'true',
    PACKONE_YOUTUBE_CLIENT_ID: 'test',
    PACKONE_YOUTUBE_CLIENT_SECRET: 'test',
    PACKONE_YOUTUBE_REFRESH_TOKEN: 'test',
  };
  env.PACKONE_SOCIAL_SPONSORSHIP_ENABLED = String(Boolean(sponsor));
  if (paused) env.YOUTUBE_PAUSED = 'true';
  if (missing) for (const key of Object.keys(env)) if (key.startsWith('PACKONE_YOUTUBE_')) delete env[key];
  const files = {
    'plan.json': JSON.stringify(data),
    'render.json': JSON.stringify(sponsor ? { ...manifest, social_credit_digest: sponsor.digest, youtube_credit: paid } : manifest),
    'short.mp4': video,
    'bluesky.jpg': image,
    'editorial.json': JSON.stringify(plan),
  };
  const rows = [];
  let uploads = 0;
  const ok = (value) => ({ ok: true, status: 200, json: async () => value });
  const fetcher = async (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/git/ref/heads/main')) return ok({ object: { sha: env.GITHUB_SHA } });
    if (u.hostname === 'api.github.com' && u.pathname.includes('/comments')) {
      if (init.method === 'POST') {
        const c = { id: rows.length + 1, user: { login: 'github-actions[bot]' }, ...JSON.parse(init.body) };
        rows.push(c);
        return ok(c);
      }
      if (init.method === 'PATCH') {
        const row = rows[Number(u.pathname.split('/').at(-1)) - 1];
        Object.assign(row, JSON.parse(init.body));
        return ok(row);
      }
      return ok(rows);
    }
    if (u.hostname === 'oauth2.googleapis.com') return ok({ access_token: 'fixture-only' });
    if (u.hostname === 'www.googleapis.com' && init.method === 'POST') {
      const metadata = JSON.parse(init.body);
      assert.equal(Boolean(metadata.paidProductPlacementDetails?.hasPaidProductPlacement), paid);
      assert.equal(metadata.snippet.description.startsWith('Sponsored by Fictional Cards'), paid);
      assert.equal(metadata.snippet.title, short.youtube.title);
      assert.doesNotMatch(metadata.snippet.description, /fan content|endorsed by Wizards/i);
      assert.match(metadata.snippet.description, /Scryfall/);
      return {
        ok: true,
        headers: { get: () => 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=test' },
      };
    }
    if (u.hostname === 'www.googleapis.com' && init.method === 'PUT') {
      uploads++;
      return ok({ id: 'vidAAAAAAAA', status: { privacyStatus: visibility }, paidProductPlacementDetails: { hasPaidProductPlacement: disclosure } });
    }
    throw Error('Unexpected network request');
  };
  const call = () =>
    publishMotion({
      env,
      now: new Date(day + 'T16:00:00Z'),
      fetcher,
      rowsFor: async () => [booking],
      read: async (path) => files[path.split('/').at(-1)],
    });
  return {call,rows,get uploads(){return uploads;}};
}

test('confirmed public uploads survive retries with no duplicate and no sponsor details in the ledger', async () => {
  for (const channels of [[], ['youtube']]) {
    const f = await publicationFixture({channels});
    assert.equal((await f.call()).channels[0].status, 'posted');
    assert.equal((await f.call()).channels[0].status, 'already-posted');
    assert.equal(f.uploads, 1);
    assert.doesNotMatch(JSON.stringify(f.rows),/Fictional Cards|aaaaaaaa-aaaa/);
  }
});

test('missing paid disclosure or visibility remains unconfirmed on retry without a second upload', async () => {
  for (const opts of [{disclosure:false},{visibility:'private'}]) {
    const f = await publicationFixture({channels:['youtube'],...opts});
    for (let i=0;i<2;i++) await assert.rejects(f.call(),/Motion publication incomplete/);
    assert.equal(f.uploads, 1);
  }
});

test('a missing or paused reserved channel is surfaced without blocking the other channel', async () => {
  for (const opts of [{missing:true},{paused:true}]) {
    const f = await publicationFixture({channels:['youtube'],...opts});
    await assert.rejects(f.call(),/youtube reserved publication unconfirmed/);
    assert.equal(f.uploads, 0);
  }
  const f = await publicationFixture({channels:['bluesky','youtube']});
  for (let i=0;i<2;i++) await assert.rejects(f.call(),/bluesky reserved publication unconfirmed/);
  assert.equal(f.uploads, 1);
});

test('frozen script with valid captions but malformed speech is rejected', () => {
  assert.ok(verifyTimeline(short, cues) > 0);
  for (const field of ['speech', 'caption']) {
    const bad = structuredClone(short);
    bad.scenes[0].clips[0][field] = 'undefined';
    assert.throws(() => verifyTimeline(bad, cues), /Invalid narration text/);
  }
});

test('the original narrated slot can finish its receipt-bound reveal without authorizing a stale upload', async () => {
  const old = structuredClone(data);
  old.short.scenes[0].clips[0].speech = 'undefined';
  const reservation = receiptRecord(old);
  const read = async () => JSON.stringify(old);
  assert.throws(() => verifyFrozen(old, day), /Narrated script does not match frozen evidence/);
  await assert.rejects(readFrozen(day, { read }), /Narrated script does not match frozen evidence/);
  assert.deepEqual(await readFrozen(day, { read, revealReservation: reservation }), old);
  await assert.rejects(readFrozen(day, { read, revealReservation: receiptRecord(data) }), /differs from durable reservation/);
  assert.throws(() => verifyMotionMedia(old, manifest, { day }), /Narrated script does not match frozen evidence/);
  const nextDay = '2026-12-15';
  const nextFeature = { ...feature, publication_day: nextDay };
  const next = { ...data, feature: nextFeature, publication_day: nextDay, short: liveShort(nextFeature, {}, nextDay) };
  next.short.scenes[0].clips[0].speech = 'undefined';
  assert.throws(() => verifyFrozen(next, nextDay, { revealReservation: receiptRecord(next) }), /Narrated script does not match frozen evidence/);
});

test('Nano is selected only at the pilot date and does not reinterpret frozen bytes', async () => {
  const { voiceForNewMotion } = await import('../scripts/social-motion-publisher.mjs');
  const { CASTER_VOICE, HOST_VOICE, NANO_VOICE, KOKORO_VOICE } = await import('../scripts/shorts-v2/plan.mjs');
  assert.equal(voiceForNewMotion(day, undefined), KOKORO_VOICE);
  assert.equal(voiceForNewMotion(day, '2026-12-17'), KOKORO_VOICE);
  assert.equal(voiceForNewMotion('2026-12-17', '2026-12-17'), NANO_VOICE);
  assert.throws(() => voiceForNewMotion(day, 'enabled'));
  assert.equal(voiceForNewMotion('2026-12-23', '2026-12-17', '2026-12-24'), NANO_VOICE);
  assert.equal(voiceForNewMotion('2026-12-24', '2026-12-17', '2026-12-24'), CASTER_VOICE);
  assert.equal(voiceForNewMotion('2026-12-24', '2026-12-17', '2099-01-01'), NANO_VOICE);
  assert.throws(() => voiceForNewMotion(day, undefined, 'enabled'));
  assert.equal(voiceForNewMotion('2026-12-24', '2026-12-17', '2026-12-24', '2026-12-25'), CASTER_VOICE);
  assert.equal(voiceForNewMotion('2026-12-25', '2026-12-17', '2026-12-24', '2026-12-25'), HOST_VOICE);
  assert.equal(voiceForNewMotion('2026-12-25', '2026-12-17', '2026-12-24', '2099-01-01'), CASTER_VOICE);
  const nano = liveShort(feature, {}, day, NANO_VOICE);
  const alternate = { ...data, short: nano };
  assert.equal(verifyFrozen(data, day), data);
  assert.equal(verifyFrozen(alternate, day), alternate);
  const dare = { ...data, short: liveShort(feature, {}, day, CASTER_VOICE) };
  assert.equal(verifyFrozen(dare, day), dare);
  const hosted = { ...data, short: liveShort(feature, {}, day, HOST_VOICE) };
  assert.equal(verifyFrozen(hosted, day), hosted);
  assert.match(dare.short.youtube.title, /\| .+ · P1P\d #Shorts$/);
  assert.deepEqual(nano.cards, short.cards);
  assert.deepEqual(nano.youtube, short.youtube);
  assert.equal(nano.trophy, short.trophy);
  assert.notEqual(receiptRecord(alternate).digest, receiptRecord(data).digest);
  assert.throws(() => verifyFrozen({ ...data, short: { ...short, voice: NANO_VOICE } }, day));
  assert.throws(() => verifyFrozen({ ...data, short: { ...short, voice: 'bogus' } }, day));
  assert.throws(() => verifyMotionMedia(data, { ...manifest, audio: { ...manifest.audio, voice: NANO_VOICE } }, { day }));
});
