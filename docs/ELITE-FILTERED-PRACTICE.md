# Elite filtered Practice — selection foundation (#1992)

Status: implementation slice; not yet exposed to players. The inventory audit and database-backed adapter are still pending. No production or development data has been queried for this slice.

- Sets-only requests continue to use the existing custom-set engine. Additional filters will use a separate sampler, bound to the existing eligible trophy inventory. No changes to current Daily, standard Practice, scoring, or replay paths in this slice.
- Each fresh filtered run draws eight distinct puzzles from eight different source drafts. There is no forced pick progression, set mix or difficulty mix. Sequential draws are uniform over remaining matching puzzles, not uniform over source drafts. Recent filtered-run puzzles are excluded until no fresh source remains; the sampler then permits repeats without relaxing any filter. The returned order is shuffled, so fresh/repeat preference is not a pick-position constraint.
- The sampler's adapter is deliberately narrow: exact distinct-source count, exact puzzle count, and stable zero-based offset lookup. All methods must use one coherent serving revision, identical membership/quality/exclusion/filter predicates, and the same normalized filters. No payload JSON scan, random prefix, or cap on matching candidates is permitted. The eventual adapter must return only internal metadata, not answer-bearing filter attributes in the public response. The caller must use the existing seeded PRNG, verify the revision before persistence, and handle retryable revision races.
- Rerolls use the same scope with size one and hard exclusions covering all sources already seen in the run. Recent-run exclusions are preferences only; hard exclusions cannot be relaxed. Insufficient inventory fails closed before drawing, and a missing or inconsistent adapter row fails rather than selecting outside the scope.

## Remaining Phase 1 gates

1. Owner-authorized audit of serving inventory, metadata completeness, rarity and combined filters, Premier records, deck coverage, strength tables, and Star Trek availability. Publish aggregate counts only.
2. Exact filter definitions and normalized request validation, including unknown metadata, OR within criteria and AND across criteria, versioned classifications and Powered Cube pick windows.
3. Versioned publication attributes, indexed adapter, readiness/invalidation, matching count endpoint, Elite enforcement (including no sets), persisted filter config and versions, filtered rerolls, stats exclusion and unchanged historical replay.
4. Integration tests including seeded parity for existing selectors and isolated production-sized performance/storage measurements. Do not migrate or release production without approval.


## Phase 1 implementation and isolated verification (2026-12-06)

The authoritative serving snapshot's eligibility rules remain unchanged. The versioned attribute migration `0092_filtered_practice_attributes.sql` was exercised on an isolated production clone, never on production. The bounded scorer operates on actual puzzle IDs after source trajectories exist, is idempotent (1,000 rows inserted, then zero rewritten), and keeps answer-bearing attributes private. Matching reads the serving inventory and versioned attributes rather than expanding puzzle payloads at request time. The new compiler strictly rejects unsupported keys/options and uses parameter bindings for card names, OR within one criterion, AND across separate criteria, and SQL NULL semantics. Missing attribute rows cause a retryable failure rather than silently shrinking the inventory.

First implemented predicate definitions:

- Pack rarity counts displayed entries (including multiple copies if represented), and distinguishes rare from mythic. No rares may contain mythics; no rares or mythics excludes both. Commons-only and commons/uncommons-only require every displayed entry to have the stated rarity. Recognized special/bonus rarities are distinct from common, uncommon, rare, and mythic. Unknown rarity makes aggregate rarity counts NULL.
- Pack card names match exact stored names. Planeswalker and nonbasic land require at least one such card. A creature-heavy pack has at least two-thirds creature cards; noncreature-heavy means at least two-thirds noncreature cards. Main types are parsed before the subtype dash on every represented face, and a card counts once for each type it has. Unrecognized/missing type lines are unknown, not evidence of absence.
- Earlier picks are strictly the preceding picks in the verified payload. Earlier-pick rarity and exact-name matching use those cards only; started-with rarity uses the first earlier pick. Creature-heavy/no-creatures require at least one earlier pick, with a two-thirds threshold for creature-heavy. A missing/incomplete earlier-pick array is unknown.
- Trophy pick name, rarity and types require an unambiguous historical pick ID in the offered cards. The existing selection feature supplies the land-only filter. No answer fields are returned by the inventory adapter.
- Early is P1P1–P1P3; middle P1P4–P1P6; late P1P7–P1P10 for regular sets and P1P7–P1P11 for Powered Cube. Inventory eligibility still controls actual availability. Medium Split (50–64) and Medium Normal (65–79) require gameplay-risk-v1; other versions only have Easy/Medium/Hard. Contested two-way and three-way filters use the stored credible count (up to three choices with at least 35% of leader support); agree means trophy support equals top support; disagree means target support ratio below 0.2, not the complement of agreement.
- Premier 7–0/7–1/7–2 records are taken from authoritative included, qualified source-snapshot trajectories, or the exact legacy set/version trajectory when there is no snapshot ID. Traditional drafts are not eligible for these record filters. Do not infer missing losses from a puzzle's trophy status.

### Reality Fracture materialization smoke test (snapshot 144)

| Measurement | Result |
| --- | ---: |
| Eligible picks | 9,728 |
| Distinct drafts | 1,171 |
| Attribute rows missing | 0 |
| Contains mythic | 541 |
| Multiple mythics | 46 |
| Exactly three rares | 106 |
| Three or more rares and/or mythics | 174 |
| No rares or mythics | 5,672 |
| No rares/mythics + Hard | 1,119 picks / 736 drafts |
| Contains mythic + early + Premier 7–0 | 56 picks / 50 drafts |
| Unknown pack rarity/type | 0 / 0 |
| Unknown source event / Premier record | 0 / 0 |

Initial storage on this one-set materialization: 14,286,848 bytes total (5,693,440 heap; 8,552,448 indexes). This is not a full-corpus storage measurement or production performance approval. Full-corpus scoring, index tuning, readiness/invalidation, SQL-backed sampler integration, endpoint/session/reroll/stat isolation, seed parity, UI and strength filters remain pending. Explicit colors, mana value, deck color and strategic classifications must not be enabled before their metadata is validated.

Star Trek (trk) had zero records in the clone's verified puzzles, environment policy, components, and source snapshots. It is not currently selectable from that captured inventory; no synthetic data was introduced.
