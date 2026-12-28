// The second Michael script is a separate frozen format. Do not infer a cached
// edition's script from the voice (both use the same Kokoro model) or the date.
import { HOST_VOICE, planShort, pronounce, assertNarrationText } from './plan.mjs';
import { optionFacts, verifiedOracle } from '../social-editorial.mjs';

export const PICK_SCRIPT = 'pick-v1';
export const PICK_START = '2026-12-28'; // Pacific publication day

const numbers =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
function spokenNumber(n) {
  if (n < 20) return numbers[n];
  if (n >= 100) return String(n);
  return (
    ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'][
      Math.floor(n / 10)
    ] + (n % 10 ? '-' + numbers[n % 10] : '')
  );
}

function say(text) {
  return pronounce(text.replaceAll('+1/+1', 'plus one plus one'), HOST_VOICE)
    .replace(/\b(\d+)\/(\d+)(?=s?\b)/g, (_, a, b) => spokenNumber(+a) + '-' + spokenNumber(+b))
    .replace(/\b(\d+)(?=-mana| mana\b| manna\b)/gi, (_, n) => spokenNumber(+n));
}

const list = (names, conjunction = 'or') =>
  new Intl.ListFormat('en', { type: conjunction === 'or' ? 'disjunction' : 'conjunction' }).format(names);
const cap = (s) => s[0].toUpperCase() + s.slice(1);

