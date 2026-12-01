# Patreon setup and owner operations

Setup is complete. Public Patreon linking and the Elite post-purchase activation
flow are live. The real Elite connection, disconnect/reconnect, custom-set practice
and creator API reconciliation passed September 19, 2026. The Welcome Note activation
flow and server-authoritative activation measurement closed issue #181 on September
23, 2026. No further setup or credentials are needed now.

## Normal Elite post-purchase activation

The Elite tier Welcome Note points members to:

`https://packone.pro/?patreon=activate`

1. Open the activation link from the Patreon Welcome Note.
2. Sign in to Pack One if needed.
3. If the Pack One account is not already linked and entitled, authorize Patreon and
   return to Pack One.
4. When authoritative capabilities show Elite, Pack One shows **Elite is active** and
   exposes **Choose your sets** and Powered Cube practice.

An already-entitled Elite account intentionally stops at **Elite is active** without
another OAuth round trip. That steady-state visit is not a new `elite_activated`
transition.

## Account Patreon controls

For manual linking or recovery, sign in to Pack One, open **My Pack One → Account**,
and use the Patreon controls. **Connect Patreon** links an unconnected account;
**Refresh Patreon access** reauthorizes the same linked Patreon identity; **Disconnect
Patreon** removes only Patreon-derived grants and linkage. Switching Patreon identities
requires an explicit disconnect first.

Supporter ($3) and Elite ($7) both include ad-free browsing while signed in to
Pack One with Patreon connected and verified; Elite also unlocks premium practice.
Entitlements are determined from campaign, tier and provider state IDs, never the
price. A signed-out Patreon member is treated as a guest. One Daily-home-only
monetization slot is wired; AdSense remains dormant (`enabled:false`) pending
Google approval, consent/privacy work and explicit owner authorization. While
Google is disabled, the slot shows the TCGplayer affiliate fallback to
advertising-eligible visitors, and qualifying Supporter/Elite memberships suppress
it as part of ad-free browsing. Pack One-originated account or Patreon transitions
clear an existing promotion across open tabs, but provider/backend changes that
never pass through a Pack One tab are only picked up after reload.

## Existing provider configuration

The existing API client, published tiers and saved secrets are in use. Do not
recreate them or paste credentials into chat. The callback is:

`https://br-orange-feather-ayps8kep-pack1growth.compute.c-5.us-east-2.aws.neon.tech/v1/patreon/callback`

The registered webhook endpoint is:

`https://br-orange-feather-ayps8kep-pack1growth.compute.c-5.us-east-2.aws.neon.tech/v1/patreon/webhook`

Selected member events are `members:create`, `members:update`, `members:delete`.
The signing secret is saved as `PATREON_WEBHOOK_SECRET` in repository Actions
secrets. Existing client and creator-token secrets remain separate.

## If access later looks stale

1. Confirm the member is signed in to the correct Pack One account and has connected Patreon.
2. Check **Admin > Users**, open the account and inspect membership, capabilities,
   expiration and **Last synced**.
3. Check the **Patreon membership reconciliation** workflow. The normal sync runs
   hourly; GitHub may delay schedules. Use **Run workflow > sync** to reconcile now.
4. If the workflow reports expired creator credentials, update the existing
   creator token secrets using the values from the owner's Patreon API client,
   then rerun sync. Never send secret values through chat or commit them.

The initial real billing-change/signed-webhook observation is still outstanding;
fixture coverage and successful API reconciliation are documented separately in
[the runbook](PATREON.md). No purchase or subscription change was made on your behalf.

## Membership offer and ad-free contract

The website offers Free, Supporter ($3/month on Patreon), and Pack One Elite
($7/month on Patreon) before account creation. A new purchase and connecting an
existing membership have separate actions. Apple pricing comes from StoreKit,
including its localized price and billing period. Do not change provider prices
as part of a copy update.

