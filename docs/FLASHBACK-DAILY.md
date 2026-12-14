# Flashback Daily · issue 1808

Internal preview only. No public route, schedule writes, results, ranked environment,
entitlement change or release. The fourth Daily is free during a matching Flashback
Premier Draft. Keep it separate from season, streaks and all three ranked Dailies.

## Calendar

The [Wizards calendar](https://www.magic.wizards.com/en/news/mtg-arena/star-trek-event-schedule)
lists dates only. Preview uses inclusive Pacific game days and hides even the next
event before January 5, 2027. Confirm Arena entry hours before enabling play.
Do not assume that midnight Pacific is an Arena opening time.

On the default branch the read-only calendar workflow checks the release page daily
and retains a successful comparison for seven days. It cannot approve new formats.
A failed fetch, ambiguous section, unknown variant, missing event or changed range
leaves the last reviewed manifest intact. Inspect the failed run, compare the current
weekly Arena announcement and release calendar, and review any correction in Git.
Update the manifest version and fixtures together. Do not advance checkedAt on
failure. The parser is specific to this fall/winter calendar and needs review for
the next release. The preview rejects checks older than 48 hours.

## Historical inventory

Run `node scripts/audit-flashback-archives.mjs` to reproduce the v6 archive check.
Avatar has 59 Premier trophy drafts starting at pick two. Duskmourn has 61,
The Lost Caverns of Ixalan 59 and Final Fantasy 65, all starting at pick one.
The selector checks live band coverage independently and uses two different
second picks when first picks are unavailable.

## Before activation

- Connect the last successful check and weekly announcement reconciliation to
  trusted server state. Confirm exact boundaries and card pool for each event.
- Read live v7 registry and health evidence, validate the matching snapshot and
  simulate all days against the production selector. Never substitute another set.
- Persist one immutable puzzle list per set and Pacific day with isolated attempts
  and results. A calendar correction must never replace a published list.
- Add admin diagnostics and review the fourth tile on desktop and mobile web,
  signed in and anonymous. Obtain preview approval before release. Native support
  and promotional posts follow separately.
