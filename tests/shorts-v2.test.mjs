import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNarrationText, planShort, pronounce, CASTER_VOICE, HOST_VOICE, NANO_VOICE } from '../scripts/shorts-v2/plan.mjs';
import { printId } from '../scripts/social-editorial.mjs';

function feature(counts = [35, 16], other = 4) {
  const players = counts.reduce((a, b) => a + b) + other;
  const choices = counts.map((votes, i) => ({
    id: 'option-' + i,
    name: ['Fast Spell', 'Big Spell', 'Third Spell'][i],
    image_url: 'https://cards.scryfall.io/normal/front/a/b/ab111111-0000-0000-0000-00000000000' + i + '.jpg',
    type_line: 'Instant',
    mana_cost: ['{U}', '{4}{R}', '{R/G}'][i],
    votes,
    pct: Math.round((votes * 1000) / players) / 10,
  }));
  return {
    day: '2020-01-01',
    environment: 'latest',
    set_id: 'trk',
    puzzle_id: 'test-pick',
    tier: choices.length,
    players,
    choices,
    other_votes: other,
    trophy: { ...choices[1] },
    pick_number: 1,
    prior_picks: [],
  };
}
const scene = (p, k) => p.scenes.find((x) => x.kind === k);
test('spoken overrides never leak to display text', () => {
  assert.equal(
    pronounce('Mana and two-mana at PackOne.pro. Dal. Unsummon. 2/1.'),
    'manna and two-manna at Pack One dot pro. Dahl. Un-summon. two-one.',
  );
  assert.equal(pronounce('Manager and manatee'), 'Manager and manatee');
  const p = planShort(feature());
  assert.equal(p.voice, 'af_heart');
  assert.ok(
    p.scenes.flatMap((s) => s.clips).some((c) => c.caption.includes('mana') && c.speech.includes('manna')),
  );
});
test('no current Daily, vote corruption, invalid printing or missing context', () => {
  const f = feature();
  assert.throws(() => planShort(f, {}, f.day));
  assert.throws(() => planShort({ ...f, other_votes: -1 }));
  assert.throws(() => planShort({ ...f, players: 99 }));
  assert.throws(() => planShort({ ...f, pick_number: 2 }));
  assert.throws(() => planShort({ ...f, trophy: { ...f.trophy, name: 'Wrong' } }));
  assert.throws(() =>
    planShort({ ...f, choices: [f.choices[0], { ...f.choices[1], image_url: f.choices[0].image_url }] }),
  );
});
test('same letters across vote changes, frozen input and every reveal', () => {
  const f = feature(),
    before = structuredClone(f),
    p = planShort(f);
  assert.deepEqual(f, before);
  assert.deepEqual(p, planShort(f));
  assert.deepEqual(
    p.cards.map((x) => x.id),
    planShort(feature([16, 35])).cards.map((x) => x.id),
  );
  assert.equal(p.cards.find((c) => c.letter === p.trophy).id, f.trophy.id);
  assert.equal(p.series, 'The upset');
  assert.equal(p.other, 4);
  assert.equal(p.preview, true);
  assert.deepEqual(
    p.scenes.map((x) => x.kind),
    ['hook', 'option', 'option', 'choose', 'votes', 'trophy', 'end'],
  );
  const clips = scene(p, 'votes').clips;
  assert.match(clips[0].speech, /Pack One dot pro, Fast Spell won/);
  assert.deepEqual(
    clips.filter((c) => c.highlight).map((c) => c.highlight),
    p.votes,
  );
  assert.match(scene(p, 'trophy').clips.at(-1).caption, /Big Spell/);
});
test('three-way and hybrid mana preserve context without guessing a cost', () => {
  const f = feature([23, 22, 18], 2);
  f.pick_number = 2;
  f.prior_picks = [f.choices[0]];
  const p = planShort(f);
  assert.equal(p.series, 'The challenge');
  assert.match(scene(p, 'prior').clips[0].caption, /blue/);
  assert.equal(p.cards.find((c) => c.id === 'option-2').cost, 'Hybrid');
  assert.equal(p.votes.length, 3);
  assert.match(scene(p, 'votes').clips.at(-1).caption, /22 picked Big Spell/);
});
test('ties never announce a sole winner', () => {
  for (const f of [feature([25, 25], 0), feature([20, 20, 20], 0)]) {
    const p = planShort(f);
    assert.match(scene(p, 'votes').clips[0].caption, /tie!/);
    assert.doesNotMatch(JSON.stringify(scene(p, 'votes')), / won!/);
  }
});
test('only matched Oracle printings can supply ability commentary', () => {
  const f = feature(),
    card = f.choices[0],
    id = printId(card);
  const record = { ...card, id, oracle_text: "Return target creature to its owner's hand." };
  const spoken = (rec) => JSON.stringify(planShort(f, { [id]: rec }).scenes);
  assert.match(spoken(record), /Bounce a creature/);
  for (const patch of [{ name: 'Unrelated' }, { id: 'other' }, { mana_cost: '{B}' }])
    assert.doesNotMatch(spoken({ ...record, ...patch }), /Bounce a creature/);
});
test('a replayable token spell supports the hook only with matching rules', () => {
  const f = feature([32, 21, 15], 3),
    c = f.choices[1];
  c.name = 'Replay';
  c.mana_cost = '{1}{R}';
  f.trophy = { ...c };
  const id = printId(c);
  const record = {
    id,
    name: c.name,
    mana_cost: c.mana_cost,
    oracle_text:
      "Create a 2/1 red Klingon Warrior creature token with haste.\nBeam me up {2}{R} (You may cast this card from your graveyard for {2}{R} if you also return a creature you control to its owner's hand. Then exile this spell.)",
  };
  const p = planShort(f, { [id]: record });
  assert.match(p.title, /Klingon/);
  assert.match(JSON.stringify(p.scenes), /returning a creature you control/);
  assert.doesNotMatch(planShort(f).title, /Klingon/);
  assert.equal(p.series, 'Hot take');
});
test('a vote change must not change the options or their labels', () => {
  const winners = new Set();
  for (let n = 0; n < 32; n++) {
    const f = feature([24, 21, 16], 2);
    f.puzzle_id = 'case-' + n;
    const p = planShort(f);
    winners.add(p.votes[0]);
    f.choices.reverse();
    assert.deepEqual(planShort(f), p);
  }
  assert.equal(winners.size, 3);
});

