# Admin and Owner operations

Updated 2026-10-08 for the deployed Admin API v5 release and security hardening in [PR #1111](https://github.com/killjoy00/mtg-ev-analyzer/pull/1111). See [CURRENT-STATE](CURRENT-STATE.md) for exact release and acceptance evidence and [Owner bootstrap](ADMIN-OWNER-BOOTSTRAP.md) for the separately approved one-time activation.

## Roles, sign-in, and access

- Sign in to [Pack One administration](https://packone.pro/admin/) with an ordinary Pack One account. Successful sign-in **does not** grant Admin privileges; the backend checks the current Auth UUID's membership in `pack1_admins`. There is no setup-code or separate Admin self-registration flow.
- **Owner** is a unique, operator-bootstrapped membership. The Owner has normal Admin functions and sole authority to create/revoke Admin invitations and revoke Admin memberships. The Team console is [`/admin/?area=team`](https://packone.pro/admin/?area=team).
- **Admin** can use permitted regular Admin capabilities, but cannot manage Admin membership or delete **another** current Admin account, even by setting `acknowledgeAdmin=true`. Do not mistake ordinary Admin membership for Owner authorization.

## Invite an administrator (Owner only)

1. Open the **Team** area, review the member/invitation list, and enter the intended recipient's verified Pack One account email. Confirm the address out of band before creating anything.
2. Select **Create invitation**. The one-time bearer link appears **once**; copy it and share privately with the intended recipient. Pack One does **not** send an invitation email automatically. The token is stored server-side only as a hash, the link expires after **72 hours**, and revoked, expired or already-used links are not reusable. Avoid pasting links into issues, source code, shared logs or public messages.
3. The recipient opens the link and signs in to their **own verified account**. The page shows the current signed-in email and **Accept admin invitation**, **Cancel**, and **Switch account**. **Opening/reloading the link or signing in does not accept it.** The recipient must intentionally select **Accept admin invitation**.
4. **Cancel** abandons the pending invitation in that browser. **Switch account** signs out and preserves the pending invitation for an intentional attempt with the correct account. The backend verifies the signed-in Auth UUID's verified email matches the invited address before granting the **Admin** role; it never grants Owner.
5. Refresh the Team area to confirm the resulting membership and access-audit event. To cancel an outstanding pending invitation, use **Revoke**. Once accepted, remove access through **Revoke access** on the Admin member instead of trying to revoke the used invitation.

## Revocation versus permanent account deletion

- **Revoke access** removes the person's Admin membership and future privileged access; it is **not** the same as deleting the person's underlying Pack One account. Use this for ordinary access removal.
- Admin Users includes a separate, **destructive** account deletion lifecycle. An ordinary Admin may initiate deletion of eligible **non-Admin** accounts under the existing authenticated, CSRF/Origin-protected confirmation contract; normal Admins cannot initiate **or resume** deletion of another currently registered Admin.
- Deleting another Admin account requires a current **Owner** actor, explicit literal `DELETE` confirmation **and** the additional Admin-target acknowledgment. Neither `acknowledgeAdmin=true` nor manipulating the client can substitute for the Owner check. Migration `0058_owner_guard_admin_deletion.sql` checks the target/actor under the atomic initializer's per-user lock and guards direct deletion-tombstone writes.
- The **Owner account is protected** by the database guard against both Admin-initiated and self-service deletion until a separately approved ownership-transfer process is completed. Eligible **non-Owner** self-service deletion follows its own authenticated/verified process; the Admin Users page never allows an actor to delete themselves. An ownership transfer is a separate, explicitly approved operator task, not an Admin/Owner UI shortcut.

## Sponsorship management (Owner only)

The [Sponsorships page](https://packone.pro/admin/?area=sponsorships) is
available only to the Owner when management is enabled. Normal Admin access
does not grant campaign access. The November 30 release installed management
without public delivery. A draft is not an advertiser agreement, payment or
activation. See [acceptance](SPONSORSHIP-DEVELOPMENT-ACCEPTANCE.md#verified-deployment-record)
and the [placement contract](SPONSORSHIP-PLACEMENTS.md).

For sponsor-ready site screenshots, share the artwork privately in ChatGPT and
ask for Pack One sponsor screenshots. The agent captures the review bundle
with sample data. Use the Sponsorships page to review draft creative and
manage campaign records. See the [screenshot review process](SPONSORSHIP-PLACEMENTS.md#repeatable-browser-screenshot-review).

### Campaign workflow

1. Select a package and **New draft**. Review the proposed placements, sponsor
   name, optional message, link text, public HTTPS destination and approved
   logo. Upload a PNG, JPEG or WebP within the editor's file limits. The
   editor converts artwork to bounded PNG; the server validates the result.
   For the approved visual presenting-partner variant, request the 800 × 320
   transparent logo (light/dark versions where available), 1600 × 400 desktop
   banner and 1200 × 600 mobile banner. See the
   [creative specifications](SPONSORSHIP-PLACEMENTS.md#creative-delivery-specifications).
   These are source-art requirements, not a claim that the existing single-logo
   editor accepts multiple responsive banner assets. Verify the new asset path,
   admin preview and scope handling before booking or enabling that variant.
2. Use the start/end date and time pickers and their indicated local time zone.
   The end is exclusive: another booking can start at that same instant.
   Unchanged fields retain the exact original instant. Correct ambiguous or
   nonexistent new times at clock changes rather than silently shifting them.
   Enter the price in dollars, such as 49.00; integer cents are stored internally.
   The price records an amount and does not charge the sponsor.
   For a qualifying sponsor-provided giveaway, choose the existing package
   and manually enter the agreed discounted cash price from the
   [giveaway sponsorship policy](../MONETIZATION.md#december-1-2026-giveaway-sponsorship-discounts).
   Confirm prize retail value, sponsor-paid fulfillment and the promotion
   details separately. Do not add prize value to the recorded cash price,
   create a separate giveaway package or reserve extra placements. The
   same booking, creative approval, ad-free and release safeguards apply.
3. Review the seven exclusive slots: a general Daily-home banner, a home
   attribution and a result placement for each of the three Daily formats.
   Select **Preview** to check the creative. **Create draft** saves without
   reserving inventory or showing ads.
4. Open **View / edit** to edit a saved draft. Only after the applicable
   commercial/rights approvals and explicit authorization to book, select
   **Scheduled**, save, and confirm the reservation. Scheduled campaigns
   display Upcoming before start, Active during the window and Expired
   after end. The backend atomically rejects same-slot overlaps. Refresh
   and review current values after a revision conflict. Scheduling alone
   cannot enable global public delivery. Once the booking reaches its start,
   the sponsor, dates and placements are fixed for reporting. Update approved
   creative on the same campaign, or copy it as a new draft to book different
   terms or a renewal.
5. Set **Paused** and save to stop new issuance for that campaign. Paused
   campaigns do not reserve inventory. Previously issued creative expires
   within five minutes or at campaign end, whichever comes first; stale
   event writes are rejected. Check dates and availability before resuming.
   Archived campaigns are read-only. **Copy as new draft** creates a new
   draft for renewal/copying; review new dates, pricing and placements
   before saving. It does not extend or renew an active booking automatically.
6. Open **Campaign report** for Owner-only aggregate reporting. Eligible
   means issued opportunities; rendered means client-confirmed displays;
   viewable is estimated (at least 50% visible for one second); clicks
   count deduplicated link activations; reach counts distinct tracked
   player IDs with viewable events, not people. CTR is clicks divided by
   renders, unavailable when renders are zero. Keep unknown platform
   categories distinct. Share only the sponsor-safe aggregate JSON export
   when available: it requires at least 10 distinct measured player IDs,
   and all breakdown rows are withheld if any placement/platform group
   is below that threshold. Do not share private Owner reports or raw
   player/event data.

### Delivery and shutdown

Management and public delivery are independent. Do not create real bookings
for QA or enable public delivery without separate reviewed rights, privacy,
store, device and activation approvals. The
[release runbook](RELEASE-MIGRATIONS-AND-DIAGNOSTICS.md#sponsorship-release-and-emergency-stop)
documents the server/client flags and emergency stop. A paused campaign is
not a substitute for the global delivery switch. Automated billing,
self-service advertiser access and sponsor outreach are not implemented.

## Verification and limits

The following query reads only aggregate production state and safeguard presence; run it against the verified **serving production Neon branch**, not a default-branch name inferred from the provider:

```sql
SELECT
  (SELECT count(*)::int FROM pack1_admins WHERE role='owner') AS owners,
  (SELECT count(*)::int FROM pack1_admins WHERE role='admin') AS regular_admins,
  (SELECT count(*)::int FROM pack1_admin_invitations) AS invitations,
  EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid=to_regprocedure('pack1_begin_admin_account_deletion(uuid,uuid,text,boolean)')
      AND prosrc LIKE '%owner_required%'
  ) AS owner_only_initializer,
  EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname='pack1_owner_guard_on_deletions' AND NOT tgisinternal
  ) AS deletion_write_trigger;
```

At October 8 post-release inspection: **1 Owner, 0 other Admins, 0 invitations**, with Owner-only initializer, direct-tombstone guard, one-Owner index and deletion trigger present. [Guarded release 37836974129](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/37836974129) and [independent acceptance 37838495782](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/37838495782) passed, as did post-merge Pages/production smoke. The independent protected acceptance fetched the published Admin scripts and verified consent/role-aware UI, live Admin v5 alignment and gateway/Auth contracts.

**Acceptance boundary:** 39 real PostgreSQL lifecycle assertions ran on isolated test databases, and Playwright verified no invite-redemption POST on open/reload. The release did **not** redeem a real production invitation or execute a destructive Admin-to-Admin production deletion test. Do not represent those as completed. For a real invitation rehearsal, use a separately authorized disposable **non-Owner** account and plan revocation/cleanup before issuing any link.
