// Private synthesis regression. No network beyond the production voice model,
// no production data, no images, no provider credentials or public upload.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { planShort, KOKORO_VOICE, NANO_VOICE } from './plan.mjs';
import { printId } from '../social-editorial.mjs';
import { verifyTimeline } from './live.mjs';

const dest = process.argv[2];
const voice = process.argv.includes("--nano") ? NANO_VOICE : KOKORO_VOICE;
if (!dest) throw Error('Specify a private output directory');
mkdirSync(dest, { recursive: true });
const card = (i, name, mana_cost, votes) => ({
  id: 'fixture-' + i,
  name, mana_cost, votes, type_line: 'Instant',
  pct: Math.round(votes * 1000 / 60) / 10,
  image_url: 'https://cards.scryfall.io/normal/front/a/b/ab111111-0000-0000-0000-00000000000' + i + '.jpg',
});
const choices = [card(0, 'Fast Spell', '{1}{W}', 36), card(1, 'Big Spell', '{3}{U}', 20)];
const prior_picks = [card(2, 'First Spell', '{W}', 0), card(3, 'Second Spell', '{1}{W}', 0)];
const id = printId(choices[0]);
const feature = {
  day: '2020-01-01', environment: 'latest', set_id: 'trk', puzzle_id: 'narration-regression',
  tier: 2, players: 60, choices, other_votes: 4, trophy: choices[0], pick_number: 3, prior_picks,
};
const plan = planShort(feature, { [id]: { ...choices[0], id, oracle_text: 'Draw a card.' } }, undefined, { voice });
const clips = plan.scenes.flatMap(s => s.clips);
assert.ok(clips.some(c => c.caption === (voice === NANO_VOICE ? 'Here’s what the drafter took so far.' : "The drafter's previous picks both need white mana.")));
assert.ok(clips.some(c => c.caption === 'Fast Spell. Card draw.'));
assert.ok(clips.every(c => !/undefined/i.test(c.caption + c.speech)));
writeFileSync(join(dest, 'plan.json'), JSON.stringify(plan));
execFileSync('python', ['-c', [
  'import json, sys',
  'from pathlib import Path',
  'import numpy as np',
  'from scipy.io import wavfile',
  "sys.path.insert(0, 'scripts/shorts-v2')",
  'from audio_track import pad_nano_visual_holds, synthesize',
  "mock = [dict(start=0, end=40, kind='option', letter='A'), dict(start=40, end=130, kind='choose', letter=None), dict(start=130, end=175, kind='end', letter=None)]",
  'samples = [(cue["start"] / 30 + .045, None) for cue in mock]',
  'pad_nano_visual_holds(mock, samples)',
  'assert mock[1]["end"] - mock[1]["start"] == 90 and mock[-1]["end"] == 750',
  'assert all(abs(st - (cue["start"] / 30 + .045)) < 1e-9 for (st, _), cue in zip(samples, mock))',
  'p = Path(sys.argv[1])',
  "plan = json.loads((p / 'plan.json').read_text())",
  "cues = synthesize(plan, p / 'mix.wav')",
  "(p / 'timeline.json').write_text(json.dumps(cues))",
  "rate, wave = wavfile.read(p / 'mix.wav')",
  "assert rate == 48000 and len(wave) == cues[-1]['end'] * (rate // 30)",
  'assert np.max(np.abs(wave.astype(np.int32))) > 100',
  "print(f'Production voice rendered {len(wave)/rate:.2f}s of private audio')",
].join('\n'), dest], { stdio: 'inherit' });
const cues = JSON.parse(readFileSync(join(dest, 'timeline.json'), 'utf8'));
console.log('Verified narration frames:', verifyTimeline(plan, cues));
