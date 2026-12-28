# Pack One narrated Shorts V2

The daily motion job selects V2 for new publication slots beginning December 14, 2026 Pacific. It freezes the narrated script and YouTube metadata with the existing closed Daily, before reading any sponsor data. Bluesky retains its original image, question and delayed reply. The local preview command cannot upload.

## Daily pick with Michael

The December 28, 2026 Pacific edition uses `pick-v1`. From December 29, new Michael editions use `pick-v2`. The words and visuals stay the same. The new read gives “Cascade” a full first vowel, puts the emphasis on “pro” in both mentions of PackOne.pro, and leaves a short pause before the card names. Preview the new read with `--pick` and the December 28 read with `--pick-v1`.

The scheduler selects the version when it first saves a publication day. Retries read that saved version, including the original December 25 Michael script when the version field is absent. Give future changes a new script ID and start date. Keep the earlier scripts and pronunciation dictionaries intact.

The opening compares two or three cards using verified effects, printed costs, types or card names. Both the title and the card order stay independent of the result. Show the earlier picks for at least 2.2 seconds, skipping that scene on pick one. Michael asks “What’s your pick?” before naming the cards. Give viewers three seconds with the cards and clock, then start the vote reveal with “On Pack One dot pro.” Show the trophy pick separately and invite viewers to play eight more free.

The renderer uses the same Scryfall printing for each card and its background art. The fan notice stays in the YouTube description. A booked sponsor keeps its on-screen credit. The MP4 must run 15–35 seconds at 1080 by 1920 and 30 fps. The normal YouTube and TikTok checks apply.

## Release and recovery

The scheduled workflow uses the same main revision checks, shared YouTube receipt, and per-channel pause switches. The public receipt binds the frozen content and sponsor revision by digest. Only a YouTube booking adds a credit to the video and description and requires YouTube's paid promotion confirmation. Sponsor details never enter the plan cache. The temporary render directory is removed before artifact collection. Public artifact collection stays off when social sponsorship delivery is enabled.

The live renderer checks the voice model hashes, clip sequence, caption and highlight timing, audio and video length, codec, dimensions, frame count and artifact hashes. A failed render stops before publication. Check the shared job before retrying since a rendering error can also delay the Bluesky question. Use a fresh scheduled attempt on current main with the original cached plan. Never resubmit an uncertain upload or delete a receipt to force a retry.

Set `PACKONE_SHORTS_V2_PAUSED=true` before the next selection to restore the earlier unvoiced motion format for new slots. A slot already frozen keeps its format. To stop an upload for an existing slot use `PACKONE_YOUTUBE_UPLOAD_PAUSED`. Pausing the whole motion publisher separately selects the older debate schedule. See the [owner guide](DAILY-YOUTUBE-SHORT.md).

## TikTok

Starting with the December 24, 2026 Pacific edition, the motion job sends the exact MP4 it uploaded to YouTube to the Pack One TikTok profile through Buffer (`scripts/shorts-v2/tiktok.mjs`, secret `BUFFER_API_KEY`). There is no manual approval. The post carries TikTok's AI-generated label (for narrated Shorts) and its promotional label for our own brand. Earlier Shorts are never backfilled.

TikTok is the last step of the job. A failure turns the run red but cannot affect YouTube, Bluesky, Discord or Patreon. It only runs once YouTube has the edition.

Each edition gets one post. A receipt in #1135 and a scan of the channel's Buffer history must both be clear before a new post is created. Later morning runs finish a saved draft or confirm the link. They never resubmit a post that Buffer has accepted. A post Buffer marks as failed needs a manual look in Buffer. A retry uses the saved copy of the MP4 YouTube received; if that copy is missing, the retry fails.

A YouTube Shorts sponsorship booking also covers TikTok, since both get the same video. The TikTok caption then opens with `Sponsored by [Sponsor]` and the post carries TikTok's paid partnership label as well as our own-brand label. Sponsored MP4s are never saved to public caches, so if a sponsored edition fails before its Buffer draft exists, it needs a manual upload. Admin sponsorship reports count Bluesky and YouTube only; read TikTok results in TikTok or Buffer.

Set `PACKONE_TIKTOK_PAUSED=true` to stop new TikTok posts. The run summary shows the post link and whether TikTok's public lookup confirmed it. If Buffer has not returned the link yet, run the workflow manually with **live** off and **tiktok_check** on; that is read-only.

## Earlier scripts

Use the approved conversational gaming creator voice for all three formats. Lead with a concrete decision. Favor a reversible opinion for a hot take, a close vote for a challenge, or a surprising pick for an upset. First-person lines represent the presenter. Never invent the trophy drafter’s reasoning or call their pick the correct one.

Show the competing cards immediately. List earlier picks before the options, then allow three seconds for the decision. The source feature stays unchanged. Letters come from a stable puzzle and card hash independent of popularity. Refer to the same letters in the question and results.

For Kokoro and Nano scripts, say “On Pack One dot pro” when revealing the vote. The caster and host give the site in the closing line instead, and the vote screen names it. Give the top counts and show all remaining votes, including other cards. Distinguish ties from wins. Reveal the trophy pick, then close with a short invitation to play. Keep analysis before the decision.

Use the [brand guide](../assets/brand/README.md) and [writing guide](PACK-ONE-WRITING-GUIDELINES.md). The light scorecard uses the committed header mark, Barlow Condensed 600 for Pack One, Barlow Condensed 700 for display and Source Sans 3 for reading text. Leave space below and to the right for Shorts controls.

