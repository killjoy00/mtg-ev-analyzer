# Store refresh: first review (2026-12-12)

Owner gate: **no Apple or Google listing edits, screenshot uploads, review submissions, binary releases, or track/rollout changes before explicit approval of the actual side-by-side review.** Do not route this candidate into any active metadata/upload request. The final record must identify the exact editable destination, artifact checksums, reviewed store state, and owner approval. Preserve subscription-review assets and app icon.

## Baseline and evidence

- [18 approved phone/iPad assets](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/45271594432)
- [12 approved Android tablet assets](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/45416449303)
- [Current feature graphic](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/45289128675): retain.
- [First native proof](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/49018542181): not approved. iPad card placeholders, missing earlier picks on iPhone, clipped Android pack, old practice menu, leaderboard/result fixture insufficient, synthetic trophy deck is not a true original deck, stale stats fixture. Current Apple public gallery still needs complete independent readback; published baseline is the last verified upload.

## Review-only work

Candidate metadata and seven-slot inventory: `.github/pack-one-store-refresh-candidate-en-US.json`. Validate with `node .github/scripts/validate-store-refresh-candidate.mjs`. Neither file is read by upload workflows. The existing fixture-only native acceptance route can now navigate to the actual Custom Practice screen with scenario elite. Use `acceptance:elite:custom-practice` on iOS and `packone://native-acceptance?scenario=elite&destination=custom-practice` on Android in the next isolated native capture. Capture populated Stats with the existing member career destination after updating its review fixture.

Follow existing screenshot workflow; never fabricate cards, stats, score or app UI. Do not modify gameplay or entitlements. Pin source and all output hashes. Verify all seven scenes on each of the five device targets (35 images), artwork and card names, real Earlier Picks, current V7 reveal, actual corresponding result/leaderboard position, valid source-attributed trophy deck, current Elite filters, and consistent stats. Verify dimensions against platform rules and current accepted asset sizes, inspect every full-resolution image and thumbnail; reject missing art or clipped text even when CI passes. Keep first proof images distinct from final upload artifacts.

Coordinate with the ongoing native capture/release lane (#2140/#2151): do not duplicate its latest capture request or change runtime/shared Daily logic. Coordinate separately with social preview work; no sharing/preview/icon/ads/sponsorship changes here. The existing metadata uploader hardcodes Apple 1.5; never reuse that destination on current live 1.7. Read-only store state and exact eligible release diff must be verified before adapting the protected uploader; no destination guessed.

## Owner visual rejection — December 12

The owner rejected the first after-images as substantially worse than the published gallery. They are **rejected**, not pending approval, and must never be used as upload candidates. Keep the existing published assets unchanged.

The November 23 approved gallery is the minimum visual quality bar. The generic five-image simulator compositor is a QA evidence generator, not the finished store artwork template. Restore the established P¹ mark, Barlow Condensed headline, Source Sans 3 support line, fine rule, sequence marker, restrained shadow/frame and tightly used canvas from the approved campaign. Use canonical repo assets, not host fonts or approximate logos. No decorative card art outside the actual native UI. Keep one concise benefit per image. Prefer existing stronger screenshot over replacement solely for recency; do not relabel old app pixels as a new feature.

Capture quality first, then marketing composition. The opening must show complete readable cards and earlier picks from a genuinely interesting source pack; reject a scroll that hides context or cuts meaningful card art. Reveal must show complete genuine card artwork and all relevant comparison labels. Daily home and leaderboard should use a representative populated native state, with no clipped bottom actions or large unnecessary blank areas. Tablet captures must use tablet-native content and proportionate framing, never a stretched phone image. The deck, Custom Practice and stats shots must be new, genuine captures rather than the old Practice menu, test-only deck, stale season or placeholders.

Prepare a small review of the first two polished marketing images at full store resolution and thumbnail scale before committing to a full seven-image gallery design. Use real native captures only, no simulated screens. Compare against the exact current assets at equal displayed size; assess readable card art/names, visual hierarchy, content coverage, consistency and game-first appeal. Do not show raw acceptance captures as proposed marketing artwork. A passing workflow is necessary but not sufficient. No store mutation before the owner approves the actual final side-by-side set. Await the separate main native acceptance run 49027412399 for fresh base evidence; no duplicate build request or interference with the release lane.
