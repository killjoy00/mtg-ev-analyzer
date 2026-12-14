# Pack One writing guidelines

Applies to player-facing web and app copy, Learn, editorial articles, emails, notifications and marketing. Write like a Magic drafter talking to another Magic drafter.

## Voice

- Use everyday language. Say "picks", "stats", "earlier picks", and "practice"; avoid "decisions", "career details", "prior draft context", and similar internal terms when ordinary words work.
- Lead with what the player can do or what happened. Buttons name the actual action: "Challenge a friend", "Start practice", "View your stats".
- Keep text short, specific, and conversational. Use contractions. Do not add filler, generic AI-style introductions, forced conclusions, or repeat information already visible. Remove needless instructions rather than rewriting them.
- Say what a number means. Use "You matched 5 of 8 trophy picks" (with the actual count and run length), not "5 trophy picks matched".
- Errors explain what failed and give a practical next action. Keep legitimate access, privacy, accessibility, timing and scoring qualifications.

## Avoid AI-style and internal product language

- Write as a Magic player, not as a product or marketing team. Use the simplest accurate wording: "picks", "stats", "earlier picks", "choose your sets", "saved progress", "membership".
- Use plain headings ("Practice", "Membership", "Your stats") instead of repeated rhetorical questions. Keep a question when it genuinely invites a player to make a pick.
- Assume the reader plays Magic. Use familiar terms (for example, "sets" can include Cube in a list of sets played). Keep distinctions and instructions when they affect what the player needs to know or do. Avoid redundant qualifications, forced banter and congratulating players for ordinary actions. Leave copy that already works alone.
- Delete filler such as "unlock your potential", "elevate your experience", "seamless", "tailored experience", "dive into", and "take your drafting to the next level". Do not replace these with vague synonyms.
- Never expose backend terminology in the UI. Avoid "failed lookup", "current signed-in account", "refresh access", "account capabilities", "custom corpus", "account-linked progress", "cross-device continuity", "expanded practice options", and "provider state" in player-facing copy. Technical docs and required legal disclosures are exempt.
- Prefer "picks" to "drafting decisions", "saved across devices" to "cross-device continuity", and "join the leaderboard" to "leaderboard participation".
- State the action or outcome: "Checking your membership…", "Your run is saved", "Try again". Avoid narrating requests, lookups, recovery machinery or permissions. Distinguish a loading/error state from confirmed loss of membership.
- Keep copy consistent across the three Dailies, regular practice, web, iOS and Android unless actual behavior differs. Don't change the rules or remove important qualifications just to shorten text.
- A label must mean the same thing on every screen. Model rating means the reveal’s normalized percentage relative to the top pick, not raw model support or the saved score. If historical data cannot establish that rating, omit it rather than invent one.
- Never imply a failed request is still running, a run has been saved without verified evidence, or a feature includes unavailable sets. Check initial, loading, error, retry and recovery states as well as successful renders.
- Review nearby and equivalent strings whenever fixing a wording problem, including conditional/empty/error states, accessibility labels and related tests. Review all new player-facing strings in every PR; prefer deletion over needless paraphrasing.

## Set guides

Every visible string should help a Magic player draft, understand a mechanic, or find a guide or result. Remove filler instead of rewriting it. Results need only the format, deck colors, win rates, game counts, average and source link. No statistical caveats, research chronology, technical qualifications or methodological footnotes, including hidden disclosures. Keep raw data, source provenance and methodology in the internal [set guide documentation](SET-GUIDES.md) and checked-in guide data. Review the whole rendered guide, not just its draft notes.

## Daily homepage copy

Use the approved #1922 wording as a reference for web and native. Keep it short
and avoid repeating the date, format name, free-play cue or scoring explanation.