## Local preview

Use Node 22+, Python 3.12, and FFmpeg with libx264 and AAC. From the repository root with a virtual environment active, run

```sh
npm ci
python -m pip install -r scripts/shorts-v2/requirements.txt
node scripts/shorts-v2/preview.mjs feature.json artifacts/shorts-review render --pick
```

Use a fresh output directory with an existing parent. Use an aggregate feature JSON or a motion plan with a feature property. Use plan instead of render to generate only plan.json without Python. A fourth argument can supply saved Scryfall records keyed by exact printing UUID. Otherwise the planner requests only public card IDs. Unverified abilities fall back to printed information. This is a bounded rules engine. It does not interpret arbitrary interactions.

Without a voice flag, rendering uses the af_heart Kokoro voice at 1.12 speed. The first render downloads the pinned ONNX model and voice bank into the local cache. PACK_ONE_VOICE_CACHE can point to a prepopulated directory. Both files are SHA-256 checked. Images come from the source Scryfall printings. Keep all output private during review.

The JSON pronunciation dictionary changes speech only. Keep mana in captions and use manna in narration. The renderer measures every spoken clip separately, aligns caption and vote highlights to those clips, and mixes in the score and sound effects described below. Review plan.json, timeline.json, mix.wav and preview.mp4 together. The original Nano script has a 25-second minimum. Overlong scripts stop the render. A failed directory may contain partial output.

## Audio mix

`scripts/shorts-v2/mixdown.py` builds the stereo mix for both voices. The score and every sound effect are synthesized in code, so there are no samples or licensed tracks to clear. The puzzle ID picks one of three scores, and the same plan always produces the same mix.

- **Voice:** phrases are generated one at a time, so each is cleaned up, lightly compressed and matched for loudness.
- **Score:** a hit opens the hook over a held chord, and the drums drop in when the pack is introduced. They cut to a clock and a rising sound for the decision, return on the vote, hold under the trophy question and resolve on the card name.
- **Phones:** small speakers play almost nothing below 350 Hz. The bass and drums get extra harmonics above that, and the music level is set on what a phone can play.
- **Ducking:** the music drops while the narrator speaks and comes back in the gaps.
- **Loudness:** the finished mix is set to -14 LUFS with peaks under -1.5 dBTP, so AAC encoding doesn't clip. The opening hit starts 40 ms in for the same reason.

`check-audio.mjs` fails if the mix isn't stereo, misses the loudness target, peaks too high, starts on the first sample or goes silent during the countdown. For the host it also measures the pause at a comma and a period. Run it with `--host`, `--caster`, `--nano` or no flag for each voice.

## Original host script

The December 25–27, 2026 Pacific editions use the `am_michael` Kokoro voice. It keeps the caster's opening dares, then offers the cards as a question and asks for the pick before the countdown:

> Is it Command Decision, for creature removal? Or Cleveland Booker, a four-mana creature? What's the pick? Three seconds. Lock it in!

**Punctuation:** Kokoro reports no word timings, so its `sentence_pause` setting does nothing for a short line and the voice can run straight through a comma or period. `audio_track.py` speaks one sentence at a time and sets the pause after each mark itself: 0.2 seconds for a comma, 0.42 for a period or exclamation point and 0.55 for a question mark. A pause the voice already made at a comma is kept and topped up. Initials such as U.S.S. don't end a sentence.

**Length:** three-card picks can run past 35 seconds, so the host speeds up just enough to fit, by up to 20%. With three cards, a long rules line is replaced by the card's cost and type.

Host-only pronunciations live in `pronunciations-host.json`. Preview it by adding `--host` to the preview command. To move new slots back to the caster, set the repository variable `PACKONE_SHORTS_HOST_START` to a future date such as `2099-01-01`. Removing the variable restores the default date.

## Caster voice

The December 24, 2026 Pacific slot uses the `am_liam` Kokoro voice and its own script. Older frozen plans keep their voice and exact wording, so never edit the script or pronunciations of an existing voice. Caster-only pronunciations live in `pronunciations-caster.json`.

The hook is a dare, then the number behind it. It uses the vote but never hints at which card won.

| Vote | Hook |
| --- | --- |
| Top two within 3 votes | "This pick started a fight. 37 votes to 34." |
| Most players missed the trophy pick | "You're about to miss this pick. 72 out of 97 players did." |
| At least half matched it | "You'd better get this one. 75 out of 106 players did." |

"Missed" means the player took a different card from the trophy drafter, not that the pick was wrong. The next line always names the pick: "Pack one, pick seven. Here's the deck so far." The lead-in to the trophy pick is the same whether or not the favorite won, and the card stays off screen until it is named.

If a long script runs past 35 seconds the caster speeds up slightly, and the render fails only if that isn't enough. Preview it by adding `--caster` to the preview command.

To skip the caster as well and use Nano, set both start variables, `PACKONE_SHORTS_HOST_START` and `PACKONE_SHORTS_CASTER_START`, to a future date such as `2099-01-01`. Removing them restores the default dates.

## Acceptance checks

Run the offline planner suite with `node --test tests/shorts-v2*.test.mjs`. For renderer changes, render both two- and three-option inputs, compare frame count with the last exclusive end frame in timeline.json, and check the full video decodes. Review at phone size with sound on and off. Check card names, pronunciation, the conditions on any stated ability, vote totals and the trophy ID. Keep test inputs and MP4s outside source control.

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