// Use whole Oracle clauses from an exact printing. Descriptions are short
// highlights, not an attempt to paraphrase arbitrary rules or deduce strategy.
const highlights = [
  [/^\{T\}: Add one mana of any color\.(?:\n|$)/, 'mana fixing', 'Taps for any color.'],
  [
    /^When this Equipment enters, you may discard a card\. If you do, draw two cards\./,
    'equipment',
    'On entry, discard one to draw two.',
  ],
  [
    /^Amass Goblins 1\. If this spell was cast from a graveyard, amass Goblins 3 instead\./,
    'Goblins',
    'Amass 1, or 3 if cast from a graveyard.',
  ],
  [
    /^Storied [^\n]+\nAs long as you have an enduring story, [^\n]+ gets \+1\/\+0 and has vigilance\.$/,
    'vigilance',
    'An enduring story gives it +1/+0 and vigilance.',
  ],
  [
    /^Reach\nWhen this creature enters, put three \+1\/\+1 counters on target creature\./,
    'three counters',
    'On entry, put three +1/+1 counters on a creature.',
  ],
  [
    /^Draw a card\. If this spell wasn't cast from your hand, draw two cards instead\.\nFlashback/,
    'flashback',
    'Draw one. Draw two if cast from outside your hand.',
  ],
  [
    /^Choose a creature type\. Destroy all creatures that aren't of the chosen type\.$/,
    'a board wipe',
    'Pick a creature type and destroy all others.',
  ],
  [
    /^Choose one —\n• Counter target noncreature spell unless its controller pays \{2\}\.\n• Target creature gets -2\/-2 until end of turn\./,
    'a charm',
    'Can give a creature −2/−2 this turn.',
  ],
  [
    /^If a creature you control would connive, instead you draw a card, then that creature connives\./,
    'extra cards',
    'Draw an extra card when you connive.',
  ],
  [
    /^If a creature an opponent controls would die, exile it instead\./,
    'exile',
    'Opposing creatures get exiled instead of dying.',
  ],
  [
    /^Whenever a creature you control with power 4 or greater enters, draw a card\./,
    'card draw',
    'Draw when your 4+ power creatures enter.',
  ],
  [
    /^Choose one —\n• Destroy target creature with power 4 or greater\.\n• Draw a card\.$/,
    'removal',
    'Kill a creature with 4+ power or draw a card.',
  ],
  [
    /^Landfall — Whenever a land you control enters, create a 2\/2 red and green Worm creature token with "This token can't block\."(?:\n|$)/,
    'a 2/2 every land drop',
    'Each land drop makes a 2/2 Worm that can’t block.',
  ],
  [
    /^\{T\}: Add \{W\}\.\n\{T\}: Add \{R\}\. Activate only if you control a Mountain or a Plains\.$/,
    'mana fixing',
    'White mana. Red with a Mountain or Plains.',
  ],
  [
    /^Trample\nWhen [^,]+ enters and whenever it deals combat damage to a player, create a Blood token\./,
    'Blood tokens',
    'Makes Blood on entry and on hits to players.',
  ],
  [
    /^Flying\nWhen this creature enters, look at target opponent's hand\. You may exile a nonland card from it\. For as long as that card remains exiled, its owner may play it\. A spell cast this way costs \{2\} more to cast\.$/,
    'a spell tax',
    'Can tax a nonland spell in their hand by 2.',
  ],
  [
    /^Flying\nWhen this creature enters, if you cast it, destroy all nonartifact creatures\.$/,
    'a board wipe',
    'If cast, wipes nonartifact creatures on entry.',
  ],
  [
    /^When this creature enters, create a 2\/1 red Klingon Warrior creature token with haste\.$/,
    'an extra 2/1',
    'Brings a 2/1 Klingon with haste.',
  ],
  [
    /^Whenever you attack while creatures you control have total power 8 or greater, put a \+1\/\+1 counter on target creature\.$/,
    '+1/+1 counters',
    'Attack with 8+ total power in play to add a +1/+1 counter.',
  ],
  [
    /^Hailing Frequencies — As Nyota Uhura enters, choose a number between 0 and 10\.\nOpen a Channel — Whenever an opponent casts a spell with mana value equal to the chosen number, you draw a card\.$/,
    'card draw',
    'Draw when a foe casts a spell at your chosen value.',
  ],
  [
    /^\{T\}, Pay 1 life, Sacrifice this land: Search your library for a Mountain or Forest card, put it onto the battlefield, then shuffle\.$/,
    'a fetch land',
    'Pay 1 life and sac it for a Mountain or Forest.',
  ],
  [
    /^Flash\nLifelink\nWhen this creature enters, exile up to one other target creature\. That creature's controller gains life equal to its power\./,
    'instant-speed exile',
    'Exiles another creature. Its controller gains life.',
  ],
  [
    /^When you cast this spell, if you've cast another spell this turn, copy this spell\./,
    'a second copy',
    'Copies itself if you cast another spell first this turn.',
  ],
  [
    /^Kicker [^\n]+\nCreate a token that's a copy of target creature an opponent controls, except it has menace\./,
    'a copy',
    'Copy a foe’s creature and give the copy menace.',
  ],
  [
    /^Strange new worlds — [^\n]+\nCreate two 2\/2 black Romulan creature tokens\. Draw two cards, then discard a card\.$/,
    'two 2/2s',
    'Two 2/2s. Draw two, then discard one.',
  ],
  [
    /^Return target creature to its owner's hand\.(?:\n|$)/,
    'bounce',
    'Return a creature to its owner’s hand.',
  ],
  [
    /^Return target nonland permanent to its owner's hand\.(?:\n|$)/,
    'bounce',
    'Return a nonland permanent to its owner’s hand.',
  ],
  [
    /^Destroy target artifact or enchantment\.(?:\n|$)/,
    'artifact or enchantment removal',
    'Destroy an artifact or enchantment.',
  ],
  [/^When this creature enters, draw a card\.(?:\n|$)/, 'card draw', 'Draw a card when it enters.'],
  [/^Draw three cards\.(?:\n|$)/, 'card draw', 'Draw three cards.'],
  [/^Counter target spell\.(?:\n|$)/, 'a counterspell', 'Counter target spell.'],
  [/^Destroy target creature\.(?:\n|$)/, 'removal', 'Destroy target creature.'],
  [/^Exile target creature\.(?:\n|$)/, 'exile', 'Exile target creature.'],
  [/^Draw two cards\.(?:\n|$)/, 'card draw', 'Draw two cards.'],
];
const roles = {
  'Creature removal': 'removal',
  'Creature exile': 'exile',
  'Creature board wipe': 'a board wipe',
  'Nonland permanent removal': 'removal',
  'Nonland permanent exile': 'exile',
  'Card draw': 'card draw',
  'Token maker': 'tokens',
  'Land search': 'land search',
  'Creature recursion': 'recursion',
  Counterspell: 'a counterspell',
  Landcycling: 'landcycling',
  '+1/+1 counters': 'counters',
};
function describe(card, source, oracle) {
  const text = verifiedOracle(source, oracle)?.oracle ?? '';
  const empower = text.match(/(?:^|\n)(?:When [^,\n]+ enters, )?empower Jace (\d+)\./i);
  const burn = text.match(
    /^[^.,\n]+ deals (\d+) damage to (any target|target creature|target creature or planeswalker)\.(?:\n|$)/,
  );
  const damage = burn && [
    null,
    burn[1] + ' damage',
    'Deals ' +
      burn[1] +
      ' to ' +
      (burn[2] === 'any target' ? 'any target' : burn[2].replace('target', 'a')) +
      '.',
  ];
  const hit = empower
    ? [null, 'Jace', 'Empower Jace ' + empower[1] + '.']
    : (damage ?? highlights.find(([pattern]) => pattern.test(text)));
  const facts = optionFacts(source, oracle);
  const keyword = text
    .split('\n')
    .find((line) =>
      /^(?:flying|flash|vigilance|first strike|double strike|lifelink|trample|deathtouch|haste|menace|reach|hexproof)(?:, (?:flying|flash|vigilance|first strike|double strike|lifelink|trample|deathtouch|haste|menace|reach|hexproof))*$/i.test(
        line,
      ),
    );
  const kind = facts.type;
  const mana = /^\d+ mana$/.test(card.cost) ? card.cost : '';
  const type = (/^[aeiou]/.test(kind) ? 'an ' : 'a ') + kind;
  const label =
    hit?.[1] ??
    roles[facts.role] ??
    keyword?.split(',')[0].toLowerCase() ??
    (kind === 'card' ? card.short : type);
  const detail =
    hit?.[2] ??
    (roles[facts.role] ? cap(facts.description) + '.' : keyword) ??
    (source.type_line || cap(kind)).split(' // ')[0];
  return { ...card, label, detail, badge: mana || cap(kind), type };
}