| Element | Approved copy or rule |
| --- | --- |
| Heading | Eight picks. What would you take? |
| Intro | Make your picks from real Magic: The Gathering drafts, then see what the trophy drafters took. |
| Draft Run | A mix of draft sets. |
| Powered Cube | Picks from Arena Cube drafts. |
| Latest Set | Stable title; the verified scheduled set name is an optional secondary line. If unavailable, leave only the title. Do not use the newest catalog entry as a guess. |
| Guest cue | Start here; Free · No account required (only the applicable Draft Run row, not an added general free-play message). |
| Result | Complete · score/100; use actual verified current-day values. Do not show a count of completed Dailies. |
| Flashback Draft | Title only, for example Flashback Draft: Avatar; no description. Shown only on its scheduled days. |
| Row actions | Play; View result. Accessible labels identify the Daily. |
| Practice handoff | Practice; Play unlimited regular Draft Runs. With Elite, practice Powered Cube or choose your own sets. |
| Guest practice handoff | A free account lets you play unlimited regular Draft Runs. |

Keep the handoff after all three Dailies and preserve guest eligibility,
account boundaries and the distinction between regular and Elite practice.
See the [homepage scorecard contract](DESIGN-SYSTEM.md#daily-homepage-scorecard).

## Leaderboard copy

Use the same explanations on web and native:

- Today: First attempts only. Everyone gets the same packs.
- This week: Your best three Daily scores this week count toward your ranking. If you’ve played fewer than three, the missing scores count as zero.
- This season: Every Daily score counts toward your season rating. The more Dailies you play, the smaller the deduction from your average. Skipping a day doesn’t lower your rating.

Keep Rating and Avg distinct, show Days played, and use the actual current season name followed by Season (for example, Star Trek Season). Do not repeat Current in the heading. These wording changes do not change scoring, ranking eligibility, or season rollover.

## Human-readable dates, times and values

Follow the design system's [dates and times](DESIGN-SYSTEM.md#human-readable-dates-and-times) and [values and labels](DESIGN-SYSTEM.md#human-readable-values-and-labels) rules on all human-facing screens, including Admin. Use ordinary dates and clock times with clear time zones, currency in familiar units, correctly scaled percentages, grouped counts, natural durations and established product/status names. Never expose raw storage formats or require users to type them. Distinguish unavailable or suppressed data from actual zero and preserve the meaning and underlying value.

## Scoring and the model

- Do not use "based on the model" as a stand-alone explanation. Explain what it estimates: how likely drafters are to pick a card in that pack and draft context. The model learns from real drafting behavior.
- Use the word "model" when it clarifies methodology or uncertainty. Avoid anthropomorphism ("the model likes" or "dislikes" a card); use "rates", "estimates" or "ranks" when appropriate.
- Model estimates are not observed player percentages, calibrated probabilities of correctness, card win rates, or guarantees of a trophy. Do not claim partial credit measures winning or skill. Neither the model nor the trophy drafter is right every time.
- Preserve the scoring rules: a trophy match earns 100; other picks earn up to 95 according to the model's relative estimate; the final score is the average of the picks. Do not imply that scores are a raw pick rate.
- Approved result copy (use the actual run length): "Your final score is the average of your 8 picks. Match the trophy drafter for 100 points. Other picks earn up to 95 points, depending on how strongly the model supports them relative to its top pick."
- On the detailed scoring page, explain that these are estimates and retain the qualifications and examples. Don't reproduce a full technical explanation on every result. For the short reveal, use: “The trophy pick earns 100 points. Other picks can earn up to 95.” Label normalized estimates “Model rating” and explain that the top pick is 100%, other cards are rated against it, and these are not win rates.

## Owner-authored Patreon articles

### Scope and purpose

These articles are about **Pack One**: why it exists, how it works, the choices behind its design, what its research has found, and what the game can and cannot tell players about their picks. Write for Magic drafters, using familiar drafting situations to make Pack One's choices understandable. Do not substitute a general Magic strategy article, broad Limited research article, or a promotional feature list. Magic research belongs here when it illuminates a real Pack One question. The product charter's priorities remain: a fun game first, an educational foundation second.

These are longer, owner-authored articles, not automated Pack One Lab features, daily pick posts, season reports or short interface copy. Keep those formats and their existing contracts separate.

### Voice and editorial approach

- Use the first-person singular for the owner's actual work, choices, goals and opinions: "I tested", "I realized", "I'm keeping". Address the reader naturally as "you". Do not use authorial "we", fabricate personal experiences, or assign the owner an opinion, finding or commitment they have not supplied or approved.
- Open with a concrete Pack One question, decision, change or history. A familiar drafting dilemma can establish why the subject matters, but bring it back to Pack One. Skip generic introductions and product-marketing language.
- Explain the actual problem that prompted the work, the alternatives considered, the evidence, and what changed or stayed the same. A development retrospective can follow a chronology of real changes; a research article can follow an objection and the checks used to address it. These are options, not required templates.
- Use short, natural paragraphs, contractions, simple descriptive headings where useful, and ordinary Magic terms. Explain what a technical concept means in a drafting situation before introducing jargon or acronyms. Avoid forced rhetorical contrasts, em dashes, stock transitions, and elaborate conclusions.
- Give the research enough substance. Explain what was compared, the source, relevant sample sizes and cohort, and what a measure actually means. Prefer frequencies such as "12 in 100" or "7 to 8 more times out of every 100 picks" when appropriate. Report relevant second checks, subgroup differences, null findings and limitations, not just the most favorable result. Never manufacture numbers or conflate percentage points with relative improvement.
- Be willing to describe mistakes, modest improvements, feedback that prompted a change, and unsuccessful experiments. Explain how the evidence relates to a concrete Pack One decision. Do not force an improvement story when the evidence supports keeping something unchanged.
- Maintain the distinction between matching the trophy drafter, predicting strong-player picks, model-based partial credit, and winning games. A trophy shows that a draft succeeded, not that every pick was optimal. Model agreement and observed pick prediction are not proof of an objectively correct pick or better results. Acknowledge reasonable disagreement and keep the game enjoyable.
- Use specific dates, version names, and release status only when verified. Keep historical claims in their historical context; don't reuse an old article's numbers as a current finding. Use actual or clearly hypothetical drafting examples, not invented observations.
- Close with a concrete implication for the game or its players, or a sincere acknowledgment when appropriate. A simple Play Pack One link is enough; avoid repeated calls to action or a forced sales pitch.

### Approved editorial references

**[Seven Versions](https://www.patreon.com/PackOne/posts/seven-versions-177306231)** (owner-supplied complete text; V7 launch, December 4, 2026).

A development retrospective explaining how scoring evolved, why each version was built, what did and didn't improve, and what a Pack One score means. It uses a clear chronological structure, concrete examples of color commitment and splashing, plain-language held-out testing results, and a candid distinction between improved prediction and unchanged correlation with wins. The article ends by putting fun ahead of educational ambition and thanking players for useful feedback.

Representative lines from the supplied article:

- "It's figuring out how many points to give those other cards that I've spent so much time working on."
- "Not the most exciting update, but an important one for making sure the results were trustworthy."
- "While V7 is substantially better at predicting those picks, its scores are about as closely correlated with winning as V6's."
- "A good debate about a pick can be more valuable than getting 100 points for it."

**Trophy-draft selection bias** (descriptive title; owner-supplied complete Patreon article; publication URL not supplied).

A research-led explanation of why Pack One uses trophy drafts, including the strongest objection to that choice. It defines standout cards and weak packs in accessible terms, compares strong-player trophy and non-trophy cohorts across 27 sets, examines both opening and later picks and both ends of the pack-quality distribution, and explains why the findings supported keeping the existing source and selection approach. It does not treat successful drafting as perfect drafting.

Representative lines from the supplied article:

- "Draft is hard to untangle."
- "The gap mostly goes away after the opener"
- "The bias is real (these players did trophy after all), but it's mild."
- "Sometimes you see what they took and still like your pick."

Use the articles as examples of voice, substance and scope, not as mandatory outlines or a source of claims for unrelated work. Future articles should have their own Pack One question and verified evidence.

## Before merging

1. Read the copy aloud in the screen or message where it appears. Does it sound like something a player would say? Is every sentence useful and accurate?
2. Check matching web and native surfaces, including results, help, empty states, errors and accessibility text. Maintain consistency unless platform behavior genuinely differs.
3. Retain feature and scoring semantics, and update any exact-text tests/selectors and generated content at the source. Don't weaken behavior tests to make a copy change pass.
4. Review new or changed language against this guide. Prefer fixing the source over adding more explanatory text.
