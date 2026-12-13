# YouTube Shorts — current publisher and retired generic recorder

The original 10-second live-site scrolling-pack Short is retired. The verified public debate-format receipt in [#1135](https://github.com/killjoy00/mtg-ev-analyzer/issues/1135#issuecomment-6471270725) established the cutover. The obsolete scheduled browser recorder and standalone upload entry point have been removed; existing videos, historical receipts and format markers are unchanged.

The active motion publisher runs in [Daily social publishing](../.github/workflows/daily-social-post.yml), driven by the existing independent Pacific morning clock and GitHub schedule fallback. It selects a qualified closed Daily decision, freezes the editorial plan and source puzzle, validates real-card media, and posts once per eligible publication slot. The shared receipt prevents duplicate uploads across the motion and earlier featured-debate formats. It never uses the current open Daily or publishes from PRs.

New slots from December 14, 2026 Pacific use [narrated Shorts V2](YOUTUBE-SHORTS-V2.md). The V2 pause variable restores unvoiced motion for new slots. Existing plans and receipts keep their original format.

The legacy 20-second debate format remains an explicit rollback option when motion publishing is paused. While motion is active, its featured job generates only the cover/copy required by Patreon and Discord; it does not render a redundant question image or video. PR previews and the explicit fallback retain the full media checks.

## Owner operations

- Keep the current channel OAuth credentials in GitHub Actions secrets. The shared transport still exchanges credentials only with Google's token endpoint and checks the resumable-upload host.
- The existing YouTube pause variables remain unchanged. Keep the motion pause separate from the global YouTube pause.
- Verify successful posting from the active motion job's publication result and receipt in #1135; a green job may instead have skipped or found an existing post. A claimed receipt with an uncertain upload requires reconciliation before retry.
- Review current media with the active social preview/artifacts; use a new current-main live dispatch only when authorized and after checking receipts. Never rerun an old upload job or expose OAuth credentials.
- The prior generic format is retained in Git history and the public receipt history, not as active automation. Its historical upload helpers remain for compatibility and tests.

See [featured pick mornings](FEATURED-PICK-MORNINGS.md) and [social owner guide](DAILY-SOCIAL-OWNER-GUIDE.md).