test('shared verified role narration uses the resolved card name instead of undefined', () => {
  const f = feature(), card = f.choices[0], id = printId(card);
  card.name = 'Fast Spell, the Swift';
  const record = { ...card, id, oracle_text: 'Draw a card.' };
  const p = planShort(f, { [id]: record });
  const option = p.scenes.find((s) => s.kind === 'option' && s.letter === p.cards.find((c) => c.id === card.id).letter);
  assert.equal(option.clips[0].caption, 'Fast Spell. Card draw.');
  assert.equal(option.clips[0].speech, 'Fast Spell. Card draw.');
  assert.doesNotMatch(JSON.stringify(p.scenes), /undefined/i);
  // Ambiguous nicknames must use the same full name as the displayed card.
  f.choices[1].name = 'Fast Spell, the Bold';
  f.trophy = { ...f.choices[1] };
  const ambiguous = planShort(f, { [id]: record });
  assert.ok(ambiguous.scenes.some((s) => s.kind === 'option' && s.clips[0].caption === 'Fast Spell, the Swift. Card draw.'));
});
test('reject empty or unresolved narration before it becomes speech', () => {
  for (const text of [undefined, null, '', ' ', 'Undefined. Card draw.', '[object Object]', '${card.name}'])
    assert.throws(() => assertNarrationText(text), /Invalid narration text/);
  assert.equal(assertNarrationText('Null Rod.'), 'Null Rod.');
  const f = feature();
  f.choices[0].name = 'undefined';
  assert.throws(() => planShort(f), /Invalid narration text/);
});

