# Google Play Elite billing: foundation and release gates

Status: isolated implementation in progress. No Android billing UI, live endpoint,
store configuration, production migration, credential change or rollout is included
in the foundation. Existing Apple and Patreon flows remain unchanged.

## Product and verification contract

- Package: `pro.packone.app`; proposed product: `pro.packone.app.elite.monthly`;
  proposed base plan: `monthly`, auto-renewing, no offers, add-ons or prepaid plans.
- Use the Android Publisher `purchases.subscriptionsv2.get` endpoint on the server
  with app-scoped credentials; never accept client-provided state, price or expiry.
- Obtain a stable versioned HMAC-derived obfuscated account ID from the authenticated
  Pack One backend before checkout. Verify it against Google's returned identifier.
  Never use email or a client-selected account binding. Plan key rotation before
  provisioning; do not silently change bindings for existing subscriptions.
- The pure validator returns a minimal normalized observation and token fingerprints.
  Active, grace-period and canceled-with-time-remaining purchases are eligible.
  Pending, paused, held, expired and canceled-pending purchases are not. Invalid
  or unknown responses are verification failures, not proof of revocation.
- Test purchases are rejected by default. A later explicit test-account allowlist
  must isolate sandbox grants and exclude all test purchases from revenue metrics.
- Acknowledge completed purchases only after durable entitlement application.
  The client must not independently acknowledge a purchase before verification.
  Retry failures with fresh API reads and a durable retry record, well within the
  three-day deadline. Never acknowledge a pending purchase.
- A linked token is not by itself authorization to transfer a subscription. Resolve
  existing ownership and replacement state; a canceled pending replacement must
  not revoke the old subscription.

## Implementation sequence

1. **Foundation:** product/route contract, authenticated Publisher API client with
   injected runtime access-token provider, strict pure state/identity validator,
   offline tests. No runtime ingress or entitlement writes yet.
2. **Persistence and runtime:** additive numbered migration, per-token and linked
   chain ownership/locking, atomic projection of the two existing Elite grants
   under `google-play`, identity-attachment/deletion guard, encrypted token storage
   (fingerprints as references; never expose raw tokens), stale/concurrent observation
   protection, durable acknowledgement retries. Implement exact status/verify
   routes with paired player/account authentication and explicit feature gates.
   Deny new purchases when configuration or account membership is unknown; retain
   the ability to reconcile existing subscriptions if new checkout is disabled.
   Test on a disposable database; update migration/schema/deletion contracts.
3. **Operations:** authenticated Pub/Sub push (audience, issuer, service-account
   identity, package, bounded payload), deduplication and fresh Google lookup;
   never grant from RTDN contents. Configure a narrowly scoped runtime identity
   distinct from publishing CI, reconciliation and quick acknowledgement retry.
   Unknown-token notifications need safe account binding resolution and retry.
   Verify notifications and expired/hold/replacement behavior with provider tests.
4. **Account integration:** backwards-compatible membership status and provider
   provenance, ad-free logic, provider-scoped revocation, website and native
   management copy, admin visibility, analytics, privacy and deletion. Test both
   deployed Apple and Patreon paths and older clients.
5. **Android:** enable existing IAP dependency only after checking supported
   Billing Library version, adjust manifest and config guards, retrieve real
   product/base-plan offer token and localized price from Play. Gate checkout on
   authenticated, verified non-Elite account. Restore and recover unacknowledged
   purchases on launch, sign-in, foreground and reconnect. Do not acknowledge
   separately if the server owns that action. Preserve Apple UI and its lifecycle.
6. **Release:** approve actual product/price, merchant/payment profile, scoped
   Publisher permissions, Pub/Sub authentication and secret configuration.
   Complete license testing, physical device acceptance, iOS regression, signed
   native release checks and exact backend/gateway acceptance. Do not publish
   without separate owner authorization. Add contextual Elite discovery afterward.

## Provider references

- https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptionsv2
- https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptions/acknowledge
- https://developer.android.com/google/play/billing/lifecycle/subscriptions

Follow AGENTS.md and the existing release runbook. Never put raw purchase tokens,
credentials, provider responses or real account information in the public repository,
CI logs, issues, screenshots or artifacts.
