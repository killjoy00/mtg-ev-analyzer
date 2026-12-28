import test from 'node:test';
import assert from 'node:assert/strict';
import { HOST_VOICE } from '../scripts/shorts-v2/plan.mjs';
import { planPick, PICK_SCRIPT, PICK_START } from '../scripts/shorts-v2/pick.mjs';
import { liveShort, verifyTimeline } from '../scripts/shorts-v2/live.mjs';
import { printId } from '../scripts/social-editorial.mjs';
import { prepareMotion, verifyFrozen } from '../scripts/social-motion-publisher.mjs';

function feature(counts = [27, 21], trophy = 0, prior = 1) {
  const players = counts.reduce((a, b) => a + b) + 5;
  const choices = counts.map((votes, i) => ({
    id: 'card-' + i,
    name: ['Small Spell', 'Big Creature', 'Third Spell'][i],
    image_url: 'https://cards.scryfall.io/normal/front/a/b/ab111111-0000-0000-0000-00000000000' + i + '.jpg',
    type_line: ['Instant', 'Creature', 'Sorcery'][i],
    mana_cost: ['{1}{W}', '{2}{R}{G}', '{U}'][i],
    votes,
    pct: Math.round((1000 * votes) / players) / 10,
  }));
  return {
    day: '2026-12-26',
    publication_day: PICK_START,
    environment: 'latest',
    set_id: 'trk',
    puzzle_id: 'sample',
    tier: counts.length,
    players,
    choices,
    other_votes: 5,
    trophy: choices[trophy],
    pick_number: prior + 1,
    prior_picks: Array.from({ length: prior }, () => ({ ...choices[0], name: 'Earlier Pick' })),
  };
}
const clip = (p, kind) => p.scenes.find((s) => s.kind === kind).clips[0];
const facts = (f) =>
  Object.fromEntries(
    f.choices.map((card, i) => {
      const id = printId(card);
      const oracle_text = [
        'Choose one —\n• Destroy target creature with power 4 or greater.\n• Draw a card.',
        'Landfall — Whenever a land you control enters, create a 2/2 red and green Worm creature token with "This token can\'t block."',
        'Draw two cards.',
      ][i];
      return [id, { id, name: card.name, mana_cost: card.mana_cost, oracle_text }];
    }),
  );

test('the new Michael read asks before the names and holds all results until after the clock', () => {
  const f = feature(),
    p = planPick(f, facts(f), PICK_START);
  assert.equal(p.voice, HOST_VOICE);
  assert.deepEqual(
    p.scenes.map((c) => c.kind),
    ['hook', 'prior', 'ask', 'option', 'choose', 'votes', 'trophy', 'end'],
  );
  assert.equal(p.prior[0].image, f.prior_picks[0].image_url);
  assert.equal(clip(p, 'prior').speech, "Here's what you have so far.");
  assert.equal(clip(p, 'ask').speech, "What's your pick?");
  assert.equal(clip(p, 'option').caption, p.cards.map((c) => c.short).join(' or ') + '?');
  assert.equal(clip(p, 'choose').speech, null);
  assert.equal(
    clip(p, 'votes').speech,
    'On Pack One dot pro, it was twenty-seven to twenty-one for Small Spell.',
  );
  assert.equal(clip(p, 'trophy').speech, 'The trophy drafter took it too.');
  const flipped = feature([21, 27], 1);
  flipped.choices.reverse();
  const other = planPick(flipped, facts(f), PICK_START);
  assert.deepEqual(other.scenes.slice(0, 5), p.scenes.slice(0, 5));
  assert.equal(p.title, other.title);
  assert.deepEqual(
    p.cards.map((c) => c.id),
    other.cards.map((c) => c.id),
  );
});

test('only matching printings support an ability or an effect-based hook', () => {
  const f = feature(),
    oracle = facts(f);
  const p = planPick(f, oracle, PICK_START);
  assert.match(p.title, /removal/i);
  assert.match(clip(p, 'hook').speech, /two-two every land drop/i);
  assert.match(p.cards.find((c) => c.id === 'card-0').detail, /4\+ power or draw/);
  assert.match(p.cards.find((c) => c.id === 'card-1').detail, /can’t block/);
  oracle[printId(f.choices[0])].name = 'Different Card';
  oracle[printId(f.choices[1])].mana_cost = '{G}';
  assert.deepEqual(planPick(f, oracle, PICK_START), planPick(f, {}, PICK_START));
});

test('common effects generalize to new cards and keep their targeting restrictions', () => {
  const f = feature(),
    oracle = facts(f);
  const spell = oracle[printId(f.choices[0])];
  spell.oracle_text = 'Small Spell deals 3 damage to target creature.';
  const detail = () => planPick(f, oracle, PICK_START).cards.find((c) => c.id === 'card-0').detail;
  assert.equal(detail(), 'Deals 3 to a creature.');
  spell.oracle_text = 'Small Spell deals 3 damage to target creature with flying.';
  assert.doesNotMatch(detail(), /Deals 3/);
});