test('prior context explicitly identifies the original drafter and reads naturally', () => {
  const cases = [
    [['{W}'], "The drafter's first pick needs white mana."],
    [['{W}', '{1}{W}'], "The drafter's previous picks both need white mana."],
    [['{W}', '{1}{W}', '{W}{U}'], "The drafter's previous picks all need white mana."],
    [['{W}', '{1}{W}', '{B}'], "2 of the drafter's 3 previous picks need white mana."],
    [['{W}', '{U}'], "Here are the drafter's previous picks. What fits?"],
    [['{W/U}'], "Here's the drafter's first pick. What fits?"],
  ];
  for (const [costs, caption] of cases) {
    const f = feature();
    f.prior_picks = costs.map((mana_cost, i) => ({
      ...f.choices[0],
      id: 'prior-' + i,
      name: 'Prior card ' + i,
      mana_cost,
    }));
    f.pick_number = costs.length + 1;
    const clip = scene(planShort(f), 'prior').clips[0];
    assert.equal(clip.caption, caption);
    assert.equal(clip.speech, pronounce(caption));
  }
  assert.equal(scene(planShort(feature()), 'prior'), undefined);
});

test('Nano-specific exact card pronunciation keeps captions and Kokoro intact', () => {
  const f = feature();
  f.choices[0].name = 'Species 8472';
  const [stock, nano] = [planShort(f), planShort(f, {}, undefined, { voice: NANO_VOICE })];
  assert.deepEqual(nano.cards, stock.cards);
  for (const [plan, speech] of [[stock, 'Species 8472 for 1 manna.'], [nano, 'Species eight four seven two for 1 manna.']]) {
    assert.ok(plan.scenes.flatMap(s => s.clips).some(c => c.caption === 'Species 8472 for 1 mana.' && c.speech === speech));
  }
  for (const other of ['Species 84720', 'Species 18472', 'Experiment 8472', '8472']) {
    assert.equal(pronounce(other, NANO_VOICE), other);
  }
});

const caster = (f, byId = {}) => planShort(f, byId, undefined, { voice: CASTER_VOICE });
const said = (p, kind) => scene(p, kind).clips.map((c) => c.caption);
test('caster opens with the dare that fits the vote and never hints at the trophy pick', () => {
  const missed = feature([35, 16]);
  const matched = { ...feature([35, 16]), trophy: { ...feature().choices[0] } };
  const close = feature([26, 24], 2);
  const tied = feature([25, 25], 0);
  for (const [f, title, lines] of [
    [missed, '39 of 55 missed this pick', ["You're about to miss this pick.", '39 out of 55 players did.']],
    [matched, '35 of 55 got this pick', ["You'd better get this one.", '35 out of 55 players did.']],
    [close, '26 votes to 24', ['This pick started a fight.', '26 votes to 24.']],
    [tied, '25 votes to 25', ['This pick started a fight.', '25 votes to 25.']],
  ]) {
    const p = caster(f);
    assert.equal(p.title, title);
    assert.deepEqual(said(p, 'hook'), [...lines, 'Pack one, pick one. What are you taking?']);
    const before = JSON.stringify(p.scenes.filter((s) => ['hook', 'prior', 'choose'].includes(s.kind)));
    for (const c of p.cards) assert.ok(!before.includes(c.name));
    // The line before the reveal is the same whether or not the favorite won.
    assert.deepEqual(said(p, 'trophy'), ['And the trophy drafter took', 'Big Spell!'].with(1, p.cards.find((c) => c.letter === p.trophy).short + '!'));
  }
  assert.match(said(caster(tied), 'votes')[0], /tie!/);
});
test('caster introduces the pick, says mana once and points to the free game', () => {
  const f = feature([23, 22, 18], 2);
  f.choices[2].mana_cost = '{2}{G}';
  f.pick_number = 3;
  f.prior_picks = [f.choices[0], f.choices[1]];
  const p = caster(f);
  assert.equal(scene(p, 'hook').clips.length, 2);
  assert.deepEqual(said(p, 'prior'), ["Pack one, pick three. Here's the deck so far."]);
  const options = p.scenes.filter((s) => s.kind === 'option').map((s) => s.clips[0].caption);
  assert.equal(options.filter((x) => /mana/.test(x)).length, 1);
  assert.match(options[0], /mana\.$/);
  assert.match(options[2], /^Or /);
  assert.deepEqual(said(p, 'end'), ['Did you match?', 'Play eight more, free, at PackOne.pro.']);
  assert.deepEqual(scene(p, 'votes').clips.slice(-2).map((c) => c.highlight), p.votes.slice(0, 2));
  assert.match(caster({ ...f, pick_number: 2, prior_picks: [f.choices[0]] }).scenes[1].clips[0].caption, /first pick\.$/);
  assert.equal(pronounce("Protege's Awakening", CASTER_VOICE), "Protégé's Awakening");
  assert.equal(pronounce("Protege's Awakening"), "Protege's Awakening");
});

