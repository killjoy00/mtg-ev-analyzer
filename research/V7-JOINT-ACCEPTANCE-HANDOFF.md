# Issue 1863: single-read acceptance integration

## Pinning and scope

The immutable J2-s1 development metrics file is being checked in run
46332423142 (head 499c91dec4ea585dafe691f5b90c12b5fbd1807e; file commit
d124aaf613244fd956262075b38d1ae1ff304ac7). The prepare job printed file SHA-256
b27a571495e6a24111443ecc733b700548deeb62b4ee380fd7f4a6051777fa5d.
This is a **candidate pin**, not a certificate until the independent
artifact audit passes. Certificate run 46341284510 posts the immutable
commit and digest to #1863 only after exact checks. It never changes the
owner config or opens validation.

The acceptance scorer is separate and **recipe-parameterized**. It reads
the recipe name, parameters, temperatures and both Map B taus from the
supplied frozen configuration. It imports the recipe-independent helpers
from the pinned metrics file; it does not invoke the J2-s1-specific
certification CLI/entrypoint. A later recipe requires its own authenticated
development evidence and freeze, not editing the acceptance engine's
thresholds or constants.

## Inputs to the one-read coordinator

For each format, use the exact same already-prepared Premier and Traditional
cohorts (and outcome labels) that the frozen combined pipeline consumes.
Do not run a second validation preparation to make an acceptance report.

* J's model --final output folder: final.json, draft-losses.npz,
  validation-probabilities-J.npz, fitted-parameters.npz. The acceptance
  adapter authenticates the configuration, grid losses, strong counts,
  chosen/card order, exact v6 export representation, and validates phase=2
  rows only; phase=3 production-shadow rows are excluded and counted.
* Existing combined.py report.json and bank.json.gz, plus exact raw
  predictions for both cohorts from its in-memory same-read hook. The
  historical aggregate losses alone are not enough to apply a frozen
  retrofit temperature, and anonymous profile banks alone are not enough
  to authenticate a raw probability join. No raw prediction or original
  draft/card identifiers are emitted in the acceptance sidecar.
* Frozen retrofit temperature manifest: JSON
  {phase:"development", validation_opened:false, frozen:true,
   combined_config_sha256:..., arms:{refit:{strict:...,legacy:...,
   "powered-cube":...}, "on-contrast":{...}, ...}} with every combined.ARMS
  member, pinned by SHA-256. The scorer refuses missing temperatures or a
  different combined config; never estimates them from validation labels.
* Traditional: raw Premier-model predictions for the already-prepared
  Traditional strong/ordinary records, keyed by (source,pick), values
  (candidate tuple, chosen index, probability tuple). Supply the digest of
  the exact J fitted-parameters.npz used to predict them. No Traditional
  model fitting. The J final export currently contains Premier and shadow
  rows, not Traditional; the predictor must supply these extra same-read
  probabilities. Measured archive counts must agree exactly with combined's
  Traditional report. Unavailable archives remain explicit.
* Cold-start report-only: shared-terms-and-priors-only predictions on the
  same prepared Premier rows, excluding the tested format from training.
  Supply excluded_set, shared_terms_and_priors_only:true, phase,
  training_sha256 and predictions in the same row-key format. These are
  not present in the default final output and must be provided by the
  cold-start producer. Missing cold-start is reported, never a gate.

Bind the callback with:

```python
from pool_aware_v7_joint_acceptance import make_capture
hook = make_capture(
    config_path=joint_config, joint_folder=joint_output,
    retrofit_temperature_file=frozen_retrofit_temperatures,
    retrofit_temperature_sha256=temperature_digest,
    output=acceptance_dir / "acceptance-input.json",
    traditional_predictions=trad_predictions,
    traditional_model_sha256=joint_parameter_digest,
    lofo=lofo_input,
)
combined.measure_stage(
    sid, prior_folder, fits_folder, registry_folder, reviewed_folder,
    weights_path, snapshot_path, combined_output,
    prepared=(elite, ordinary, metadata, provenance, outcomes,
              traditional_archive, traditional_elite, traditional_ordinary),
    acceptance_capture=hook,
)
```

