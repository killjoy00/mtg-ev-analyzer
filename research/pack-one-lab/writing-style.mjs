// Public-facing editorial rules only. No personal emails, private writing
// samples, or attribution of invented experiences to the owner.
export const LAB_STYLE_VERSION='lab-plain-v1';
export const LAB_STYLE_GUIDE=[
  'Write like an experienced Magic player talking to another player. Put the specific card, decision or surprising result in the first sentence. Use ordinary words, contractions and concrete reasons.',
  'Spend words where the finding earns them. Follow a surprising observation with a relevant second check when possible, then say what it suggests for a real draft or why it remains inconclusive. A self-contained short note is fine. No required introduction, subheading, summary, lesson or final question. Vary rhythm and structure; use short sentences when they fit.',
  'No sales pitch, inflated adjectives, stock transitions, fake suspense, formulaic contrast, abstract "insight" language or generic advice. Never tell the reader that a finding is interesting instead of showing it. Cut sentences that merely repeat a chart or could describe any set.',
  'Use an independent voice: no authorial we/our/us, invented owner opinions, personal anecdotes, or simulated play experience. Natural dry humor is welcome only when it genuinely fits; never manufacture personality.',
  'Use the provided stat placeholders for specific numbers in normal sentences. No unverified numerical claims. State the finding plainly, explain only what the evidence supports and finish when the point is made. Keep the essential scope and caveat; leave technical details to the research note.',
  'Do not use em dashes as prose punctuation. Avoid rhetorical questions unless there is a genuine unanswered drafting question. At most one question in the body. Use simple headings only when helpful.'
].join('\n');
const prohibited=[
  ['stock-transition',/\b(?:here(?:'|’)s (?:the thing|where it gets interesting|what makes this interesting|why (?:it|that) matters)|let(?:'|’)s (?:dive in|unpack|take a closer look)|it(?:'|’)s worth noting|it is worth noting|at the end of the day|in today(?:'|’)s|when it comes to|the numbers tell a story|the data tells a story|in the world of|the real question is|the takeaway is|this serves as a reminder)\b/i],
  ['formulaic-contrast',/\b(?:it|this|that)(?:'|’)s not (?:just|about)\b[^.!?]{1,180}\b(?:it(?:'|’)s|this is|but rather|it is)\b/i],
  ['hype',/\b(?:game[- ]changer|unlock(?:s|ing)? the (?:power|potential)|a testament to|a masterclass in|a fascinating glimpse|a powerful reminder|a compelling reminder|the beauty of)\b/i],
  ['generic-heading',/^(?:what this means(?: for (?:you|your draft))?|the takeaway|why (?:this|it) matters|key takeaways?|the bottom line|the big picture|final thoughts|conclusion|a closer look|a deeper dive)[\s:.!?]*$/i],
  ['em-dash',/—/u]
];
export function plainStyleIssue(text,{heading=false}={}){
  if(typeof text!=='string')return 'invalid-prose';
  for(const [name,regex] of prohibited){
    if(name==='generic-heading'&&!heading)continue;
    if(regex.test(text.trim()))return name;
  }
  return null;
}

// Owner-authored, long-form Patreon editorial (not the independent automated
// Lab voice above). Use these references for manually drafted posts. Do not
// reproduce paywalled articles or claim to have read an unavailable source.
export const PATREON_EDITORIAL_REFERENCES=Object.freeze([
  {
    title:'Seven Versions',
    url:'https://www.patreon.com/PackOne/posts/seven-versions-177306231',
    status:'Owner-approved reference; full text not available for review yet.'
  },
  {
    title:'Trophy-draft selection bias (owner-supplied article; descriptive title)',
    status:'Owner-supplied complete text reviewed.',
    examples:[
      'Draft is hard to untangle.',
      'The gap mostly goes away after the opener',
      'Successful drafting, not perfect drafting',
      'The bias is real (these players did trophy after all), but it\'s mild.'
    ],
    structure:'Start with the actual drafting problem, explain the product decision it raises, state the strongest objection fairly, define the comparison in plain English, report the primary result and a second relevant check, acknowledge the remaining limitation, then explain what the result changes (or does not change) for players.'
  }
]);
export const PATREON_EDITORIAL_GUIDE=[
  'Write as the person building Pack One, speaking to fellow Magic drafters. Use I for real research, decisions and opinions the owner has supplied or approved; use you for the reader. Do not use authorial we, or invent personal experience or intent. The independent automated Lab voice remains unchanged.',
  'A longer article may open with the difficulty of a real drafting decision or a reasonable objection, rather than a product announcement. Establish why the question matters before introducing research. A skeptical reader should recognize their own objection in the article.',
  'Explain research in accessible language: what was measured, whose drafts or picks were compared, why the comparison is fair, and what a threshold actually means. Prefer concrete frequencies such as 12 in 100 when they make the result easier to understand. Retain relevant sample sizes, denominators, cohort definitions, source and limitations; never make up numbers.',
  'Give a finding enough room to be useful. Follow it with a substantive second check, counterexample or breakdown, such as opening packs versus later picks or the weak end of the distribution. Tie the second result to the first, explain why a drafter would care, and distinguish observation from causal inference.',
  'Be candid about imperfect evidence, selection bias, and disagreement. A trophy is evidence of a successful draft, not proof that every choice was optimal. Pack One agreement, statistical grading and actual draft outcomes are distinct measurements. Do not equate any one of them with objective correctness.',
  'Use short natural paragraphs, contractions, ordinary words, and descriptive headings only when they help the reader follow the reasoning. Genuine drafting questions are welcome in owner-authored articles; do not force questions, a summary or a lesson. Avoid stock transitions, hype, em dashes and generic promotional language.',
  'Finish with a real implication for drafting or a specific Pack One decision when supported, including a decision to leave something unchanged. A simple relevant Play Pack One link at the end is appropriate for an owner-authored Patreon article; do not interrupt the research with a sales pitch.',
  'These are editorial directions, not a mandatory article template. Let the evidence determine the conclusion. For new research ideas, separate the question and proposed analysis from verified results.'
].join('\n');
