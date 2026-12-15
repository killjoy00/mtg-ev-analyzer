# Google Play Elite billing: foundation and release gates

Status: isolated implementation in progress (PR #1895). The verification and
persistence foundations are implemented, with offline tests and an isolated
SQL integration suite. No Android billing UI, live endpoint, store configuration,
production migration, credential change or rollout has been enabled. Existing
Apple/Patreon purchase handlers and their provider-specific grants are unchanged.
Account deletion adds cleanup of Google billing records after the schema migration.

## Independent review gate

The review of 63dafed identified blocking reference-format, observation-ordering, lifecycle, and deletion issues. PR #1895 is under an explicit merge hold and must not merge until migration 0086 is re-reviewed and exact-head checks pass. No live ingress exists.

The first remediation replaces the HMAC reference with a stable random 36-character reference stored before checkout, validates its ownership in SQL, and permits bounded five-minute provider clock skew (larger offsets are retryable). The format still needs a real Play license-test round trip. No account reference is a bearer credential. The second remediation replaces request-start ordering with per-token compare-and-set, confirmation reads for access changes, bounded fresh retries, and terminal expired/superseded tokens. Google provides no documented monotonic event version or consistency guarantee: two matching reads reduce uncertainty but cannot prove freshness. The third remediation separates strict grant validation from a confirmed denial-only path for known, account-bound production tokens. An authentic EXPIRED response can revoke the token even when ancillary fields are unsupported; explicit unknown state or unsupported product enters a reversible ineligible state with a sanitized review code. The denial path never creates a new grant or supersedes a predecessor. Durable retry persistence is now implemented for authenticated conflict exhaustion, retryable provider errors and unresolved linked state. Only already verified ownership can queue; queue rows store encrypted tokens, safe reason codes and a monotonic enqueue version. An isolated, unscheduled queue processor now claims due work with expiring leases and fences completion with the exact enqueue version. Failures back off without discarding work. An internal acknowledgement processor now uses unacknowledged durable subscription rows, expiring leases, fresh verification, exact-version preflight and short retry backoff. No scheduler or live endpoint is enabled. The deletion storage boundary now retires opaque references and token fingerprints atomically with account-linked billing data removal. It retains no recoverable purchase tokens or account UUIDs in those records. Retention is until 60 days after the later of deletion or last known expiry; queued-only tokens use 60 days from deletion. A bounded expiry sweep exists but must be scheduled. Missing ownership evidence must always fail closed, even after a tombstone expires; a continuing Google subscription may outlive the last known expiry. The isolated out-of-app resubscription resolver now accepts only Google-provided historical identifiers that resolve to a live account, or a locally recorded confirmed expired purchase. If both are supplied, both must agree; missing, conflicting or retired evidence is not a claim authorization. The API adapter supports the documented resubscription-only acknowledgement account identifier. Recovery application now rechecks historical ownership under the shared deletion and sorted token locks, uses the existing compare-and-set grant projection, and records a durable pending-rebinding flag. Acknowledgement uses the resubscription account identifier only for such a row and does not complete until fresh direct binding and provider acknowledgement are applied. This is isolated code, not live billing. The isolated discovery pass queues subscriptions before expiry and periodically refreshes nonterminal states. A separate Voided Purchases scan uses a leased, overlapping watermark, deduplicates by hashed order ID, queues a fresh v2 lookup and advances only after every page succeeds. It does not revoke access from a voided order alone. Detected lookback gaps and repeated errors require operational alerts. Owner support for unresolved purchases, scheduler/runtime credentials, deletion/acknowledgement race policy and monitoring remain release blockers.

Compatibility targets include iOS 1.6 (owner-confirmed live); verify its released source and Android availability separately. The status contract now adds google_play_subscription_active and elite_sources, preserves Patreon-only capabilities and Apple/ad_free attribution, and suppresses ads through ads_allowed for Play Elite. Current web and native screens show Play provenance, management links, and deletion confirmation that deletion does not cancel external billing. The iOS 1.6 App Store-eligible upload succeeded on November 26, 2026 (build 101320, [run 45906017230](https://github.com/killjoy00/mtg-ev-analyzer/actions/runs/45906017230), exact source [48b0867](https://github.com/killjoy00/mtg-ev-analyzer/commit/48b0867a6728dfd2df97d7e5318ffe24dd4049dc)). Its native status decoder tolerates additive fields; Home and card commerce use ads_allowed, ad_free and both account_capabilities; membership uses both capabilities before legacy attribution. Source-contract regression tests cover this behavior. Actual released-binary/device regression remains required, as does policy review.

## Product and verification contract

- Package: `pro.packone.app`; proposed product: `pro.packone.app.elite.monthly`;
  proposed base plan: `monthly`, auto-renewing, no offers, add-ons or prepaid plans.
- Use the Android Publisher `purchases.subscriptionsv2.get` endpoint on the server
  with app-scoped credentials; never accept client-provided state, price or expiry.
- Obtain a stable random, stored versioned account reference (pa01 + 32 lowercase hex characters) from the authenticated
  Pack One backend before checkout. Verify it against Google's returned identifier.
  Never use email or a client-selected reference. Preserve the issued reference across token-encryption key rotation.
- The pure validator returns a minimal normalized observation and token fingerprints.
  Active, grace-period and canceled-with-time-remaining purchases are eligible.
  Pending, paused, held, expired and canceled-pending purchases are not. New or restored grants require strict validation. For an already-owned production token only, two agreeing authenticated responses may deny access independently of ancillary product details. Missing/wrong identity and untrusted or test responses are not proof of revocation.
- Test purchases are rejected by default. A later explicit test-account allowlist
  must isolate sandbox grants and exclude all test purchases from revenue metrics.
- Acknowledge completed purchases only after durable entitlement application.
  The client must not independently acknowledge a purchase before verification.
  Retry failures with fresh API reads and a durable retry record, well within the
  three-day deadline. Never acknowledge a pending purchase.
- A linked token is not by itself authorization to transfer a subscription. Resolve
  existing ownership and replacement state; a canceled pending replacement must
  not revoke the old subscription.

## Persistence foundation and remaining boundaries

- `0086_google_play_subscriptions.sql` is additive and registered in the existing
  migration plans. It does not execute on production from this PR.
- Read the token's current database apply version before fetching Google. CAS rejects competing commits; on conflict re-read the database and Google. Confirm access-changing observations with two sequential agreeing reads. Sequence values are audit ordinals assigned at apply time, not state ordering. A confirmed expired or superseded token cannot regain access. Retry exhaustion durably queues an authenticated purchase; unresolved first reads without proven ownership are not persisted. The queue writer shares the account deletion and token locks; deletion clears queued tokens. The internal processor claims by lease and finishes by enqueue version so a newer request cannot be lost. Crashed workers recover after five minutes, and retryable work backs off without a silent discard. No queue processing is enabled in deployed code.
- The SQL locks the account using the existing deletion guard, then acquires
  sorted token advisory locks, including a linked predecessor if present. It
  atomically writes subscription state and only the Google Play provider grants.
- Account deletion retires references and known token fingerprints, removes encrypted token data and revokes only the Play grants in the atomic retirement operation. Account deletion does not cancel a Google subscription. Before launch, provide a clearly disclosed confirmation and Play management link on deletion, support for active billing, and an operational tombstone sweep. Never allow automatic transfer based on missing or expired ownership evidence.
- An unobserved linked predecessor initially returns `linked_unresolved`. The internal verifier now attempts a bounded, independently verified read of the linkedPurchaseToken from a confirmed current v2 response, under the same account binding. It never uses the historical expiredPurchaseToken as an API lookup, and never attaches an unknown or foreign predecessor. Failure remains queued for support. Pending or canceled
  pending replacements do not supersede existing paid access.
- Token envelopes use AES-256-GCM with a random nonce, key ID and fingerprint
  as associated data; raw purchase tokens must not enter SQL or logs. Separate
  runtime key provisioning and rotation/recovery still need implementation.
- The persistence function denies Sandbox observations altogether. A narrowly
  scoped license-tester grant policy must be designed before device testing.
- Unacknowledged eligible rows are durable acknowledgement work. Targeted claims support
  inline processing after a verified grant; untargeted claims support retries.
  Before POST, the processor re-reads Google and applies the verified state, then
  checks the exact committed version, lease, live account and both grants. A successful
  POST is a monotonic acknowledgement fact, not an entitlement. Lost responses are
  resolved by a fresh provider read, never a blind repeat. Backoff is capped at 60s.
  A remote POST already in flight cannot be made atomic with deletion; finalize the
  cancellation/deletion policy before enabling. The runtime scheduler, authenticated
  ingress and RTDN are not implemented. Renewal/refund discovery is implemented as an isolated batch; no scheduler or live calls are enabled.
- The isolated resubscription resolver obtains fresh provider data, checks the previous reference and/or a locally recorded expired token, and verifies the same strict product contract. It must never query Google using the historical expired token or treat a client-supplied account reference as proof. Atomic application and subsequent confirmation of Google's direct identifier are implemented in the isolated persistence and acknowledgement paths; exact-head CI and license-test validation remain required.
- Google's acknowledgement API permits setting an external account identifier only for
  resubscription purchases. Do not rely on that field to attach an arbitrary promo
  redemption. License-test recovery and later reads before enabling this path.

## Implementation sequence

1. **Foundation (implemented; exact-head CI required):** product/route contract, authenticated Publisher API client with
   injected runtime access-token provider, strict pure state/identity validator,
   offline tests. No runtime ingress or entitlement writes yet.
2. **Persistence (implemented; exact-head CI required) and runtime (remaining):** additive
   numbered migration, token/linked-chain ownership locks, provider-specific grant
   projection, deletion guard, encrypted token storage, compare-and-set and confirmation, and
   acknowledgement-state index and isolated acknowledgement processor are implemented.
   Add the runtime schedule and safe linked-predecessor recovery. Implement exact status/verify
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
   Complete license testing, iOS regression, signed native release checks and
   exact backend/gateway acceptance. Physical-device QA is optional. Do not publish
   without separate owner authorization. Add contextual Elite discovery afterward.

## Provider references

- https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptionsv2
- https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.subscriptions/acknowledge
- https://developer.android.com/google/play/billing/lifecycle/subscriptions

Follow AGENTS.md and the existing release runbook. Never put raw purchase tokens,
credentials, provider responses or real account information in the public repository,
CI logs, issues, screenshots or artifacts.

Voided Purchases reference: https://developers.google.com/android-publisher/api-ref/rest/v3/purchases.voidedpurchases/list

Proposed web/native privacy and subscription terms include Google billing and the bounded anti-reattachment retention. Review these disclosures and Play policies before production release; the PR does not publish them.

## Disabled runtime integration (stacked development branch)

The gateway and growth dispatcher now route exact native status/verify and authenticated notification paths. Server verification, checkout, RTDN and maintenance have separate fail-closed switches. No secret has been created or installed; the runtime can use an injected token source, or a separately provisioned dedicated service account with a fixed Google OAuth endpoint. `PACK1_GOOGLE_PLAY_TOKEN_KEYS` is a secret JSON key-id to canonical base64url 32-byte-key map; `PACK1_GOOGLE_PLAY_TOKEN_ACTIVE_KEY` selects the writer. Retain previous decryption keys until a verified rotation sweep. Never reuse release-signing or store-upload credentials. Verification rejects test purchases; isolated test-account mode must be implemented before any license purchase. RTDN checks Google's signature, issuer, audience, verified service-account email, numeric subject and exact Pub/Sub subscription. Known tokens are durably queued; unknown tokens require fresh verified ownership. `/internal/google-play-maintenance` accepts only the existing host-attested schedule envelope with exact Play trigger names; no scheduler is installed. Fast and discovery invocations process separate bounded batches and return counts only. Do not set checkout active until actual scheduling, credentials, alerts, and functional billing verification are proven. All flags default off.

## Native candidate integration

An opted-in build mounts one Play Billing provider at the root; ordinary builds remain excluded from Android IAP autolinking. The app requests the exact monthly base-plan offer from native product metadata, checks server checkout eligibility and existing device purchases before launching, sends only the opaque purchase token under the captured paired account session, and does not acknowledge on the device. Restore and foreground sync use the same server verifier. Missing local identifiers can be submitted only in an explicit purchase/restore path; historical account proof remains server-side. `prepare-google-play-billing.mjs` edits only a disposable production-identity build checkout with `PACKONE_GOOGLE_PLAY_BILLING_NATIVE=1`; ordinary release requests remain unchanged. Exact pinned SDK fields, actual Billing Library dependency, rendered UI, and licensed-device behavior need validation before signing or releasing any candidate.

The stacked branch includes an unsigned pull-request native candidate workflow. It opts in only in a disposable checkout, audits the resolved Billing Library (major >=8) and the merged manifest, and compiles without signing or uploading. The existing protected release controls have not been modified. A successful unsigned CI job is not a licensed-device acceptance test.

## Independent review remediation (stacked branch)

Native offer parsing now follows the pinned SDK normalized `subscriptionOffers` shape, including base-plan/offer identity and pricing phases. A fixture is type-checked against `ProductSubscriptionAndroid`; the actual license-test catalog still must confirm it. Authenticated unsupported or malformed RTDN messages receive 204 with safe reason counts; explicit wrong subscription or invalid identity fails 401, and infrastructure failures remain retryable. Voided discovery skips/counts malformed individual records but not DB or page failures. Out-of-app historical recovery is independently disabled unless `PACK1_GOOGLE_PLAY_HISTORICAL_RECOVERY_ACTIVE=1`; do not enable before a license-test round trip confirms post-ack binding. Existing direct-bound purchases remain verifiable. Status now has its own account rate limit. Both merge holds remain; no flags enabled.

Dead-work remediation: confirmed pending-canceled tokens are terminal. Two authoritative 404/410 reads for an already owned token can close only that token via the existing CAS denial path; unknown tokens cannot use this path. Retry exhaustion (20 reconciliation attempts/24h, 20 historical acknowledgement attempts or 180 ordinary acknowledgement attempts) stops automatic claims and retains a visible inert review record. Retry exhaustion alone does not revoke grants. A successful strict fresh apply removes an inert reconciliation row; independently verified acknowledgement clears the ack review marker. Maintenance emits aggregate dead-letter counts and alerts on known unqueryable tokens before expiry. Runtime operator runbook, load testing, and actual alert delivery remain required. PUBLIC table/sequence/function privileges are revoked, pending exact-head database verification. Migration 0086 is changed only on this unmerged stack; do not release the foundation's previous 0086 separately. If 0086 is ever applied first, these changes require a new migration instead.

Scheduler/capacity preparation: separate manual-only billing trigger release workflow, minute fast/five-minute discovery cadence, reserved acknowledgement/reconciliation lanes, bounded two-round processing and provider-call budget. Synthetic saturation tests exercise the ceiling, not actual provider/database latency. The billing workflow requires exact deployed main revision plus configured maintenance; core trigger operations remain separate. Do not dispatch it until isolated license-test, workload and alert acceptance are complete. No production scheduler or credential was changed.

## Release operations

- `.github/google-play-billing-setup-request.json` drives the protected `google-play-billing-setup.yml` workflow from `main`.
  - `inspect` is read-only.
  - `provision-runtime` creates the dedicated `packone-play-billing` runtime account and its key, the token keyring in Secret Manager, the `packone-play-rtdn-push` OIDC identity, the `play-billing-rtdn` topic (with Google Play's publisher grant) and the authenticated push subscription to the notifications route.
  - `configure-catalog` creates `pro.packone.app.elite.monthly` with the `monthly` P1M auto-renewing base plan at US $7.00, plus Google's converted Canadian price, with no offers. It then activates the base plan, and never reprices an existing entry.
- `.github/secure-auth-release-request.json` accepts an optional `google_play` mode: `off` (default), `verify`, or `checkout`. Only the production deploy reads the runtime from Secret Manager; development never receives billing credentials. Historical out-of-app recovery stays off.
- `.github/android-production-bundle-request.json` accepts `google_play_billing: enabled` for the protected signed build. It links `expo-iap` and the BILLING permission, and proves the resolved Play Billing Library is version 8 or newer.
- Play Console steps that have no API (owner):
  - Set the RTDN topic `projects/pack-one/topics/play-billing-rtdn` under Monetize > Monetization setup.
  - Grant `packone-play-billing@pack-one.iam.gserviceaccount.com` the "View financial data, orders, and cancellation survey responses" and "Manage orders and subscriptions" permissions for Pack One.