This optional combined.py hook rejects acceptance_capture without
externally supplied prepared cohorts, captures all seven existing arms
without changing their calculations, and consumes the existing report/bank
once written. Fit and measurement must use the same combined.py version;
its existing code digest guard is retained. These changes live only on
research/v7-joint-metrics, not the shared model branch.

After the predeclared combined decision_stage (including its required
read-only shadow), use its provenance-bearing decision.json:

```sh
python scripts/pool_aware_v7_joint_acceptance.py \
  --config research/POOL-AWARE-V7-JOINT-CONFIG.json \
  --input artifacts/acceptance --decision artifacts/retrofit/decision.json \
  --output artifacts/joint/decision.json
```

The artifact-only scorer requires all 31 format sidecars, matches the
combined config and frozen temperature digests, selects the comparator
using the combined decision's existing layer-on / layer-off / refit order,
and emits one JSON and Markdown decision table. It does not refit, scan
archives, contact a DB, or authorize release.

## Decision semantics

Regular gates: both Strict and Legacy separately, excluding selectable-only
sets from pooled acceptance; condition 1 J-v6 tempered loss upper < 0;
2 J-selected retrofit tempered loss upper < 0; 3 paired eight-pick AUC
lower >= -0.002; 4 paired within-skill r lower >= -0.001; 5 reviewed lexical
top-1 lower >= -0.01; 6 native production v6 severe-tail difference <= 0.01;
7a/7b repeat 5/6 on matched available Traditional in each scope. No
Traditional coverage in a required scope blocks a result. Per-format
Traditional coverage and values are also retained. Cube applies only 1,5,6
and its own selected fallback. Missing evidence is BLOCKED, never a pass.
J grades use tempered probabilities and the frozen Map B tau for regular
(including selectable-only) or Cube. Retrofit grades retain their reviewed
production linear grade; temperatures apply to predictive log loss only.
Map A is comparison only. Top-1 uses the exact reviewed lexical tie rule,
while the producer's own any-tied-leader (historical round 3) or fractional
(current final) top-1 is independently reconciled; future producers can
declare top1_tie_rule explicitly.

Loss/top-1: 400 shared reviewed source-draft bootstrap draws per format,
then pooled. Profile AUC: one joint simulation on the identical anonymous
source/cell bank, 400 paired resamples; no subtraction of independent
intervals. Outcome: reviewed strata and paired Fisher-z draws, common native
v6 anchor, exact native v6 controls. Native v6 export representation
division/softmax is authenticated exactly; independently summed floating
point log-loss arithmetic is checked within stated numerical tolerance,
not claimed bit-identical across summation methods.

Reported only: per-format loss/top1/tail/profile AUC/outcome, cold-start
metrics, reviewed commitment-cell O/E with [0.85,1.15] report flag, and
chosen/all/alternative score movement histograms. No gate consumes these
diagnostics. v6 raw/tempered, J, selected retrofit, and refit predictive
summaries appear separately.

## Development-only dry run

The same capture and decision engine accepts --dry-run, authenticates
development.json and holdout-probabilities-<recipe>.npz, requires audited
baseline/residual parser eligibility and outcome IDs confined to the
residual holdout, rejects final.json and phase=2/3 exports, and runs with
archive-read sentinels around the shared scorer. The score job downloads
only aggregate sidecars/config and has no archive credentials. The smoke
test uses J2 as a clearly labelled wiring proxy for the retrofit, because
the actual combined config remains draft and its final outputs/temperatures
do not exist. It cannot make a model-of-record decision; missing Traditional
and LOFO are explicit. Synthetic tests cover the condition 7 boundaries
and the predeclared independent Cube fallback. Actual development dry-run
workflow samples DFT, HBG, WOE, MOM and Cube across all three source runs.

No validation or assessment read is authorized by this handoff.