export function planPick(f, oracle = {}, day) {
  // Reuse validation, independent card order, unambiguous short names and vote
  // arithmetic. No legacy hook, scene or winner-derived title is carried over.
  const base = planShort(f, oracle, day, { voice: HOST_VOICE });
  const cards = base.cards.map((c) =>
    describe(
      c,
      f.choices.find((s) => s.id === c.id),
      oracle,
    ),
  );
  const prior = f.prior_picks.map((c) => ({ name: c.name, image: c.image_url }));
  // If two cards share a role, distinguish them before resorting to their names.
  const roles = cards.map((c) => c.label);
  const labels =
    [
      roles,
      cards.map((c) =>
        roles.filter((x) => x === c.label).length > 1 && / mana$/.test(c.badge)
          ? c.badge.replace(' mana', '-mana ') + c.label.replace(/^(an? )/, '')
          : c.label,
      ),
      cards.map((c) => c.badge.toLowerCase()),
      cards.map((c) => c.type),
    ].find((values) => new Set(values).size === cards.length) ?? cards.map((c) => c.short);
  const title = cap(list(labels)) + '?';
  const names = cards.map((c) => c.short);
  const scenes = [];
  function add(kind, caption, speech = caption) {
    scenes.push({
      kind,
      clips: [
        {
          caption: assertNarrationText(caption),
          speech: kind === 'choose' ? null : assertNarrationText(say(speech)),
        },
      ],
    });
  }
  add('hook', title, title.length > 68 ? 'Which card would you take here?' : title);
  if (prior.length) add('prior', "Here's what you have so far.");
  add('ask', "What's your pick?");
  add('option', list(names) + '?');
  add('choose', cards.length === 2 ? 'Pick A or B' : 'Pick A, B or C');

  const ranked = base.votes.map((letter) => cards.find((c) => c.letter === letter));
  const [leader, runner] = ranked;
  const tied = ranked.filter((c) => c.votes === leader.votes);
  const trophy = cards.find((c) => c.letter === base.trophy);
  let result;
  if (tied.length > 1) {
    result =
      list(
        tied.map((c) => c.short),
        'and',
      ) +
      ' tied at ' +
      spokenNumber(leader.votes) +
      ' votes each.';
  } else if (cards.length === 2) {
    result =
      'it was ' +
      spokenNumber(leader.votes) +
      ' to ' +
      spokenNumber(runner.votes) +
      ' for ' +
      leader.short +
      '.';
  } else {
    result = leader.short + ' led with ' + spokenNumber(leader.votes) + ' votes.';
  }
  add('votes', 'On PackOne.pro, ' + result);
  add(
    'trophy',
    tied.length === 1 && trophy === leader
      ? 'The trophy drafter took it too.'
      : 'The trophy drafter took ' + trophy.short + '.',
  );
  add('end', 'Play eight more, free at PackOne.pro.');
  return {
    ...base,
    script: PICK_SCRIPT,
    title,
    series: 'What’s your pick?',
    prior,
    cards: cards.map((c, i) => ({ ...c, label: labels[i] })),
    scenes,
  };
}
