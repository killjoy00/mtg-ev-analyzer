# Flashback Draft Daily · issue 1808

A fourth, free Daily on the dates in the Flashback calendar. The site and app show
it only on those days.

## Calendar

The calendar is in `public.pack1_flashback_events` and is managed in Admin under
**Flashback Drafts** (`/admin/?area=flashback`). Every administrator can view it;
only the Owner can add, edit or delete an event. Each change is recorded in
`public.pack1_flashback_event_changes`. Nothing fetches or reconciles Arena's
calendar.

Migration 0114 seeds the owner-approved January 2027 dates, taken from the
[Wizards event calendar](https://magic.wizards.com/en/news/mtg-arena/star-trek-event-schedule):

| Pacific game days | Player-facing name |
|---|---|
| Jan 5–11, 2027 | Flashback Draft: Avatar |
| Jan 12–18 | Flashback Draft: Duskmourn |
| Jan 19–25 | Flashback Draft: The Lost Caverns of Ixalan |
| Jan 26–Feb 1 | Flashback Draft: Final Fantasy |

Rules the server and database enforce:

- One event per day: date ranges can't overlap.
- An event runs 1 to 28 days, start and end inclusive.
- A new event starts after today (Pacific), because today's Dailies are already
  generated. The set must be Live and able to fill all eight picks on its first day.
- Once an event starts, only its end date can change, to today or later. It can't
  be deleted. An ended event is locked.
- Edits carry the revision the Owner opened, so a stale page can't overwrite a newer
  change.
- Servers cache the calendar for up to a minute.

The Admin page shows, for each started event, how many of its days so far have a
generated Daily. Fewer than expected means the Daily job needs checking.

If the calendar can't be read, the three standing Dailies still generate and the
Flashback Draft is reported as failed for that day.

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

Run `node scripts/audit-flashback-archives.mjs [set ids]` (default `tla dsk lci fin`) to reproduce the checked-in v6
archive check. Avatar has 59 Premier trophy drafts with no P1P1 decisions and
complete P1P2 to P1P9. Duskmourn has 61, The Lost Caverns of Ixalan 59 and Final
Fantasy 65, each with P1P1 to P1P9. Production v7 coverage is checked separately.
