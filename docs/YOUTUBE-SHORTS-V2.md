# Pack One narrated Shorts V2

The daily motion job selects V2 for new publication slots beginning December 14, 2026 Pacific. It freezes the narrated script and YouTube metadata with the existing closed Daily, before reading any sponsor data. Bluesky retains its original image, question and delayed reply. The local preview command cannot upload.

## Release and recovery

The scheduled workflow uses the same main revision checks, shared YouTube receipt, and per-channel pause switches. The public receipt binds the frozen content and sponsor revision by digest. Only a YouTube booking adds a credit to the video and description and requires YouTube's paid promotion confirmation. Sponsor details never enter the plan cache. The temporary render directory is removed before artifact collection. Public artifact collection stays off when social sponsorship delivery is enabled.

The live renderer checks the voice model hashes, clip sequence, caption and highlight timing, audio and video length, codec, dimensions, frame count and artifact hashes. A failed render stops before publication. Check the shared job before retrying since a rendering error can also delay the Bluesky question. Use a fresh scheduled attempt on current main with the original cached plan. Never resubmit an uncertain upload or delete a receipt to force a retry.

Set `PACKONE_SHORTS_V2_PAUSED=true` before the next selection to restore the earlier unvoiced motion format for new slots. A slot already frozen keeps its format. To stop an upload for an existing slot use `PACKONE_YOUTUBE_UPLOAD_PAUSED`. Pausing the whole motion publisher separately selects the older debate schedule. See the [owner guide](DAILY-YOUTUBE-SHORT.md).

## Editorial contract

Use the approved conversational gaming creator voice for all three formats. Lead with a concrete decision. Favor a reversible opinion for a hot take, a close vote for a challenge, or a surprising pick for an upset. First-person lines represent the presenter. Never invent the trophy drafter’s reasoning or call their pick the correct one.

Show the competing cards immediately. List earlier picks before the options, then allow three seconds for the decision. The source feature stays unchanged. Letters come from a stable puzzle and card hash independent of popularity. Refer to the same letters in the question and results.

Say “On Pack One dot pro” when revealing the vote. Give the top counts and show all remaining votes, including other cards. Distinguish ties from wins. Reveal the trophy pick, then close with a short invitation to play. Keep analysis before the decision.

Use the [brand guide](../assets/brand/README.md) and [writing guide](PACK-ONE-WRITING-GUIDELINES.md). The light scorecard uses the committed header mark, Barlow Condensed 600 for Pack One, Barlow Condensed 700 for display and Source Sans 3 for reading text. Leave space below and to the right for Shorts controls.

## Local preview

Use Node 22+, Python 3.12, and FFmpeg with libx264 and AAC. From the repository root with a virtual environment active, run

```sh
python -m pip install -r scripts/shorts-v2/requirements.txt
node scripts/shorts-v2/preview.mjs feature.json artifacts/shorts-review render
```

Use a fresh output directory with an existing parent. Use an aggregate feature JSON or a motion plan with a feature property. Use plan instead of render to generate only plan.json without Python. A fourth argument can supply saved Scryfall records keyed by exact printing UUID. Otherwise the planner requests only public card IDs. Unverified abilities fall back to printed information. This is a bounded rules engine. It does not interpret arbitrary interactions.

Rendering uses the af_heart Kokoro voice at 1.12 speed. The first render downloads the pinned ONNX model and voice bank into the local cache. PACK_ONE_VOICE_CACHE can point to a prepopulated directory. Both files are SHA-256 checked. Images come from the source Scryfall printings. Keep all output private during review.

The JSON pronunciation dictionary changes speech only. Keep mana in captions and use manna in narration. The renderer measures every spoken clip separately, aligns caption and vote highlights to those clips, and mixes a locally synthesized backing track, countdown and reveal sounds. Review plan.json, timeline.json, mix.wav and preview.mp4 together. Target 25–35 seconds at 1080 by 1920, 30 fps. Overlong scripts and text that would require undersized fonts stop the render. A failed directory may contain partial output.

## Acceptance checks

Run the offline planner suite with `node --test tests/shorts-v2.test.mjs`. For renderer changes, render both two- and three-option inputs, compare frame count with the last exclusive end frame in timeline.json, and check the full video decodes. Review at phone size with sound on and off. Check card names, pronunciation, the conditions on any stated ability, vote totals and the trophy ID. Keep test inputs and MP4s outside source control.

## Chatterbox Nano pilot

Nano renders the stock voice locally on CPU without an external speech API,
account, or credits. It speaks short cues separately, trims the ends gently, and
leaves a pause of about 270 ms between cues (400 ms for the choice and trophy
beats). When the read is under 25 seconds, distribute the extra visual hold
after the cards and reveals without slowing speech or extending the choice
window. The three-second decision window, real card art, captions, and vote
highlights still use the rendered timeline. Pronunciation overrides are
speech-only. The pinned Nano weights are 1.94 GB and are cached by exact model
revision; the first run takes longer to install and download.

With a fresh Python 3.12 environment active, preview:

```sh
bash scripts/shorts-v2/install-nano.sh
node scripts/shorts-v2/preview.mjs feature.json artifacts/private-nano render --nano
```

An optional fourth input provides exact-print Scryfall records. Set
`PACK_ONE_NANO_CACHE` to a directory of the verified files to reuse them.
The pilot starts with new Pacific publication slots on December 17, 2026.
Repository variable `PACKONE_SHORTS_NANO_START` can override the start date.
To return newly selected slots to Kokoro, set it to a future date such as
`2099-01-01`, or revert the workflow’s default date. Removing the variable
restores the default start date. Frozen plans keep their original selected voice, pacing, and
digest regardless; use the existing YouTube upload pause if a frozen slot
should not go out. Nothing uploads on PRs or via the preview command.
