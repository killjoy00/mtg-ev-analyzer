# Daily content selection and D24

December 9, 2026

The [expanded independent review](INDEPENDENT-REVIEW.md) supersedes the activation recommendation below. It adds the original D24 control, actual difficulty checks, and scarcity results.

## Decision

Advance the content selector and the D24 version with the seven-day answer safeguard together. Keep the content-only mode as the comparison and fallback for the experiment. The combined trial selects more decisions with independently supported card-strength versus pool-fit choices and serves fewer recently used answer cards than the content-only trial.

1. Screen out trophy picks with raw V7 support at or above 97.5%. Use the shared Easy and Medium Regular boundary and the bounded preferences from the [content replay](README.md). Pack One's existing Split and Hard labels continue to supply those distinct shapes.
2. Start D24 with one valid weighted content draw. Try up to 23 changes, each in the same set, exact pick, and served slot. Require a unique source, retain any existing direct choice evidence, and preserve the initial candidate's content preference or improve it. Retain Easy answer rotation.
3. Evaluate the Daily's findability and conditional miss grade as a whole and across its Medium Regular picks. A documented drafting choice improves the objective by 0.15. The optional seven-day safeguard rejects swapping a fresh answer card for one already seen that week. It does not tighten the original candidate pool.

The reference distributions give equal weight to each represented set and pick group. Each arm uses independent rolling history after starting from the same actual published schedules. Each D24 trial also reports its own initial and final objectives, so the effects of the replacement stage are visible even when the rolling histories diverge.

## Read-only replay

Each arm generated **705 Dailies** across Main, Latest Set, and Powered Cube and matched every requested slot and repeat tier. The current Star Trek inventory contributed 345 Dailies and the preceding Reality Fracture development inventory contributed 360. Across both snapshots the input comprised 59 prediction batches and **749,983** in-scope candidate rows. The preceding development inventory was a different calendar/cache build from the original December 8 published schedules. The current inventory reproduced all 24 published December 9 source-and-pick identities.

| Measure across both snapshots | Content only | Content with D24 and seven-day safeguard |
| --- | ---: | ---: |
| Documented strength-versus-fit picks | 191 | 409 |
| Previously used answer cards within seven days | 1,250 | 796 |
| Predicted Easy/Medium inversions within the Daily | 0 | 0 |
| Draw pools with fewer than five candidates | 285 | 279 |
| Average difficulty-balance loss | 0.422 | 0.088 |
| Slates with a slot fallback, repeat relaxation, or failure | 0 | 0 |

The seven-day guard mattered. The version without it produced 1,280 repeated answer-card exposures, while the guarded version produced 796. The underlying source-draft and exact decision rules also applied to both modes. At most 24 slates were evaluated per Daily, including the initial draw. Average expected grade moved by less than one-quarter point in every environment and snapshot.

The increase in documented decisions measures a specific detectable drafting situation. It is evidence that this version changes the kind of puzzle selected. Rules-linked synergy and fixing are still outside this detector. Main remained the thinnest environment, particularly at a few older-set pick positions. Latest's count of distinct answer cards moved from 197 to 190 in one snapshot and from 174 to 179 in the other.

## Implementation and remaining acceptance

The [content policy](../../worker/player-daily-content.mjs), [slate selector](../../worker/player-daily-slate.mjs), and [D24 optimizer](../../worker/player-daily-optimize.mjs) share the same implementation with the replay. The native audit independently checks selected candidate identities and scores with the production selector's eligibility SQL. The experiment runs offline or in explicitly read-only database transactions.

The native audit rechecked 716 distinct candidate-and-environment pairs from the first seven dates of each snapshot across content-only and both D24 variants. All matched eligibility, difficulty assignment, and cached prediction values.

To rerun the comparison, prepare the exports in [README.md](README.md), then run

```sh
node research/daily-content-replay/replay.mjs /path/to/private-export 23 5 2026-12-09 current,content-first,content-d24-balance,content-d24,content-d24-variety
node --test tests/player-daily-content-optimizer.test.mjs research/daily-content-replay/replay.test.mjs
```

The database audit command takes a private export directory, its starting day, and the number of dates. It reads `DATABASE_URL`, explicitly opens a read-only transaction, and emits only aggregate checks.

```sh
node research/daily-content-replay/native-audit.mjs /path/to/private-export 2026-12-09 7
```

Before activation, connect the content features and bounded replacement prefetch to the scheduled selector in development, measure native worker latency, and verify the publication and rollback path under the versioned policy. This branch contains the independent selection engine and native eligibility audit.