test('a fresh pack omits the pool and a tie does not erase a different trophy choice', () => {
  const f = feature([21, 21, 14], 2, 0);
  const p = liveShort(f, facts(f), PICK_START, HOST_VOICE, PICK_SCRIPT);
  assert.equal(p.scenes[1].kind, 'ask');
  assert.equal(clip(p, 'choose').caption, 'Pick A, B or C');
  assert.match(clip(p, 'votes').speech, /tied at twenty-one votes each/);
  assert.equal(clip(p, 'trophy').speech, 'The trophy drafter took Third Spell.');
  assert.equal(p.other, 5);
  assert.equal(p.players, 61);
  assert.doesNotMatch(p.youtube.title, /votes|tied|missed|trophy|correct/i);
  assert.throws(() => liveShort(f, {}, PICK_START, HOST_VOICE, 'unknown'), /script/);
  assert.throws(() => liveShort(f, {}, PICK_START, 'am_liam', PICK_SCRIPT), /script/);
});

test('time the earlier cards for 2.2 seconds or longer and the silent decision for exactly three', () => {
  const p = planPick(feature(), {}, PICK_START);
  function timeline(lengths = {}) {
    let frame = 0;
    return p.scenes.map(({ kind, clips }) => {
      const start = frame;
      frame += lengths[kind] ?? 90;
      return { start, end: frame, kind, letter: null, highlight: null, caption: clips[0].caption };
    });
  }
  assert.equal(verifyTimeline(p, timeline({ prior: 66 })), 696);
  for (const lengths of [{ prior: 65 }, { choose: 89 }, { choose: 91 }, { end: 500 }]) {
    assert.throws(() => verifyTimeline(p, timeline(lengths)));
  }
  const v2 = { ...p, script: 'pick-v2' };
  assert.equal(verifyTimeline(p, timeline({ ask: 33 })), 663);
  assert.equal(verifyTimeline(v2, timeline({ ask: 38 })), 668);
  for (const lengths of [{ ask: 37 }, { prior: 65 }, { choose: 89 }, { choose: 91 }]) {
    assert.throws(() => verifyTimeline(v2, timeline(lengths)));
  }
  clip(p, 'choose').speech = 'Pick now.';
  assert.throws(() => verifyTimeline(p, timeline()), /silent/);
});

test('the scheduler switches on publication day and reads cached scripts independently of the new selection', async () => {
  const f = feature([25, 25]);
  const env = {
    SOCIAL_MOTION_ACTIVE: 'true',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    MANUAL_LIVE: 'true',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_REPOSITORY: 'killjoy00/mtg-ev-analyzer',
    GITHUB_SHA: 'a'.repeat(40),
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_TOKEN: 'test',
    PACKONE_SHORTS_HOST_START: '2026-12-25',
  };
  const row = {
    environment: f.environment,
    round: 1,
    set_id: f.set_id,
    puzzle_id: f.puzzle_id,
    pick_number: f.pick_number,
    payload: {
      prior_picks: f.prior_picks,
      candidates: f.choices.map((c) => ({ ...c, model_probability: 0.5 })),
      historical_pick_id: f.trophy.id,
    },
    votes: Object.fromEntries(f.choices.map((c) => [c.id, c.votes])),
  };
  const prepare = (day, cached) =>
    prepareMotion({
      env,
      now: new Date(day + 'T15:10:00Z'),
      ledger: { list: async () => [] },
      read: async () => {
        if (cached) return JSON.stringify(cached);
        throw Object.assign(Error(), { code: 'ENOENT' });
      },
      fetcher: async (url) =>
        url.includes('scryfall')
          ? { ok: false }
          : { ok: true, json: async () => ({ object: { sha: env.GITHUB_SHA } }) },
      rowsFor: async () => [row],
    });
  const old = (await prepare('2026-12-27')).data;
  assert.equal(old.short.voice, HOST_VOICE);
  assert.equal(old.short.script, undefined);
  assert.throws(() => liveShort(old.feature, old.oracle, '2026-12-27', HOST_VOICE, PICK_SCRIPT), /script/);
  const { data } = await prepare('2026-12-28');
  assert.equal(data.short.script, 'pick-v1');
  assert.throws(() => liveShort(data.feature, data.oracle, PICK_START, HOST_VOICE, 'pick-v2'), /script/);

  const nextDay = '2026-12-29';
  const next = (await prepare(nextDay)).data;
  assert.equal(next.short.script, 'pick-v2');
  const v1 = liveShort(next.feature, next.oracle, nextDay, HOST_VOICE, 'pick-v1');
  assert.deepEqual(next.short, { ...v1, script: 'pick-v2' });
  const saved = { ...next, short: v1 };
  assert.deepEqual((await prepare(nextDay, saved)).data.short, v1);
  const legacy = { ...data, short: liveShort(data.feature, data.oracle, PICK_START, HOST_VOICE) };
  assert.deepEqual((await prepare(PICK_START, legacy)).data.short, legacy.short);
  env.PACKONE_SHORTS_HOST_START = '2099-01-01';
  assert.deepEqual((await prepare(PICK_START, data)).data.short, data.short);
  assert.deepEqual((await prepare(nextDay, next)).data.short, next.short);
  clip(data.short, 'ask').speech = 'Changed';
  assert.throws(() => verifyFrozen(data, PICK_START), /frozen evidence/);
});