const host = (f, byId = {}) => planShort(f, byId, undefined, { voice: HOST_VOICE });
const offers = (p) => p.scenes.filter((s) => s.kind === 'option').map((s) => s.clips.map((c) => c.caption));
test('host offers the cards as a question and asks for the pick before the countdown', () => {
  const f = feature([23, 21], 7);
  f.choices[1].mana_cost = '{2}{R/G}{R/G}';
  f.choices[1].type_line = 'Legendary Creature — Rogue';
  f.pick_number = 3;
  f.prior_picks = [f.choices[0], f.choices[1]];
  const p = host(f);
  assert.deepEqual(p.scenes.map((s) => s.kind), ['hook', 'prior', 'option', 'option', 'ask', 'choose', 'votes', 'trophy', 'end']);
  assert.deepEqual(said(p, 'hook'), ['This pick started a fight!', '23 votes to 21.']);
  assert.deepEqual(said(p, 'ask'), ["What's the pick?"]);
  assert.deepEqual(said(p, 'choose'), ['Three seconds. Lock it in!']);
  const lines = offers(p).flat();
  assert.match(lines[0], /^Is it .+\?$/);
  assert.match(lines[1], /^Or .+\?$/);
  // Hybrid symbols still count toward the total, on screen and in the narration.
  assert.ok(lines.some((x) => x.endsWith(', a four-mana creature?')));
  assert.ok(p.cards.some((c) => c.cost === '4 mana'));
  assert.equal(said(p, 'votes').length, 1);
  assert.match(said(p, 'votes')[0], /^The crowd went for .+, 23 to 21\.$/);
  assert.equal(scene(p, 'votes').clips[0].highlight, p.votes[0]);
  assert.equal(said(p, 'trophy')[0], 'And the trophy drafter?');
  assert.deepEqual(said(p, 'end'), ['Did you match?', 'Play eight more for free at PackOne.pro.']);
  const before = JSON.stringify(p.scenes.filter((s) => ['hook', 'prior', 'ask', 'choose'].includes(s.kind)));
  for (const c of p.cards) assert.ok(!before.includes(c.name));
});
test('host handles rules text, first picks, ties and costs without a fixed total', () => {
  const f = feature([23, 22, 18], 2);
  const byId = Object.fromEntries(f.choices.map((c) => [printId(c), { ...c, id: printId(c), oracle_text: '' }]));
  byId[printId(f.choices[0])].oracle_text = 'Destroy target creature with power 4 or greater.';
  f.choices[1].mana_cost = '{X}{R}';
  byId[printId(f.choices[1])].mana_cost = '{X}{R}';
  const p = host(f, byId), lines = offers(p).flat();
  assert.equal(lines.length, 3);
  assert.ok(lines.some((x) => x.endsWith(', for creature removal?')));
  assert.ok(!lines.join().match(/undefined|null|NaN|X-mana/));
  assert.equal(said(p, 'hook').at(-1), 'Pack one, pick one. Here are your options.');
  const costed = (mana_cost) => { const x = feature([23, 21], 7); x.choices[1].mana_cost = mana_cost; return offers(host(x)).flat().join(' '); };
  assert.match(costed('{2/W}{B/P}'), /, a three-mana \w+\?/);
  assert.match(costed('{7}{W}'), /, an eight-mana \w+\?/);
  assert.match(costed('{1}{W} // {2}{U}'), /, an? (?!\w+-mana)\w+\?/);
  const tied = host(feature([25, 25], 0));
  assert.deepEqual(said(tied, 'votes')[0], 'It was a tie!');
  assert.equal(pronounce('a four-mana creature. Species 8472', HOST_VOICE), 'a four-manna creature. Species eight four seven two');
});
