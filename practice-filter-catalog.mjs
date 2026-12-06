// Shared web/native/server contract. Definitions are stable IDs, not evidence
// that a filter is available; the server must publish supported scope/coverage.
// Until the complete backend passes readiness, no UI should expose this catalog.
export const FILTERED_PRACTICE_CONTRACT_VERSION='filtered-practice-v1';
export const FILTERED_PRACTICE_SELECTION_VERSION='filtered-eight-pick-v1';
export const FILTER_GROUPS=[
  {
    "id": "sets",
    "label": "Sets"
  },
  {
    "id": "pack",
    "label": "Pack Composition"
  },
  {
    "id": "strength",
    "label": "Pack Strength"
  },
  {
    "id": "trophy",
    "label": "Trophy Pick"
  },
  {
    "id": "earlier",
    "label": "Earlier Picks"
  },
  {
    "id": "pick",
    "label": "Pick Type"
  },
  {
    "id": "deck",
    "label": "Trophy Deck"
  }
];
export const FILTER_CATALOG={
  "packRarity": {
    "group": "pack",
    "label": "Rarity",
    "choice": "single",
    "options": [
      {
        "value": "no-rares",
        "label": "No rares"
      },
      {
        "value": "one-rare",
        "label": "Exactly one rare"
      },
      {
        "value": "two-rares",
        "label": "Exactly two rares"
      },
      {
        "value": "three-rares",
        "label": "Exactly three rares"
      },
      {
        "value": "three-plus-rares",
        "label": "Three or more rares"
      },
      {
        "value": "four-plus-rares",
        "label": "Four or more rares"
      },
      {
        "value": "has-mythic",
        "label": "At least one mythic"
      },
      {
        "value": "multiple-mythics",
        "label": "Multiple mythics"
      },
      {
        "value": "no-mythics",
        "label": "No mythics"
      },
      {
        "value": "three-plus-rares-mythics",
        "label": "Three or more rares and/or mythics"
      },
      {
        "value": "commons-only",
        "label": "Commons only"
      },
      {
        "value": "commons-uncommons-only",
        "label": "Commons and uncommons only"
      }
    ],
    "note": "Counts the cards in the pack. Rare and mythic are separate."
  },
  "packComposition": {
    "group": "pack",
    "label": "Card types",
    "choice": "multiple",
    "options": [
      {
        "value": "planeswalker",
        "label": "Contains a planeswalker"
      },
      {
        "value": "nonbasic-land",
        "label": "Contains a nonbasic land"
      },
      {
        "value": "creature-heavy",
        "label": "Creature-heavy"
      },
      {
        "value": "noncreature-heavy",
        "label": "Noncreature-heavy"
      }
    ]
  },
  "packCardNames": {
    "group": "pack",
    "label": "Contains card",
    "choice": "card-search"
  },
  "packColorComposition": {
    "group": "pack",
    "label": "Color composition",
    "choice": "multiple",
    "options": [
      {
        "value": "has-multicolor",
        "label": "Contains multicolor cards"
      },
      {
        "value": "multiple-multicolor",
        "label": "Multiple multicolor cards"
      },
      {
        "value": "colorless",
        "label": "Contains colorless nonland cards"
      }
    ]
  },
  "packConcentratedColors": {
    "group": "pack",
    "label": "Color concentration",
    "choice": "multiple",
    "note": "At least half of the nonland cards are this color.",
    "options": [
      {
        "value": "W",
        "label": "White"
      },
      {
        "value": "U",
        "label": "Blue"
      },
      {
        "value": "B",
        "label": "Black"
      },
      {
        "value": "R",
        "label": "Red"
      },
      {
        "value": "G",
        "label": "Green"
      }
    ]
  },
  "packManaCurve": {
    "group": "pack",
    "label": "Mana curve",
    "choice": "multiple",
    "note": "Inexpensive: at least three mana value 0–2 spells, at least half of nonland cards. Expensive: at least three mana value 5+ spells, at least one-third of nonland cards. Variable-cost spells do not count.",
    "options": [
      {
        "value": "cheap-heavy",
        "label": "Many inexpensive spells"
      },
      {
        "value": "expensive-heavy",
        "label": "Many expensive spells"
      }
    ]
  },
  "packCreatureTypes": {
    "group": "pack",
    "label": "Creature types",
    "choice": "type-search",
    "note": "Matches printed creature types; Changeling is not expanded."
  },
  "packStrengthQuintile": {
    "group": "strength",
    "label": "Pack strength",
    "choice": "multiple",
    "options": [
      {
        "value": "1",
        "label": "Bottom 20%"
      },
      {
        "value": "2",
        "label": "20th–40th percentile"
      },
      {
        "value": "3",
        "label": "40th–60th percentile"
      },
      {
        "value": "4",
        "label": "60th–80th percentile"
      },
      {
        "value": "5",
        "label": "Top 20%"
      }
    ],
    "note": "Top-three average, compared with rated trophy packs of the same set, event and pick."
  },
  "packStrengthTraits": {
    "group": "strength",
    "label": "Strength characteristics",
    "choice": "multiple",
    "options": [
      {
        "value": "no-strong",
        "label": "No strong cards"
      },
      {
        "value": "one-exceptional",
        "label": "One exceptionally strong card"
      },
      {
        "value": "multiple-exceptional",
        "label": "Multiple exceptionally strong cards"
      },
      {
        "value": "deep",
        "label": "Several strong options"
      },
      {
        "value": "strong-common",
        "label": "Strong commons"
      },
      {
        "value": "weak-rare-strong-common",
        "label": "Weak rares with strong commons"
      }
    ]
  },
  "trophyColors": {
    "group": "trophy",
    "label": "Card color",
    "choice": "multiple",
    "options": [
      {
        "value": "W",
        "label": "White"
      },
      {
        "value": "U",
        "label": "Blue"
      },
      {
        "value": "B",
        "label": "Black"
      },
      {
        "value": "R",
        "label": "Red"
      },
      {
        "value": "G",
        "label": "Green"
      },
      {
        "value": "multicolor",
        "label": "Multicolor"
      },
      {
        "value": "colorless",
        "label": "Colorless"
      }
    ],
    "note": "Printed card colors, not color identity or mana requirements."
  },
  "trophyRarity": {
    "group": "trophy",
    "label": "Rarity",
    "choice": "multiple",
    "options": [
      {
        "value": "common",
        "label": "Common"
      },
      {
        "value": "uncommon",
        "label": "Uncommon"
      },
      {
        "value": "rare",
        "label": "Rare"
      },
      {
        "value": "mythic",
        "label": "Mythic"
      }
    ]
  },
  "trophyManaValue": {
    "group": "trophy",
    "label": "Mana value",
    "choice": "multiple",
    "options": [
      {
        "value": "0-2",
        "label": "0–2"
      },
      {
        "value": "3-4",
        "label": "3–4"
      },
      {
        "value": "5-plus",
        "label": "5+"
      }
    ]
  },
  "trophyTypes": {
    "group": "trophy",
    "label": "Card type",
    "choice": "multiple",
    "options": [
      {
        "value": "Creature",
        "label": "Creature"
      },
      {
        "value": "Instant",
        "label": "Instant"
      },
      {
        "value": "Sorcery",
        "label": "Sorcery"
      },
      {
        "value": "Artifact",
        "label": "Artifact"
      },
      {
        "value": "Enchantment",
        "label": "Enchantment"
      },
      {
        "value": "Land",
        "label": "Land"
      },
      {
        "value": "Planeswalker",
        "label": "Planeswalker"
      }
    ]
  },
  "trophyCardNames": {
    "group": "trophy",
    "label": "Selected card",
    "choice": "card-search"
  },
  "trophyStrength": {
    "group": "trophy",
    "label": "Standalone card strength",
    "choice": "multiple",
    "options": [
      {
        "value": "strongest",
        "label": "Selected the strongest card"
      },
      {
        "value": "passed-stronger",
        "label": "Passed a stronger card"
      }
    ]
  },
  "trophyColorFit": {
    "group": "trophy",
    "label": "Color fit",
    "choice": "multiple",
    "options": [
      {
        "value": "off-color",
        "label": "Selected an off-color card"
      }
    ],
    "note": "Uses the existing printed-mana-cost fit rule, not printed card colors."
  },
  "priorColors": {
    "group": "earlier",
    "label": "Earlier card colors",
    "choice": "multiple",
    "options": [
      {
        "value": "W",
        "label": "White"
      },
      {
        "value": "U",
        "label": "Blue"
      },
      {
        "value": "B",
        "label": "Black"
      },
      {
        "value": "R",
        "label": "Red"
      },
      {
        "value": "G",
        "label": "Green"
      }
    ]
  },
  "priorColorPairs": {
    "group": "earlier",
    "label": "Earlier color pairs",
    "choice": "multiple",
    "note": "Earlier picks include both colors. They can include other colors too.",
    "options": [
      {
        "value": "WU",
        "label": "White–Blue"
      },
      {
        "value": "WB",
        "label": "White–Black"
      },
      {
        "value": "WR",
        "label": "White–Red"
      },
      {
        "value": "WG",
        "label": "White–Green"
      },
      {
        "value": "UB",
        "label": "Blue–Black"
      },
      {
        "value": "UR",
        "label": "Blue–Red"
      },
      {
        "value": "UG",
        "label": "Blue–Green"
      },
      {
        "value": "BR",
        "label": "Black–Red"
      },
      {
        "value": "BG",
        "label": "Black–Green"
      },
      {
        "value": "RG",
        "label": "Red–Green"
      }
    ]
  },
  "priorMulticolor": {
    "group": "earlier",
    "label": "Multicolor",
    "choice": "multiple",
    "options": [
      {
        "value": "multicolor",
        "label": "Previously selected a multicolor card"
      }
    ]
  },
  "priorRarity": {
    "group": "earlier",
    "label": "Earlier rarity",
    "choice": "multiple",
    "options": [
      {
        "value": "rare",
        "label": "Rare"
      },
      {
        "value": "mythic",
        "label": "Mythic"
      }
    ]
  },
  "priorCardNames": {
    "group": "earlier",
    "label": "Earlier selected card",
    "choice": "card-search"
  },
  "priorMana": {
    "group": "earlier",
    "label": "Earlier mana curve",
    "choice": "multiple",
    "options": [
      {
        "value": "cheap-creature",
        "label": "Selected an inexpensive creature"
      },
      {
        "value": "expensive-spell",
        "label": "Selected an expensive spell"
      }
    ]
  },
  "priorFirstRarity": {
    "group": "earlier",
    "label": "First pick rarity",
    "choice": "multiple",
    "options": [
      {
        "value": "common",
        "label": "Common"
      },
      {
        "value": "rare-or-mythic",
        "label": "Rare or mythic"
      }
    ]
  },
  "priorFirstStrength": {
    "group": "earlier",
    "label": "First pick strength",
    "choice": "multiple",
    "options": [
      {
        "value": "exceptional",
        "label": "Exceptionally strong"
      }
    ]
  },
  "priorColorCount": {
    "group": "earlier",
    "label": "Number of earlier colors",
    "choice": "multiple",
    "options": [
      {
        "value": "one",
        "label": "One color"
      },
      {
        "value": "two",
        "label": "Two colors"
      },
      {
        "value": "three-plus",
        "label": "Three or more colors"
      }
    ]
  },
  "priorComposition": {
    "group": "earlier",
    "label": "Earlier creatures",
    "choice": "multiple",
    "options": [
      {
        "value": "creature-heavy",
        "label": "Creature-heavy"
      },
      {
        "value": "no-creatures",
        "label": "No creatures"
      }
    ]
  },
  "pickPosition": {
    "group": "pick",
    "label": "Pick position",
    "choice": "multiple",
    "options": [
      {
        "value": "p1p1",
        "label": "P1P1"
      },
      {
        "value": "p1p2",
        "label": "P1P2"
      },
      {
        "value": "p1p3",
        "label": "P1P3"
      },
      {
        "value": "p1p4",
        "label": "P1P4"
      },
      {
        "value": "p1p5",
        "label": "P1P5"
      },
      {
        "value": "p1p6",
        "label": "P1P6"
      },
      {
        "value": "p1p7",
        "label": "P1P7"
      },
      {
        "value": "p1p8",
        "label": "P1P8"
      },
      {
        "value": "p1p9",
        "label": "P1P9"
      },
      {
        "value": "p1p10",
        "label": "P1P10"
      },
      {
        "value": "p1p11",
        "label": "P1P11"
      },
      {
        "value": "early",
        "label": "Early (1–3)"
      },
      {
        "value": "middle",
        "label": "Middle (4–6)"
      },
      {
        "value": "late",
        "label": "Late (7+)"
      }
    ]
  },
  "difficulty": {
    "group": "pick",
    "label": "Difficulty",
    "choice": "multiple",
    "options": [
      {
        "value": "easy",
        "label": "Easy"
      },
      {
        "value": "medium",
        "label": "Medium"
      },
      {
        "value": "hard",
        "label": "Hard"
      },
      {
        "value": "medium-split",
        "label": "Medium Split"
      },
      {
        "value": "medium-normal",
        "label": "Medium Normal"
      }
    ]
  },
  "split": {
    "group": "pick",
    "label": "Contested picks",
    "choice": "multiple",
    "options": [
      {
        "value": "two-way",
        "label": "Two-way split"
      },
      {
        "value": "three-way",
        "label": "Three-way split"
      }
    ]
  },
  "modelAgreement": {
    "group": "pick",
    "label": "Model agreement",
    "choice": "multiple",
    "options": [
      {
        "value": "agree",
        "label": "Trophy and model agree"
      },
      {
        "value": "disagree",
        "label": "Trophy and model strongly disagree"
      }
    ]
  },
  "premierRecord": {
    "group": "deck",
    "label": "Premier trophy record",
    "choice": "multiple",
    "options": [
      {
        "value": "7-0",
        "label": "7–0"
      },
      {
        "value": "7-1",
        "label": "7–1"
      },
      {
        "value": "7-2",
        "label": "7–2"
      }
    ]
  },
  "deckCardNames": {
    "group": "deck",
    "label": "Trophy main deck contains card",
    "choice": "card-search",
    "note": "Last recorded main deck, not sideboard."
  },
  "deckMainColors": {
    "group": "deck",
    "label": "Trophy deck main colors",
    "choice": "multiple",
    "options": [
      {
        "value": "WU",
        "label": "White–Blue"
      },
      {
        "value": "WB",
        "label": "White–Black"
      },
      {
        "value": "WR",
        "label": "White–Red"
      },
      {
        "value": "WG",
        "label": "White–Green"
      },
      {
        "value": "UB",
        "label": "Blue–Black"
      },
      {
        "value": "UR",
        "label": "Blue–Red"
      },
      {
        "value": "UG",
        "label": "Blue–Green"
      },
      {
        "value": "BR",
        "label": "Black–Red"
      },
      {
        "value": "BG",
        "label": "Black–Green"
      },
      {
        "value": "RG",
        "label": "Red–Green"
      },
      {
        "value": "WUB",
        "label": "White–Blue–Black"
      },
      {
        "value": "WUR",
        "label": "White–Blue–Red"
      },
      {
        "value": "WUG",
        "label": "White–Blue–Green"
      },
      {
        "value": "WBR",
        "label": "White–Black–Red"
      },
      {
        "value": "WBG",
        "label": "White–Black–Green"
      },
      {
        "value": "WRG",
        "label": "White–Red–Green"
      },
      {
        "value": "UBR",
        "label": "Blue–Black–Red"
      },
      {
        "value": "UBG",
        "label": "Blue–Black–Green"
      },
      {
        "value": "URG",
        "label": "Blue–Red–Green"
      },
      {
        "value": "BRG",
        "label": "Black–Red–Green"
      }
    ],
    "note": "The deck's main colors, not counting a splash."
  },
  "deckColorCount": {
    "group": "deck",
    "label": "Trophy deck color count",
    "choice": "multiple",
    "options": [
      {
        "value": "three-plus",
        "label": "Three or more colors"
      }
    ],
    "note": "Includes splash colors."
  }
};
export const FILTER_PRESETS=[
  {
    "id": "rare-fest",
    "label": "Rare Fest",
    "filters": {
      "packRarity": [
        "three-plus-rares-mythics"
      ]
    }
  },
  {
    "id": "making-best",
    "label": "Making the Best of It",
    "filters": {
      "packStrengthQuintile": [
        "1"
      ]
    }
  },
  {
    "id": "power-overload",
    "label": "Power Overload",
    "filters": {
      "packStrengthQuintile": [
        "5"
      ]
    }
  },
  {
    "id": "common-ground",
    "label": "Common Ground",
    "filters": {
      "packRarity": [
        "commons-uncommons-only"
      ]
    }
  },
  {
    "id": "expert-mode",
    "label": "Expert Mode",
    "filters": {
      "difficulty": [
        "hard"
      ]
    }
  },
  {
    "id": "tough-calls",
    "label": "Tough Calls",
    "filters": {
      "split": [
        "three-way",
        "two-way"
      ]
    }
  },
  {
    "id": "first-picks",
    "label": "First Picks",
    "filters": {
      "pickPosition": [
        "p1p1"
      ]
    }
  },
  {
    "id": "late-pick-survival",
    "label": "Late Pick Survival",
    "filters": {
      "pickPosition": [
        "late"
      ]
    }
  },
  {
    "id": "rarity-trap",
    "label": "Rarity Trap",
    "filters": {
      "packStrengthTraits": [
        "weak-rare-strong-common"
      ]
    }
  },
  {
    "id": "color-chaos",
    "label": "Color Chaos",
    "filters": {
      "priorColorCount": [
        "three-plus"
      ]
    }
  }
];

export function normalizePracticeFilters(raw,{difficultyVersion='gameplay-risk-v1'}={}){
  const invalid=(message='Choose valid practice filters.')=>Object.assign(Error(message),{status:400});
  if(raw===undefined)return {};
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw invalid();
  const out={};
  for(const key of Object.keys(raw).sort()){
    if(!Object.hasOwn(FILTER_CATALOG,key))throw invalid('This practice filter is not available.');
    const rule=FILTER_CATALOG[key],values=raw[key];
    if(!Array.isArray(values)||values.length>32||values.some(value=>typeof value!=='string'||!value.length||value.length>256||/[\x00-\x1f\x7f]/.test(value)||value.trim()!==value))throw invalid();
    const allowed=rule.options?.map(x=>x.value);
    if(allowed&&values.some(value=>!allowed.includes(value)))throw invalid();
    if(key==='difficulty'&&difficultyVersion!=='gameplay-risk-v1'&&values.some(v=>v.startsWith('medium-')))throw invalid('This corpus does not support split medium difficulty.');
    const distinct=[...new Set(values)].sort();
    if(rule.choice==='single'&&distinct.length>1)throw invalid('Choose one option for this filter.');
    if(distinct.length)out[key]=distinct;
  }
  return out;
}
