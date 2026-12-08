# Practice player-calibrated difficulty (#2018) — implementation foundation

Status: **active in production since 2026-12-08 (PR #2032); Practice set age uses whole calendar months (owner decision 2026-12-08)**.

## Shared model and provisional Practice policy

Use the frozen rank-age-env-43-clamped artifact and the exact existing feature,
softmax and V7 Map B award calculation. Daily remains limited to eight logical
rounds and its classifier, eligibility, model artifact and grading do not change.
Practice uses actual logical rounds 1–10 (regular picks 1–10, Cube picks 2–11)
with the existing round/8 stage feature; neither refit nor stage clamp.

The initial exhaustive classification is derived from the selected combined-2-8
thresholds in research/player-calibration-rank-age-env-clamped-validation.json.
Its historical observed trophy/score pairs were Easy 80.5%/84.7, Regular
63.5%/78.5, Hard 43.5%/67.4 and Split 37.7%/85.8. The historical out and
ineligible cohorts differed materially (51.3%/74.4 and 16.6%/75.2); neither is a
Practice difficulty label. These are existing Daily research aggregates, not a
Practice inventory evaluation.

| Slot | Provisional rule |
| --- | --- |
| Easy | t >= .65 and s >= .80 |
| Hard | t <= .55 and s <= .74 |
| Medium Split | t <= .55, s >= .78, altGood >= .20, good >= 2, top <= .70, goodMass >= .75 |
| Medium Regular | All other valid predictions |

t is predicted trophy match and s is predicted mean frozen V7 award, divided by
100. Split retains the genuine high-quality-alternatives criteria. No Daily
eligibility, round gate, lower trophy bound or normal-envelope cap is imported.
The medium remainder deliberately includes discordant two-target outcomes;
combined Medium includes both subtypes. No quota tuning. The read-only full QA inventory evaluation covered 904,361 distinct eligible puzzles across 28 sets/formats plus 9,728 separate Latest Set environment predictions, with no invalid outputs. This is predicted coverage, not observed player calibration.

Reroll distance is the maximum of absolute trophy and score differences
normalized by .10 and .08, respectively, to each of the current and original
anchors. Match the same public band. No late Easy restriction in this helper.
Tolerances remain provisional pending all-set and full-session availability acceptance. A second deterministic sample on actual stored Cube ratings (300 same-pick anchors, 100 per band) found 298 first replacements and 297 two-step chains that retained both initial and current bounds. Easy/Medium were 100/100 each; Hard was 98/100 first and 97/100 chained. All 20 late Easy anchors chained successfully. This is inventory evidence, not a promise every run can reroll. A deterministic QA sample of 600 Reality Fracture same-pick anchors (200 per public band, 40 per band at positions 9–10) each had at least one distinct-source replacement within the two-axis tolerances and geometry distance; minima were 15 Easy, 9 Medium and 2 Hard. This did not exercise a full session's exclusions or second reroll. The serving paths now enforce both anchors, scope and existing source constraints.

## Integrated implementation

- Precompute private per-set/environment batches against the current standard serving inventory; no request-time prediction or separate snapshot. Batch identity includes frozen model, serving revision and exact bounded recency features. Each private served receipt also retains the calendar and serving date. Completed batches have exact-membership validation and immutable ratings. Today/tomorrow preparation reuses unchanged bounded inputs; old unneeded keys are retained for a two-day grace period and then pruned.
- Ordinary and sets-only Practice keep the existing selector and its distribution exactly; new ratings are read after the draw. Custom Practice uses the same non-difficulty matrix, candidate tickets, protected Daily sources and set availability; only the difficulty criterion reads the new batch. Both Medium subtypes map to the single public Medium filter. The public Latest Set start route remains Daily-only.
- New rerolls use the calibrated band and both axes against original/current receipts, plus existing ordinary reroll geometry and scope. Filtered rerolls continue to respect the same filter choices and draft exclusions. Saved receipts retain the initial and every replacement for analytics, even if the old cache expires. Only the safe public band, display ordinal and version are serialized on answers. Historical sessions and V7 grading remain unchanged.
- Player and Admin Insights separate difficulty versions. Custom Practice remains excluded from performance/community metrics while earlier exposure counts toward first-encounter eligibility and activity remains activity. The web and native presentation use version labels. Older clients receive only their compatible legacy difficulty aggregate.
- Dedicated owner-gated migrations 0101 and 0102; persistent configuration defaults off. Protected release verifies the currently deployed mode, applies the isolated migration plan, materializes and verifies exact coverage before activation, and checks exact revision and mode afterward. Unrelated/manual releases cannot activate the feature. Drain mode stops new assignments but maintains predictions for saved calibrated sessions and their rerolls; explicitly authorized direct off is permitted and disables calibrated rerolls.
- The periodic/import-success workflow is gated by the reviewed persistent mode. No production database access or writes occur for dormant maintenance.

## Verified evidence and remaining acceptance

- Prior frozen Daily prediction comparison, extended-depth model fixtures and classification-grid checks passed; default Daily SQL was byte-identical.
- Full read-only QA classification completed; complete 9,728-row Reality Fracture mixed and 11,707-row Powered Cube batches were actually written and reconciled on a disposable copy. The latter finalized under the exact-membership guard. On 120 stored Reality Fracture predictions across all ten positions (24 late positions), SQL and frozen JS matched every classification and both numerical outputs within 5e-16. The PostgreSQL fixture identified archived out-of-window picks, so batch coverage now uses the exact permitted pick window. No production write. The copy had an older Custom Practice schema; the predecessor column and measurement view migration were separately installed there. No actual matching non-QA first-encounter Practice observations were available in that isolated Reality Fracture batch, so the sample cannot establish observed calibration.
- The PostgreSQL contract fixture now exercises incomplete publication, exact calibrated filter counts, deterministic draws, receipt redaction, reroll bounds and immutability, in addition to existing legacy cases. Subsequent full exact-head CI passed; see the operational-hardening section.
- Dedicated isolated backend acceptance now exercises the actual producer, current/tomorrow coverage, revision recovery, unrestricted draw parity, active/draining/legacy endpoints, chained rerolls, replay, filtered counts and starts, and aggregate timings. The full #2018 branch runs all environments; recurring checks use a bounded Cube preparation. The full lane also samples every set/environment for chained-reroll availability and exercises real concurrent finalization, concurrent API rerolls and an exhausted source pool. These checks must pass on the exact head; final independent review is still required. No threshold/availability or performance claim beyond the evidence above.
- Merge only after repository acceptance; production schema, rating generation, activation, and deployment require separate owner authorization. The checked-in mode stays off.

### Full isolated acceptance readback (December 7)

The first non-draft full run verified 29 complete batches and 914,089 predictions on each of December 7–8, including exact membership and snapshot recovery, in 858 seconds. Concurrent batch finalization serialized and published rows remained immutable. Active Cube, drain, replay and exhausted-source checks advanced to the mixed/custom stage; six other backend domains and the PostgreSQL contract passed. That stage failed with a database HTTP 400. Inspection found direct JavaScript-array parameters in the filtered readiness and value lookups, which native pg accepts but the worker's stringifying SQL transport does not. Both now use the shared PostgreSQL array encoder. The local regression exercises the real HTTP adapter, including count, deterministic draw, reroll and value lookup. The full suite distinguishes the remaining API stages and verifies the actual count/values routes. A new exact-head run is required; no prior run is considered final acceptance.

### Independent review follow-up (historical; superseded by owner policy below)

Prior exact-head 3491088 passed all seven backend domains; the full isolated lane verified 914,089 predictions in 29 batches on each date, 861/861 sampled chained replacements, actual active/drain/replay/filtered endpoints, and publication and reroll races. Timings were single starts (legacy 1057 ms, active Cube 1451 ms, Mixed 1365 ms), seven rerolls (median 1088 ms, max 2181 ms) and eleven picks. These do not establish production latency equivalence. Independent reviewer confirmed synthetic SQL/JS parity on 360 cases.

- B1: both web and native explanatory copy now follows actual recorded rating groups; API methodology does the same. No feature claim for old-only histories.
- H1: ordinary unrestricted starts with a specifically missing completed batch keep the entire legacy version and record a deferred-rating event property. Corruption, calendar errors, filtered starts/counts and saved calibrated rerolls fail closed; no silent per-puzzle substitution. Readiness maintenance completion triggers preparation and the periodic cadence is 30 minutes. A gap can still temporarily disable calibrated filters and rerolls; tokens are retained. Confirm operational recovery and fallback acceptance before activation.
- M1: actual stored SQL/JS parity now runs in CI; the full lane runs permanently for related code changes and scheduled/manual gates. Initial regression floors for the conservative all-set anchor sample are 98% first availability, 95% chained overall and 80% chained per set/environment. These are engineering gates, not difficulty quotas or a universal availability guarantee.
- M2 remains open: comparative latency, query plans and storage cost need measured evidence.
- M3 remains open: drain continues to retain new-version historical reroll support; do not promise cold retirement or hotfix availability until separately resolved.
- M4: rounds 9–10 use stage >1 outside the model's fitted domain. Arithmetic parity and valid predictions are verified; empirical calibration is not. No refit, clamping or dropping eligible picks. Owner must explicitly accept this extrapolation or approve a different treatment before activation.
- L1: numerical geometry mismatch now skips only that candidate, not the entire valid replacement set. Historical scales remain separate; older clients still see the compatible old-group projection, not calibrated labels. The old support-ratio disagreement metric is intentionally a model-support metric rather than a predicted-human metric; review other low findings separately.

New-head checks and independent re-review are required. No production access or activation.

Follow-up implementation: Practice context now uses one consistent SQL read for calendar, snapshot and live set metadata instead of three HTTP round trips. The full isolated CI lane measures six alternating legacy and calibrated starts and pack rerolls per environment, captures actual candidate SQL query plans and relation/index sizes, and reports aggregates. Initial direct disposable-copy storage measurement: 21,435 predictions used 6,832,128 bytes total (2,342,912 heap; 4,448,256 indexes; remaining relation overhead), plus 49,152 batch bytes. This is about 319 bytes/prediction in this small sample, not a measured production retention cost. Active/draining hotfixes now verify exact installed migration identities and guards rather than demanding current prediction batches; an explicit reviewed on request remains the only path to install and fully prepare the schema. Cold retirement after drain remains intentionally refused until saved sessions with reroll rights can be safely reconciled. Final comparative latency, full storage, and revised acceptance tests are still pending.

### Second independent review follow-up (historical; superseded by owner policy below)

- Corrected the consolidated loader's two overescaped numeric regex literals and the candidate-query capture regex. Added a direct fixture for native and raw-text JSON transport with valid and invalid IDs.
- Incorporated main's weekly native recovery migration 0100 without modification. Practice's two unapplied owner-gated migrations now use 0101 and 0102; all release ledger, test and manifest references follow the renamed files.
- Non-difficulty Custom Practice counts and value search no longer depend on rating readiness. Its unchanged random draw receives calibrated receipts afterward if ready; on a missing completed batch the entire new run keeps the recorded legacy rating, with a deferred-rating flag. Explicit difficulty filters still require the calibrated scope; existing calibrated rerolls never switch versions. Added actual isolated API acceptance of these cases, including counts and starts while batches are absent and calibrated non-difficulty starts after preparation. Standard snapshot/filter readiness is still required.
- The existing 30-minute and Custom Practice maintenance-success triggers remain. No claim of immediate rebuild after all admin actions; no new production dispatch or database access. Cold retirement and late-round extrapolation remain owner decisions. Comparative performance still needs exact-head evidence.

### Owner policy decision — December 7, 2026

Supersedes earlier recommendations: extend the frozen model through eligible positions 9–10 without empirical late-position calibration as a release gate. Do not refit or cap the stage feature. Allow an explicit protected on/drain → off transition immediately; unfinished calibrated runs and outstanding reroll rights do not prevent retirement. Completed records are not rewritten; in off mode the API exposes no calibrated rerolls and rejects requests for them. During a rating gap, ordinary Practice and sets-only choices remain available with whole-run versioned legacy ratings if needed. All advanced Custom Practice filters/presets, counts, value suggestions and filtered starts wait for complete environment rating coverage. The set list never depends on the rating cache; the API includes an optional readiness flag and clients hide the advanced controls until ready. No production activation authorized by these decisions.

### Third independent review follow-up — set choice is the priority

Unfiltered starts now treat the entire calibrated assignment as optional, including context loading, calendar validation, drawn-set membership, batch lookup and receipt validation. On any assignment failure the entire existing draw retains legacy difficulty and records practice_rating_deferred. A known serving-revision mismatch retries; the existing revision-locked session INSERT remains the final authority if context loading fails or the revision changes later. This does not relax the ordinary selector, frozen model, Daily calendar checks, V7 grading, authorization, or explicit filtered/reroll semantics. New advanced requests return the updating response when calibrated context or scope is unavailable. Added direct unit cases for missing/invalid calendar, historical calendar change, unexpected set, transport errors, incomplete/corrupt batches and receipts, success, and revision mismatch; the full isolated endpoint suite additionally injects two calendar faults and a transport failure into only the actual calibrated context read and verifies catalog availability, unchanged set-specific draw and deferred telemetry. Standard serving snapshot availability remains a prerequisite for the ordinary selector. Store builds predating filters_ready can still choose sets, but will show old advanced controls and receive the updating error until updated; current web/native hide them. The readiness flag covers Mixed (the picker environment); direct Cube filtered API requests independently enforce their complete environment scope. The prior Android billing check failed resolving the Gradle foojay plugin; this is a dependency-resolution failure, not a confirmed code regression. Final-head CI and benchmarks must complete before approval. No production changes.


## Operational hardening before activation

Dormant implementation #2022 passed exact-head CI and independent review and merged with the persistent mode off. All advanced Custom Practice controls require both the complete calibrated environment and the base filter inventory for every selectable set; ordinary set choice is independent of these caches. Older native versions may still display controls and receive the existing updating message. Unrelated protected releases retain the 35-minute job budget; a reviewed explicit on request allows 120 minutes overall and each separate preparation step is bounded at 40 minutes (39-minute process deadline). Scheduled preparation uses a 32-minute process deadline within its 40-minute job, leaving room for bounded monitoring even if preparation fails. Scheduled production maintenance waits for the deployed runtime mode to match the reviewed setting, so it cannot start first-activation database work. Native PostgreSQL connections have connection/query/statement deadlines and keepalive; all CLI paths share a session advisory lock per database, combining refresh and exact verification, and retry a serving-day boundary at most once. Existing completed batches are reused after interruption. Sanitized batch progress, duration classes, exact-coverage completion, aggregate deferral status and consecutive scheduled-preparation failure status use the existing Actions monitoring path. The provisional monitoring threshold is 10% deferrals in an hour with at least 20 eligible starts; no raw counts or individual records are published. A missing or failed telemetry query cannot change serving behavior; the scheduled workflow reports the failure. Monitoring emits categories rather than public production counts. No production changes or activation authorized by this hardening.

## Set age in whole calendar months (owner decision 2026-12-08)

Practice evaluates the frozen model's set-age input in whole calendar months (30 days per month) instead of exact days. Every set's age therefore changes together on the first of the month, so prediction batches are reused across days within a month instead of being rebuilt every day. Release rank, the current/previous release indicators, coefficients, the training age cap and Daily selection are unchanged; Daily keeps exact day ages. Batches are still rebuilt after a corpus/serving revision change, on a new set release (rank changes), and at each month boundary. Preparation covers today and tomorrow, so those rebuilds happen a day ahead whenever maintenance runs. The owner accepted the resulting approximation (up to about a month of age error, largest for the newest set) on 2026-12-08.
