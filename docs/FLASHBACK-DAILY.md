# Flashback Draft Daily · issue 1808

A fourth, free Daily during Arena's January 2027 Flashback Premier Drafts. Not yet
served: generation, results, web and native display follow in later changes.

## Dates

Fixed, owner-approved dates in `data/flashback-calendar.json`, taken from the
[Wizards event calendar](https://magic.wizards.com/en/news/mtg-arena/star-trek-event-schedule).
Nothing fetches or reconciles the calendar. To change a date, edit the file in a
reviewed pull request.

| Pacific game days | Player-facing name |
|---|---|
| Jan 5–11, 2027 | Flashback Draft: Avatar |
| Jan 12–18 | Flashback Draft: Duskmourn |
| Jan 19–25 | Flashback Draft: The Lost Caverns of Ixalan |
| Jan 26–Feb 1 | Flashback Draft: Final Fantasy |

Days use the same Pacific boundary as every other Daily, so the Flashback Draft is
generated with the other Dailies on its first day. Arena's own start hour is not used.

## Selection

- Only the scheduled set, and only while it is Live in the current corpus. Never a
  substitute set.
- Eight picks with the Daily grade gates and repeat exclusion.
- A set with qualified P1P1 coverage runs P1P1 to P1P8. A set without it (Avatar)
  runs P1P2 to P1P9, one pick per round, as the Powered Cube Daily does.

## Results

- Counts toward the Daily streak, which already counts any completed Daily date.
- Kept out of seasons and leaderboards.

## Historical inventory

Run `node scripts/audit-flashback-archives.mjs` to reproduce the checked-in v6
archive check. Avatar has 59 Premier trophy drafts with no P1P1 decisions and
complete P1P2 to P1P9. Duskmourn has 61, The Lost Caverns of Ixalan 59 and Final
Fantasy 65, each with P1P1 to P1P9. Production v7 coverage is checked separately.
