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
