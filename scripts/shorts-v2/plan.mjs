// A deterministic derivative of a closed, aggregate social feature. Never reorder the source.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { checkedFeatureDay, pacificDay } from '../featured-pick.mjs';
import { setLabel } from '../featured-debate.mjs';
import { editorialPlan, manaFacts, printId, verifiedOracle } from '../social-editorial.mjs';

const dictionary = JSON.parse(readFileSync(new URL('./pronunciations.json', import.meta.url)));
const nanoDictionary = JSON.parse(readFileSync(new URL('./pronunciations-nano.json', import.meta.url)));
const casterDictionary = JSON.parse(readFileSync(new URL('./pronunciations-caster.json', import.meta.url)));
const hostDictionary = JSON.parse(readFileSync(new URL('./pronunciations-host.json', import.meta.url)));
export const KOKORO_VOICE = "af_heart";
export const NANO_VOICE = "chatterbox-nano-v1";
export const CASTER_VOICE = "am_liam";
export const HOST_VOICE = "am_michael";
const colors = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
const hash = (s) => createHash('sha256').update(s).digest('hex');
export function assertNarrationText(text) {
  if (typeof text !== 'string' || !text.trim() || /\bundefined\b|\[object Object\]|\$\{[^}]*\}/i.test(text))
    throw Error('Invalid narration text');
  return text;
}
export function pronounce(text, voice = KOKORO_VOICE) {
  const terms = { ...dictionary, ...{ [NANO_VOICE]: nanoDictionary, [CASTER_VOICE]: casterDictionary, [HOST_VOICE]: hostDictionary }[voice] };
  for (const [term, speech] of Object.entries(terms)) {
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp('\\b' + literal + '\\b', 'gi'), () => speech);
  }
  return text.replace(/\b2\/1\b/g, 'two-one');
}
function context(prior) {
  const n = prior.length;
  if (!n) return 'Fresh pack. What are you first-picking?';
  const tally = Object.entries(colors)
    .map(([symbol, color]) => ({
      color,
      n: prior.filter((x) => manaFacts(x.mana_cost).fixed.includes(symbol)).length,
    }))
    .sort((a, b) => b.n - a.n);
  const top = tally[0];
  if (top.n > n / 2) {
    const mana = top.color + ' mana.';
    if (n === 1) return "The drafter's first pick needs " + mana;
    if (top.n === n)
      return "The drafter's previous picks " + (n === 2 ? 'both' : 'all') + ' need ' + mana;
    return top.n + " of the drafter's " + n + ' previous picks need ' + mana;
  }
  return n === 1
    ? "Here's the drafter's first pick. What fits?"
    : "Here are the drafter's previous picks. What fits?";
}
function costLabel(o) {
  const { value, hybrid } = o.manaFacts;
  return value !== null ? value + ' mana' : hybrid ? 'Hybrid' : o.type;
}
function cardLine(o) {
  const cost = o.cost;
  if (o.effect) return o.effect;
  if (o.value === null) return o.name + '.';
  return o.short + ' for ' + cost + '.';
}
// Narrow, exact rules patterns take priority over the shared verified role library.
function effect(card, byId, o, short) {
  const oracle = verifiedOracle(card, byId)?.oracle || '';
  if (o.manaFacts.value === null) return '';
  if (/^Artifact creatures you control get \+1\/\+0\./.test(oracle))
    return 'Give your artifact creatures an extra point of power.';
  if (/^\{2\}: Artifact creatures you control gain menace until end of turn/.test(oracle))
    return 'Pay two to give your artifact creatures menace this turn.';
  if (/^When this creature enters, empower Jace (\d+)/.test(oracle))
    return 'Put ' + oracle.match(/empower Jace (\d+)/)[1] + ' loyalty counters on Jace.';
  if (/^When this creature enters, put a \+1\/\+1 counter on target creature/.test(oracle))
    return 'Put a plus one counter on a creature.';
  if (/^Return target creature to its owner's hand\.$/i.test(oracle))
    return 'Bounce a creature for ' + costLabel(o) + '.';
  if (
    oracle.includes('return a creature you control') &&
    /^Create a 2\/1 red Klingon Warrior creature token with haste\.\s*Beam me up \{2\}\{R\}/i.test(oracle)
  )
    return 'A hasty 2/1. Cast it again from your graveyard for three mana by returning a creature you control.';
  if (/^Deathtouch(\n|$)/i.test(oracle) && o.type === 'creature')
    return 'A creature with deathtouch for ' + costLabel(o) + '.';
  if (/\{3\}, Sacrifice a land: Draw a card\./.test(oracle))
    return 'Pay three and cash in a land to draw a card.';
  const hit = o.evidence[0];
  if (
    hit &&
    /^(?:• )?[^.,]+ deals \d+ damage to (?:any target|target creature)/i.test(hit.evidence) &&
    /^\d+-damage /.test(hit.label)
  )
    return 'Up to ' + hit.label.split('-')[0] + ' damage for ' + costLabel(o) + '.';
  if (hit && !/[+\/]/.test(hit.label) && !hit.label.includes('damage'))
    return short + '. ' + hit.label + '.';
  return '';
}
function hookFor(cards, ranked, prior, seed) {
  const [a, b] = ranked,
    gap = a.votes - b.votes;
  const replay = cards.find((c) => c.effect.startsWith('A hasty 2/1.'));
  if (replay) return ['Hot take', 'Why stop at one Klingon?', ["Hot take. I'm here for the second Klingon."]];
  if (!gap) return ['The challenge', 'A photo finish.', ['Can you break the tie?']];
  if (gap <= 3)
    return [
      'The challenge',
      count(gap, 'vote') + ' apart.',
      [count(gap, 'vote') + ' separated the top two.', 'Can you match the trophy drafter?'],
    ];
  if (a.id !== seed.trophy.id && gap >= 10)
    return [
      'The upset',
      'Would you pass the favorite?',
      [
        a.votes + ' out of ' + seed.players + ' players chose the same card.',
        'The trophy drafter passed it.',
      ],
    ];
  const sorted = [...cards].sort((x, y) => x.value - y.value);
  if (cards.every((c) => c.value !== null) && sorted.at(-1).value - sorted[0].value >= 3) {
    const low = sorted[0].value,
      high = sorted.at(-1).value;
    return [
      'Hot take',
      low + ' mana or ' + high + '?',
      ["I'm tempted by the cheapest card here.", 'Would you spend ' + high + ' mana instead?'],
    ];
  }
  if (a.id !== seed.trophy.id)
    return [
      'The upset',
      'Would you follow the crowd?',
      ['The trophy drafter passed the crowd favorite.', 'Would you?'],
    ];
  if (prior.length && cards.some((c) => c.onColor) && cards.some((c) => c.newColor))
    return ['Hot take', 'Stay or branch out?', ["I'm tempted to pick up another color. Would you?"]];
  return [
    'The challenge',
    count(seed.players, 'player') + '. Your pick?',
    [
      prior.length
        ? 'Can you read this draft better than the crowd?'
        : 'You get one first pick. Make it count.',
    ],
  ];
}
const picks = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
// Open with a dare backed by the vote, without hinting at which card won it.
function casterHook([a, b], trophy, players, excited = false) {
  const missed = players - trophy.votes;
  if (a.votes - b.votes <= 3) {
    const split = a.votes + ' votes to ' + b.votes;
    return [split, ['This pick started a fight' + (excited ? '!' : '.'), split + '.']];
  }
  if (missed * 2 > players)
    return [
      missed + ' of ' + players + ' missed this pick',
      ["You're about to miss this pick.", missed + ' out of ' + players + ' players did.'],
    ];
  return [
    trophy.votes + ' of ' + players + ' got this pick',
    ["You'd better get this one.", trophy.votes + ' out of ' + players + ' players did.'],
  ];
}
// Say "mana" once, then let the later costs stand alone.
function casterOptions(cards) {
  let said = false;
  return cards.map((c, i) => {
    if (c.effect || c.value === null) return cardLine(c);
    const line = c.short + ' for ' + (said ? c.value : c.cost) + '.';
    said = true;
    return (i === cards.length - 1 ? 'Or ' : '') + line;
  });
}
const numbers = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen'];
// Total mana value, counting hybrid symbols. A cost with X has no fixed total.
function manaValue(cost) {
  const symbols = [...String(cost || '').matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]);
  const whole = symbols.map((s) => '{' + s + '}').join('') === cost; // Not a two-part cost.
  if (!whole || !symbols.length || symbols.some((s) => /^[XYZ]$/.test(s))) return null;
  return symbols.reduce((n, s) => n + (/^\d+/.test(s) ? parseInt(s, 10) : 1), 0);
}
const rolePhrases = {
  'Nonland permanent removal': 'for removal',
  'Nonland permanent exile': 'for removal',
  'Creature board wipe': 'a board wipe',
  'Creature exile': 'for creature removal',
  Counterspell: 'a counterspell',
  'Token maker': 'a token maker',
  Landcycling: 'with landcycling',
};
// Offer each card as a question, so the last one leads into "What's the pick?".
function hostOption(c, o, mana, i, n) {
  const lead = (i === 0 ? 'Is it ' : i === n - 1 ? 'Or ' : '') + c.short;
  const label = o.evidence[0]?.label;
  if (label && c.effect === c.short + '. ' + label + '.')
    return [lead + ', ' + (rolePhrases[label] || 'for ' + label.toLowerCase()) + '?'];
  // Three long rules lines would push the Short past 35 seconds.
  if (c.effect && (n < 3 || c.effect.length <= 45)) return [lead + '?', ...c.effect.split(/(?<=\.) (?=Cast it again)| (?=by returning a creature)/)];
  const what = (mana === null ? '' : (numbers[mana] || mana) + '-mana ') + (o.type === 'equipment' ? 'artifact' : o.type);
  return [lead + ', ' + (/^[aei]/.test(what) ? 'an ' : 'a ') + what + '?'];
}
export function planShort(f, byId = {}, today = pacificDay(), { voice = KOKORO_VOICE } = {}) {
  if (![KOKORO_VOICE, NANO_VOICE, CASTER_VOICE, HOST_VOICE].includes(voice)) throw Error("Unsupported narration voice");
  const nano = voice === NANO_VOICE,
    host = voice === HOST_VOICE,
    caster = voice === CASTER_VOICE;
  if (checkedFeatureDay(f.day) >= checkedFeatureDay(today) || typeof f.puzzle_id !== 'string' || !f.puzzle_id)
    throw Error('Expected a closed Daily');
  const { options } = editorialPlan(f, byId);
  const ids = new Set(f.choices.map((c) => c.id));
  if (
    ids.size !== f.tier ||
    new Set(f.choices.map(printId)).size !== f.tier ||
    f.prior_picks.some((p) => !p.name) ||
    !Number.isSafeInteger(f.other_votes) ||
    f.other_votes < 0 ||
    f.pick_number > 8 ||
    f.choices.some((c) => !c.id || !c.name || !printId(c) || new URL(c.image_url).port) ||
    f.choices.find((c) => c.id === f.trophy.id).name !== f.trophy.name
  )
    throw Error('Inconsistent social feature');
  const seen = new Set(f.prior_picks.flatMap((p) => manaFacts(p.mana_cost).fixed));
  const cards = f.choices
    .map((c, i) => {
      const o = options[i],
        fixed = o.manaFacts.fixed;
      const nick = c.name === "Dal R'El, Augment Orphan" ? 'Dal' : c.name.split(',')[0];
      const short = f.choices.some((x) => x.id !== c.id && x.name.startsWith(nick)) ? c.name : nick;
      const mana = manaValue(c.mana_cost);
      return {
        id: c.id,
        name: c.name,
        short,
        image: c.image_url,
        votes: c.votes,
        cost: host && mana !== null ? mana + ' mana' : costLabel(o),
        value: o.manaFacts.value,
        onColor: fixed.length > 0 && !o.manaFacts.exotic && fixed.every((x) => seen.has(x)),
        newColor: !o.manaFacts.exotic && fixed.some((x) => !seen.has(x)),
        effect: effect(c, byId, o, short),
        evidence: o.evidence,
        verified: o.metadata === 'verified-rules',
        order: hash(f.puzzle_id + '|' + c.id),
      };
    })
    .sort((a, b) => a.order.localeCompare(b.order));
  cards.forEach((c, i) => (c.letter = 'ABC'[i]));
  const ranked = [...cards].sort((a, b) => b.votes - a.votes),
    [a, b] = ranked;
  const trophy = cards.find((c) => c.id === f.trophy.id);
  const prior = f.prior_picks.map((c) => ({ name: c.name, mana_cost: c.mana_cost || '' }));
  const [series, title, hook] = caster || host
    ? ['Can you match the trophy drafter?', ...casterHook(ranked, trophy, f.players, host)]
    : hookFor(cards, ranked, prior, f);
  const scenes = [];
  function add(kind, lines, extra = {}) {
    scenes.push({
      kind,
      ...extra,
      clips: lines.map((caption) => ({
        caption: assertNarrationText(caption),
        speech: assertNarrationText(pronounce(caption, voice)),
      })),
    });
  }
  const pick = 'Pack one, pick ' + picks[f.pick_number] + '. ';
  add('hook', nano ? [hook[0]] : (caster || host) && !prior.length ? [...hook, pick + (host ? 'Here are your options.' : 'What are you taking?')] : hook);
  if (prior.length)
    add('prior', [
      caster || host
        ? pick + (prior.length === 1 ? "Here's the first pick." : "Here's the deck so far.")
        : nano
          ? 'Here’s what the drafter took so far.'
          : context(prior),
    ]);
  const lines = caster ? casterOptions(cards) : cards.map(cardLine);
  for (const [i, c] of cards.entries()) {
    if (host) {
      const source = f.choices.findIndex((x) => x.id === c.id);
      add('option', hostOption(c, options[source], manaValue(f.choices[source].mana_cost), i, cards.length), { letter: c.letter });
      continue;
    }
    const line = lines[i];
    add('option', line.split(/(?<=\.) (?=Cast it again)| (?=by returning a creature)/), { letter: c.letter });
  }
  const variant = parseInt(hash(f.puzzle_id).slice(0, 4), 16) % 3;
  if (host) add('ask', ["What's the pick?"]);
  add('choose', [caster || host ? 'Three seconds. Lock it in!' : nano ? 'What’s your pick?' : ['What are you taking?', 'Lock it in.', 'Which one makes your deck?'][variant]]);
  const tied = ranked.filter((c) => c.votes === a.votes);
  const results =
    tied.length > 1
      ? [
          caster || host ? 'It was a tie!' : 'On PackOne.pro, it was a tie!',
          count(a.votes, 'vote') +
            ' each for ' +
            new Intl.ListFormat('en').format(tied.map((c) => c.short)) +
            '.',
        ]
      : host
        ? ['The crowd went for ' + a.short + ', ' + a.votes + ' to ' + b.votes + '.']
      : caster
        ? [
            'The crowd went for ' + a.short + '.',
            count(a.votes, 'vote') + '.',
            b.short + ' got ' + b.votes + '.',
          ]
        : [
          'On PackOne.pro, ' + a.short + ' won!',
          ...(!nano && variant === 0 && a.id !== trophy.id ? ['Can you believe it?'] : []),
          nano ? count(a.votes, 'vote') + '.' : count(a.votes, 'player') + ' went for ' + (a.short === 'Dal' ? 'him' : 'it') + '.',
          nano ? b.short + ' got ' + count(b.votes, 'vote') + '.' : (a.votes - b.votes >= 10 ? 'Only ' : '') + b.votes + ' picked ' + b.short + '.',
        ];
  add('votes', results);
  const clips = scenes.at(-1).clips;
  if (tied.length === 1 && host) clips[0].highlight = a.letter;
  else if (tied.length === 1) {
    clips.at(-2).highlight = a.letter;
    clips.at(-1).highlight = b.letter;
  }
  add('trophy', [
    host
      ? 'And the trophy drafter?'
      : caster
      ? 'And the trophy drafter took'
      : trophy.id !== a.id && tied.length === 1 ? 'But the trophy drafter?' : 'The trophy pick?',
    trophy.short + '!',
  ]);
  add('end', [
    ...(caster || host
      ? ['Did you match?', host ? 'Play eight more for free at PackOne.pro.' : 'Play eight more, free, at PackOne.pro.']
      : [
          ...(!nano ? [['Your turn.', 'Would you have matched?', 'Eight picks. Your call.'][variant]] : []),
          'Play at PackOne.pro.',
        ]),
  ]);
  return {
    version: 'shorts-v2',
    preview: true,
    voice,
    day: f.day,
    puzzle: f.puzzle_id,
    set: setLabel(f),
    pick: f.pick_number,
    series,
    title,
    prior,
    cards,
    votes: ranked.map((c) => c.letter),
    other: f.other_votes,
    players: f.players,
    trophy: trophy.letter,
    scenes,
  };
}