Since [PR #1923](https://github.com/killjoy00/mtg-ev-analyzer/pull/1923), use
[packone.pro/elite/](https://packone.pro/elite/) in new membership-comparison and
check-membership links. The previous `/patreon/` page remains a permanent redirect,
with query/fragment preservation when JavaScript runs and a landing-page fallback
without JavaScript. Keep the established `/?patreon=activate` link for post-purchase
activation and leave callback/webhook URLs unchanged. The previously published
copy below is a historical record, not a claim that the external Patreon editor
has been updated again.

Free includes all three Dailies and unlimited regular mixed-set practice with a
free account. Supporter funds ongoing development and removes promotions. Elite
adds custom-set and unlimited Powered Cube practice. Both paid tiers suppress
individual-card TCGplayer links and affiliate disclosures in web/native reveals
and set archives, as well as the web promotional slot. Full Elite capabilities
from Apple or manual grants suppress those promotions too. Unknown membership
status keeps card promotions hidden. Identity changes and foreground/focus checks
invalidate previous eligibility.

### Published Patreon copy (verified November 15, 2026)

The About page, existing Supporter and Pack One Elite tier descriptions, and all
three welcome notes were updated in the creator editor. About and the tiers were
verified publicly; welcome notes were verified after reloading their editor.
Existing tier IDs and the $3/$7 monthly prices are unchanged. Activation links
use explicit anchors so punctuation cannot become part of the destination URL.
No credentials or further creator setup are needed.

**About**

Pack One is a daily Magic: The Gathering draft game. Each Daily has eight picks
from eight different trophy drafts. Make your pick, then see what the drafter took.

All three Dailies are free. A free Pack One account also gives you unlimited
practice with a mix of sets.

Patreon helps me keep Pack One running and add new sets. Supporter removes ads,
including TCGplayer card links. Elite also lets you choose your practice sets and
play unlimited Powered Cube runs.

After joining, sign in to Pack One and
[connect Patreon](https://packone.pro/?patreon=activate). Use that same Pack One
account on the website and app.

**Supporter description**

Help me keep Pack One running and add new sets. Supporter removes ads, including
TCGplayer card links.

All three Dailies are free. A free Pack One account also gives you unlimited
practice with a mix of sets.

After joining, sign in to Pack One and
[connect Patreon](https://packone.pro/?patreon=activate). Use that same Pack One
account on the website and app.

**Pack One Elite description**

Practice the sets you want.

- Choose one set or mix several for your practice runs.
- Play unlimited Powered Cube runs.
- No ads, including TCGplayer card links.

All three Dailies are free. A free Pack One account also gives you unlimited
practice with a mix of sets.

After joining, sign in to Pack One and
[connect Patreon](https://packone.pro/?patreon=activate). Use that same Pack One
account on the website and app.

**Supporter welcome note introduction**

Thanks for supporting Pack One. You’re helping me keep it running and add new sets.

Your membership removes ads, including TCGplayer card links.

**Elite welcome note introduction**

Thanks for joining Pack One Elite.

Elite lets you choose your practice sets and play unlimited Powered Cube runs.
It also removes ads, including TCGplayer card links.

**Access instructions in both paid welcome notes**

Sign in to Pack One and [connect Patreon](https://packone.pro/?patreon=activate).
Use that same Pack One account on the website and app.

Already connected? [Check your membership](https://packone.pro/patreon/).

**Free-member welcome note**

Thanks for following Pack One. I share game updates and contested picks here.

All three Dailies are free. A free Pack One account also gives you unlimited
practice with a mix of sets.

[Play Pack One](https://packone.pro/).

If you’d like to help keep Pack One running,
[compare memberships](https://packone.pro/patreon/).

### Conversion measurement

`analytics/membership_funnel.sql` reports offer, purchase intent, actual provider
handoff, connection, restoration, cancellation, and verified-status UX stages.
It separately reports server-owned Patreon grant transitions and Apple first
subscription observations, then premium usage within 24 hours. Exclude staff/QA,
keep Apple Sandbox separate, and let cohorts mature for 24 hours. These are not
payment receipts: a restore or reactivation must not count as a new purchase.
`elite_upgrade_handoff` is an internal membership-page visit, not checkout.
For website offer views, `membership_offer_viewed` with `context=web` records
`source=nav`, `practice_intro`, `daily_handoff`, `my_pack_one` or
`account_membership` for the corresponding new links. Direct or unrecognized
entries fall back to `membership_page`. Compare aggregate source performance,
not paid activations attributed to a particular link without validated evidence.
Historical handoffs to `/patreon/` and current handoffs to `/elite/` retain the
same meaning.
Do not publish production analytics outputs in this public repository.
