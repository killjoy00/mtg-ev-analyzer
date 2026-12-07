# Practice player-calibrated difficulty (#2018) — implementation foundation

Status: **draft, not activated, not release-ready**.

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
combined Medium includes both subtypes. Inventory aggregates by set, environment
and position must be checked before finalizing this mapping; no quota tuning.

Reroll distance is the maximum of absolute trophy and score differences
normalized by .10 and .08, respectively, to each of the current and original
anchors. Match the same public band. No late Easy restriction in this helper.
Tolerances are initial engineering choices, not measured availability results.
Pack/set/pick/source/custom predicates and token consumption still need to be
wired and tested by the existing serving paths.

## Remaining integration gates

- Use existing serving inventory, retain legacy snapshots and Daily version;
  store Practice ratings separately, including environment, model identity,
  serving date, calendar and snapshot/revision. Atomically verify complete
  coverage before readiness. Avoid per-request inference.
- Integrate ordinary and filtered Practice selection, coherent counts and
  sampling, new-version rerolls and persistent session anchors, old-session
  behavior and historical/version-separated analytics.
- Audit Custom Practice stats isolation and client parity.
- Add owner-gated migration under a dedicated release path; integrate the
  persistent dormant setting into CI, protected and manual release workflows,
  runtime health and maintenance. Do not change Daily release settings.
- Complete full inventory, availability, performance, old-schema/dormant/new
  schema/rollback and concurrent publication tests on approved disposable
  infrastructure; verify exact Daily/V7 regression and CI on final head.
- Merge only after repository acceptance. Separate owner authorization is
  required for production migrations, rating generation, deployment and activation.

The release-control primitives in this foundation are not yet wired into live
workflows. No production action is authorized by this draft.
