# Pack One Patreon Publisher for Windows

## Fresh draft-review release

The December 2026 full Windows release supersedes every earlier helper and
compact overlay. It prepares complete Patreon drafts for the owner, never
submits them publicly, and sends one review email after saved-draft verification.

1. Close all previous Pack One publisher windows. Download the reviewed
   full **PackOnePatreonPublisher.zip** from Pack One Admin > Patreon after the
   matching guarded backend release. Extract into a **new** folder.
2. Open PackOnePatreonPublisher.exe. Generate a new owner pairing code in Admin,
   acknowledge the publication notice, and paste the code in the new app.
3. Click **Connect Patreon** and sign in to the Pack One creator account.
4. Enable draft review in Admin after confirming the old publishers are stopped.
   With scheduled drafts paused, use **Test editor (draft only)** and delete the
   synthetic test draft in Patreon after verifying it.
5. Click **Enable scheduled drafts**. The app checks the connection and the
   draft-only policy. It starts at Windows sign-in; keep the PC and app running.
   **Review drafts** opens the owner review dashboard. **Pause** stops scheduled
   checks. **Check now** checks normal scheduled eligibility without forcing or
   backdating any edition.

The redesigned app uses a fresh user-scoped DPAPI pairing file and creator
browser profile at %LOCALAPPDATA%/PackOnePublisher. It does not import old
pairing or creator cookies. It does retain the two shared older process locks,
retire old autorun registrations, and preserve old edition journals, consent
and server publication receipts. The new generation is intentionally
incompatible with old compact overlays. No bridge executable, PostyBirb,
database login, Patreon OAuth token, second application, or public CI
credential is needed on Windows. Generating a new pairing invalidates the
previous device code; it does not reset any publication receipt.

## Schedule (Central)

| Article | Due |
| --- | --- |
| Pack One Weekly | Monday, noon |
| Pick of the Week | Wednesday, 9 AM; Thursday fallback |
| Midseason Set Guide | 25 days after actual season start, noon; exact guide evidence approval required |
| Season Results & Awards | First day of the successor season, noon |

The December 9 Pick was canceled, including its Thursday fallback. December
16 is the first future native-only Pick. Lab is retired. Do not backfill
past-season or missed editions by changing dates.

## Draft and email receipts

The original stable edition claim and identity admission precede transfer
of named content. The exact numeric draft identity is registered before
inserting text. The editor verifies the creator, autosave, title, body,
links, loaded image order and dimensions by reopening that same draft. Alt text is not required. Draft-only
mode never advances to Preview or Publish. Incomplete or ambiguous attempts
stay reserved. Do not create another draft for the same edition. Inspect
the existing draft in the owner dashboard; no uncertain submission retry
is automatic. Name eligibility can change; recheck before manually publishing.
A saved draft is not a failed public post. A bounded read-only campaign
lookup observes only registered numeric IDs, including owner-edited titles
or content. Confirmed public identity is marked Published by owner, not
original-manifest verified. Original hashes and admitted-name removal
evidence are retained; new copy is not inferred from owner edits. Missing
or unpublished IDs never authorize replacement. Historical unregistered
attempts remain reserved for separate reviewed reconciliation.

A durable ledger records the ready draft, and one notification to the
verified paired owner's email address. Identical bounded provider-idempotent
retries may recover an interrupted email send; changed destination or old
ambiguous sends require review. No named article copy, address or private
provider identity is logged. The app distinguishes all four article statuses,
draft readiness, and email status. Email acceptance is not proof of inbox
delivery, and saved draft verification is not public publication.

## Build and acceptance

The only current installer is the main-only
patreon-publisher-windows-<revision> release titled
"Pack One Patreon Publisher for Windows | Remote presentation v1", with
PackOnePatreonPublisher.zip and PublisherSHA256.txt.
The packaged manifest declares draft-review-v1 and presentationVersion 1. Older draft-review-only packages are intentionally excluded from the current Admin download. The full build includes locked
Node and Chromium, real native editor regressions, packaged DPAPI/runtime and
Tk layout self-tests, and verifies the bridge is absent. The separate editor
workflow retains the native protocol and browser regression gate; it does not
publish an incompatible compact overlay. Old bridge/overlay source and
historical releases remain for historical regression and audit, not current
installation.

