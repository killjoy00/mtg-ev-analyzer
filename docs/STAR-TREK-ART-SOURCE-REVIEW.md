# Star Trek draft names and artwork

Star Trek (TRK) uses its main-set draft printings and the Stardates bonus sheet (SDS). TRC is the Commander product. Wizards lists 30 Stardates printings. Scryfall lists all 30 English printings as single-faced and Arena-available. On November 21, 2026, the canonical names, printed names and normal image URLs in the [reference list](../corpus/stardates-printings.json) matched the [Scryfall SDS catalog](https://api.scryfall.com/cards/search?q=set%3Asds&unique=prints). None of its canonical identities also appeared in the TRK main-set search. [Wizards booster contents](https://magic.wizards.com/en/news/feature/collecting-star-trek)

| SDS printing | Archive identity | Player-facing title |
| --- | --- | --- |
| 11 | Sheoldred, the Apocalypse | Khan, Engineered Evil |
| 3 | Kenrith, the Returned King | General Picard, Earth Warlord |
| 15 | Bristly Bill, Spine Sower | Leonard McCoy, Country Doctor |

The 27 renamed cards and the three same-name cards use the image from their exact SDS printing. The API supplies that image and title to packs, prior picks, results, creator comparisons, Insights and trophy decks. Saved pick IDs, grading names and strength joins use source identities. Exact TRK lookup rejects ambiguous or unresolved names. Import and full image refresh check observed SDS images against the reference, and corpus health checks raw pack and prior-pick images before public formatting.

At launch, reconcile the draft and game columns with all 30 identities. Distinguish missing columns, zero observations and actually served cards. Record the observed printings in [issue #1728](https://github.com/killjoy00/mtg-ev-analyzer/issues/1728), review the [guarded image proposal](CARD-IMAGE-MAINTENANCE.md) for the serving inventory, release it and verify the deployed API. Archive availability, approval of the served inventory, and release remain separate milestones.

## December 8, 2026 archive reconciliation

The pinned 17Lands PremierDraftCombined and TradDraft archives contain all 30 Stardates identities in both draft packs and game records. The Premier counts use the PremierDraft rows from the combined archive. Each identity matched its reviewed Scryfall collector number, canonical name, printed title and normal image URL. [Archive versions and checksums](https://github.com/killjoy00/mtg-ev-analyzer/issues/1728#issuecomment-7521742271)

| Format | Observed in draft packs | Observed in game records | Observed in qualified trophy P1P1–P1P8 packs |
| --- | ---: | ---: | ---: |
| Premier Draft | 30/30 | 30/30 | 27/30 |
| Traditional Draft | 30/30 | 30/30 | 10/30 |

For each Stardates identity found in the exact Candidate’s inventory, compare the deployed title and artwork against the reference list. Use the guarded refresh proposal to record the selected `sds/<collector number>` printings from that inventory. Check packs, prior picks and trophy deck display. Publish the Custom Practice callout once a Star Trek–only run works in production. [New set launch runbook](NEW-SET-LAUNCH-RUNBOOK.md)

## December 8, 2026 served inventory check

Star Trek went Live in production on December 8 at snapshot `9095d75e`. Every card name served in that snapshot's packs and prior picks (338 names, 9,100 puzzles) has exactly one image, and each matches the reviewed Scryfall printing: 311 from Star Trek and 27 from Stardates. The 27 Stardates names are the ones observed in qualified Premier P1P1–P1P8 packs above. The trophy deck catalog uses the same printings for its 28 Stardates cards. No image refresh was needed. The production activation smoke passed Star Trek–only Custom Practice and reroll, so the Custom Practice callout is published.

## November 24, 2026 — full pre-archive source comparison

The [exact importer search](https://api.scryfall.com/cards/search?q=e%3Atrk&unique=prints&order=set) returned **586 unique printing IDs** over four pages. The [Arena English TRK search](https://api.scryfall.com/cards/search?q=set%3Atrk+game%3Aarena+lang%3Aen&unique=prints&order=set) returned 326 printing IDs over two pages, representing **311 distinct names**. The [Arena English SDS search](https://api.scryfall.com/cards/search?q=set%3Asds+game%3Aarena+lang%3Aen&unique=prints&order=set) returned 30 IDs in one page. All pages reconciled with their advertised totals. This is an inventory of Arena-available metadata, not a claim that every card occurs in Premier Draft.

- Replicated the existing main-set alias and printing rank against all 586 source printings; all 311 Arena names resolved to an Arena-available printing with the correct Oracle identity and HTTPS Scryfall normal image reference. No ambiguous aliases or unresolved names were found.
- All 311 TRK identities and 30 SDS identities have Oracle identity, type line, rarity, colors, color identity, valid printed mana symbols (empty on lands) and a normal artwork URL. The 15 additional Arena TRK printing records agree on identity, mana cost, colors, types, layout and rarity with their matching names. No mana-cost/printed-color discrepancies were found in the reviewed identities.
- All 30 SDS collector numbers, canonical names, player-facing titles and **complete image URLs** match the checked-in reference exactly; no SDS canonical or printed name collides with a TRK alias. All SDS printings are single-faced. TRK has 301 normal and 10 Saga layouts in the chosen source inventory; no split or double-face cases were observed. There are 37 TRK land identities and four SDS lands.
- The main-set resolver selects Arena-available artwork; decorative LCARS, promotional schematics and paper-only variants are not separate grading identities. The source data supplies legitimate punctuation-heavy names such as U.S.S. Enterprise-D, Galaxy-Class and Ni'Var Science Academy.
- No card metadata or scoring repair is indicated from this source review. The comparison exercised the resolver policy by reimplementing its ranking and alias rules against the retrieved records; it did not run the archive importer, load a database, or fetch/decode each individual image. Exact draft/game archive identity and observed image coverage remain the existing release-time check.

### Focused model compatibility notes (advisory)

- **Spacecraft:** 17 TRK artifact Spacecraft, including four with no colored mana cost (Class-F Shuttlecraft, Deep Space 9, U.S.S. Cerritos, Following Up, and U.S.S. Enterprise-D, Galaxy-Class). Existing metadata, printed-color and deck grouping rules can represent them. Station requirements and crew power are not explicit model features.
- **Alternative costs and named lands:** ten cards carry the beam me up keyword. Compare Open Communications and Pattern Buffer Preservation with Ensign Pavel Chekov and other repeatable enters payoffs. Check Cloak and Phaser, The Destruction of Praxis and The Traveler against pools with different named-land density; Planets and Anomalies (including Temporal Anomaly and Unexplored Territory) have materially different fixing roles. Printed mana value and observed affinity alone do not encode these interactions. November 20 public aggregate observations are contextual evidence, not official model inputs.
- **Modal, artifact and Federation context:** use Command Decision and Seven of Nine for modal-payoff examples; Hoshi Sato, Exolinguist for creature-type diversity; and Locutus, the One Who Speaks for artifact-creature synergy. These are watch cases, not new scoring rules or manually approved puzzles.
- The existing v6 model learns identity, pick/stage behavior, pair co-occurrence and deck color affinity. Rare Stardates can have insufficient evidence for a color or pair judgment. No new model, penalty, hard-coded card ranking, launch gate or manual puzzle review is proposed. See existing [land context](https://github.com/killjoy00/mtg-ev-analyzer/issues/1567) and [nonland context](https://github.com/killjoy00/mtg-ev-analyzer/issues/1568) investigations.

Native set names are already registered. The native guide allowlist mirrors the web guide list. Neither allowlist, generated web page, public links nor sitemap is changed by this pre-archive work. The updated [unpublished guide](draft-set-guides/trk.json) is stored under `docs/` (excluded from the live Jekyll site and Pages preview), not the public `sets/` tree. At the separately approved publication step in the existing launch runbook, move the reviewed JSON into `sets/guides/data/trk.json`, then follow the normal guide publication procedure in [SET-GUIDES.md](SET-GUIDES.md). No launch-day PR or additional gate is created here. Native archive analysis in `mobile/src/content/setArchives.ts` contains actual model sample counts, support and historical picks, so it must not receive a placeholder TRK entry before the source corpus exists.
