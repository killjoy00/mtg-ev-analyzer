// Only the shared motion publisher holds posting credentials and claims receipts.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { assertNarrationText, planShort, CASTER_VOICE, HOST_VOICE, KOKORO_VOICE, NANO_VOICE } from './plan.mjs';
import { isPickScript, PICK_V2, versionedPick } from './pick-versions.mjs';
import { socialCreditFor } from '../social-sponsor-delivery.mjs';

const run = promisify(execFile);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (object) => digest(JSON.stringify(object));
export const firstSlot = '2026-12-14';
export function liveShort(f, oracle, day, voice = KOKORO_VOICE, script) {
  if (day < firstSlot || f.publication_day !== day) throw Error('Invalid narrated publication day');
  if (script !== undefined && voice !== HOST_VOICE) throw Error('Unknown narration script for voice');
  const short = script === undefined
    ? planShort(f, oracle, day, { voice })
    : versionedPick(f, oracle, day, script);
  const label = short.set + ' · P1P' + short.pick;
  const title = short.title + ' | ' + label + ' #Shorts';
  const description = [
    label,
    short.series,
    '',
    ...short.cards.map((c) => c.letter + '. ' + c.name),
    '',
    'Play eight picks free at PackOne.pro. Link in profile.',
    'Card images via Scryfall.',
    '#MTG #MTGDraft #Shorts',
  ].join('\n');
  return {
    ...short,
    preview: false,
    youtube: { title: title.length <= 100 ? title : label + ' | What would you pick? #Shorts', description },
  };
}
function clipsFor(short) {
  return short.scenes.flatMap((scene) =>
    scene.clips.map((c) => {
      if (isPickScript(short.script) && scene.kind === 'choose') {
        if (c.speech !== null) throw Error('Countdown must be silent');
      } else assertNarrationText(c.speech);
      return {
        kind: scene.kind,
        letter: scene.letter ?? null,
        caption: assertNarrationText(c.caption),
        highlight: c.highlight ?? null,
      };
    }),
  );
}
export function verifyTimeline(short, timeline) {
  const clips = clipsFor(short);
  if (!Array.isArray(timeline) || timeline.length !== clips.length) throw Error('Missing narration cues');
  let frame = 0;
  for (const [i, cue] of timeline.entries()) {
    if (
      cue.start !== frame ||
      !Number.isSafeInteger(cue.end) ||
      cue.end <= frame ||
      Object.entries(clips[i]).some(([k, v]) => cue[k] !== v) ||
      (cue.kind === 'choose' && cue.end - frame < 90) ||
      (isPickScript(short.script) && (
        (cue.kind === 'prior' && cue.end - frame < 66) ||
        (short.script === PICK_V2 && cue.kind === 'ask' && cue.end - frame < 38) ||
        (cue.kind === 'choose' && cue.end - frame !== 90)
      ))
    )
      throw Error('Narration does not match frozen script');
    frame = cue.end;
  }
  if (frame < (short.voice === NANO_VOICE ? 25 : 15) * 30 || frame > 35 * 30) throw Error('Invalid narrated duration');
  return frame;
}
export function validNarration(short, manifest, sponsor) {
  const a = manifest.audio;
  if (!short) return !manifest.short_digest && a?.narration === false;
  if (
    a?.narration !== true ||
    a.voice !== short.voice ||
    manifest.short_digest !== fingerprint(short) ||
    manifest.youtube_credit !== Boolean(socialCreditFor(sponsor, 'youtube'))
  )
    return false;
  return manifest.seconds === verifyTimeline(short, manifest.cues) / 30;
}
export async function renderNarrated({ short, plan, out, graphicBytes, sponsor }) {
  if (
    ![KOKORO_VOICE, NANO_VOICE, CASTER_VOICE, HOST_VOICE].includes(short.voice) ||
    short.preview !== false ||
    short.version !== 'shorts-v2' ||
    short.puzzle !== plan.puzzle_id ||
    short.day !== plan.day
  )
    throw Error('Expected frozen release script');
  clipsFor(short);
  const tmp = await mkdtemp(join(out, '.narration-'));
  const credit = socialCreditFor(sponsor, 'youtube');
  try {
    await writeFile(join(tmp, 'plan.json'), JSON.stringify({ ...short, credit }), { mode: 0o600 });
    // Do not give the model or the codec access to the job's publishing secrets.
    const env = Object.fromEntries(
      [
        'PATH',
        'HOME',
        'LANG',
        'LD_LIBRARY_PATH',
        'PACK_ONE_VOICE_CACHE',
        'PACK_ONE_NANO_CACHE',
        'HTTPS_PROXY',
        'HTTP_PROXY',
        'NO_PROXY',
        'SSL_CERT_FILE',
      ]
        .filter((k) => process.env[k])
        .map((k) => [k, process.env[k]]),
    );
    await run('python', ['scripts/shorts-v2/render.py', tmp, '--release'], { env, timeout: 480000 });
    const cues = JSON.parse(await readFile(join(tmp, 'timeline.json'), 'utf8'));
    const frames = verifyTimeline(short, cues);
    const file = join(tmp, 'short.mp4');
    const { streams } = JSON.parse(
      (await run('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file], { env, timeout: 30000 }))
        .stdout,
    );
    const video = streams.find((s) => s.codec_type === 'video'),
      audio = streams.find((s) => s.codec_type === 'audio');
    if (
      streams.length !== 2 ||
      video?.width !== 1080 ||
      video.height !== 1920 ||
      video.codec_name !== 'h264' ||
      video.r_frame_rate !== '30/1' ||
      Number(video.nb_frames) !== frames ||
      audio?.codec_name !== 'aac' ||
      ![video, audio].every((s) => Math.abs(Number(s.duration) - frames / 30) < 0.05)
    )
      throw Error('Invalid narrated MP4');
    const image = await readFile(join(out, 'bluesky.jpg'));
    if (image.length !== graphicBytes || graphicBytes > 1000000) throw Error('Invalid question image');
    const manifest = {
      day: short.day,
      puzzle_id: short.puzzle,
      template: plan.version,
      seconds: frames / 30,
      width: 1080,
      height: 1920,
      frames_per_second: 30,
      choices: short.cards.length,
      real_card_art: true,
      preview_only: false,
      ...(sponsor ? { social_credit_digest: sponsor.digest } : {}),
      short_digest: fingerprint(short),
      youtube_credit: Boolean(credit),
      sha256: { image: digest(image), video: digest(await readFile(file)), plan: fingerprint(plan) },
      question_image: { width: 1200, height: 1500, bytes: graphicBytes, shows_results: false },
      audio: { original: true, narration: true, voice: short.voice },
      cues,
    };
    await rename(file, join(out, 'short.mp4'));
    await writeFile(join(out, 'editorial.json'), JSON.stringify(plan, null, 2) + '\n');
    await writeFile(join(out, 'render.json'), JSON.stringify(manifest, null, 2) + '\n');
    return { format: short.version, seconds: manifest.seconds, day: short.day };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