Authenticated Patreon editor acceptance and actual notification delivery
must still be verified on the owner's fresh Windows installation. No CI
article or real test email is sent. The synthetic diagnostic resumes its own
exact draft from the fresh local checkpoint and records only sanitized
structural diagnostics; it cannot resume a production receipt. Use **Copy status**
for a safe status summary. Historical rollout details remain in Git history,
PACK-ONE-WEEKLY.md and PACK-ONE-SEASON-PATREON.md; this runbook supersedes any
legacy bridge, automatic-publication or compact-upgrade instructions there.

## Centrally maintained article presentation

The reviewed backend supplies a fresh version-1 presentation with every due
edition: native text blocks, fixed link/attachment kinds, and a static panel
layout for Weekly, Season Results and the approved Midseason Guide. The Pick
uses its existing immutable, centrally generated caption and hashed cover.
The exact presentation digest is included in the short-lived encrypted
snapshot ticket and must match the claim. The stable edition, approval, name
admission, draft registration, saved-content verification and email ledger are
unchanged. An already prepared or reserved edition is never replaced because
a newer template was deployed. No local source-code updater or downloaded JS
is used. Panel HTML is rasterized in a separate script-disabled browser with
CSP and the existing Scryfall image allowlist; the creator editor receives
only validated native blocks and image bytes. No new external credentials.

For ordinary copy, headings, section text, table columns, chart and graphic
styling, change the backend presentation modules, test synthetic articles and
release the reviewed backend through the existing protected path. The installed
client consumes the next compatible layout automatically. Pick changes use
the existing reviewed feed generation before the edition is frozen. Scheduling
and editorial eligibility continue to be server-controlled; no automatic
backfill or changed duplicate keys. The installed base fonts/brand assets,
native editor integration, supported link/attachment types and protocol version
remain part of the client contract. Remote image slots use bounded, unique,
selector/filename-safe IDs rather than a compiled list. Reordering or replacing
panels within a format's receipt constraints is supported. The client can render
four to ten panels (one frozen cover for Pick); the existing database still
requires four for Season Results and four or five for Midseason Guide. A reviewed
backend schema change is needed before changing those counts, but not a new
Windows client within its existing limits. Existing legacy receipts retain their
strict slot rules. New capabilities outside that contract or
provider UI changes may still need a reviewed client update. An incompatible
or unavailable layout fails closed, rather than using stale local templates.
This is not an unrestricted remote software-update mechanism.


## Editorial operations in Admin

After the guarded 0110 backend release, the Patreon page includes the next
two Weekly and Pick editions, Thursday fallback, the active season's actual
midseason date, and season results awaiting a persisted successor. Unknown
season-close dates are not forecasts. Upcoming dates use Central Time.
Pause a format to stop new reservations; resume only applies to future
dates. Skip permanently cancels the selected stable edition, including
Thursday fallback, and cannot cancel an already-reserved receipt. Existing
reservations remain intact and may finish; no catch-up or receipt reset.

The dashboard distinguishes preliminary guide approval, a reserved or
incomplete draft, a verified saved draft, an owner-published post and
notification status. The guide-approval email is separate from the eventual
Patreon draft-ready email, is bound to the frozen evidence and uses the
same bounded provider-idempotent retry policy. It is sent on the existing
paired publisher notification check; no new Windows program is required.

For an incomplete registered draft, pause the local publisher, refresh
current name permissions, and use Review incomplete draft to record manual
recovery of that exact draft. Open the existing draft in Patreon and inspect
or manually complete it. This does not mark the draft ready, grant automatic
publication, send a new email, or allow a second draft. If no ID is registered,
inspect the creator library and request separate operator reconciliation;
never create a replacement. Check public status independently observes the
exact registered Patreon ID and records owner publication, not original
manifest verification. An absent ID is not evidence of safe replacement.
The installed Windows Remote presentation v1 client is unchanged.

### Same-day Weekly recovery before draft creation

If the current Monday Weekly stopped specifically at Create/Post navigation,
no exact draft was registered, and the old ticket has expired, Admin can
offer **Retry this Weekly** once. First close the Windows publisher, verify
the corrected editor with the paused synthetic test, remove only that test
draft, and inspect the creator library for any draft, scheduled article or
public post for the failed Weekly. Confirm all three in Admin. The server
requires the same normal Monday window, active draft-only policy, current
schedule, complete official post absence check, no registered draft or
legacy replacement, and intact name/deletion evidence. It atomically archives
the original failed receipt before releasing only that reservation. Resume
the corrected publisher and use **Check now**. The normal claim, fresh name
admission, exact-ID registration, saved-draft verification and review email
still apply. There is no second retry or backfill, and no automatic Publish.
Other failed stages and registered drafts retain their original recovery rules.
