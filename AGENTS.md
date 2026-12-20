# Public-repository safety rules

This repository and its GitHub issues, pull requests, code, workflow logs, screenshots, and artifacts are publicly readable. These rules apply to human contributors and automated coding/operations agents.

**Never place sensitive information in public repository content, even temporarily.** This includes:
- Access tokens, passwords, one-time links, cookies, private keys, credentials, or secrets from logs and environment variables
- Store-review or test-account email addresses, login details, account identifiers, or specific manual access grants; internal staff/customer addresses and personal information (other than deliberately published product contact information)
- Raw or detailed production incident telemetry, traffic/request logs, private provider usage or billing breakdowns, account events, or unreleased operational/partner/campaign information
- Screenshots, recordings, or artifacts containing any of the above

For public issues, PRs, comments, documentation and generated release updates, use *sanitized* status summaries: issue category, affected feature, build/commit, what was verified, and safe next steps. Do not quote the sensitive source when requesting its removal. Link to a private record only when doing so does not leak its contents.

**Check before publishing:** redact and review text, attached evidence, bot output, and uploaded artifacts before creating or updating any public resource. Prefer minimal public diagnostics and private owner-only evidence. An edited public issue or comment may retain visible history; treat any previously disclosed material as exposed.

**Protect existing operations:** Production launch monitoring and authentication alerts currently write to the public repository. The decision to keep current delivery is recorded in [issue #2204](https://github.com/killjoy00/mtg-ev-analyzer/issues/2204). Do not disable, silently redirect, or strip essential incident reporting, or move the #596 coverage watermark, without an approved, tested migration and a working operator alert path.

Follow [Public information handling](docs/PUBLIC-INFORMATION-POLICY.md) for the detailed policy. These rules do not authorize changing production credentials, GitHub repository visibility, CI gates, or release protections.

# Merging pull requests

The repository owner does not merge pull requests. An agent that opens a pull request for the owner merges it itself, without waiting to be asked, once all of these hold on the current head commit:
- every required check has passed (none failing or still pending);
- there is no merge conflict;
- no review comment or requested change is unresolved.

Use a squash merge, pinned to the head commit you verified. Never merge with a red or pending check, and never bypass branch protection, required reviews, or the gates above. If a check stays red, fix the root cause or report what blocks it instead of merging.

# Pack One writing guidelines

All new or changed player-facing copy (web, native, help, articles, notifications and marketing) must follow [Pack One writing guidelines](docs/PACK-ONE-WRITING-GUIDELINES.md). Review all new player-facing strings in context, preserve meaning, and update matching web/native copy and relevant tests together. When fixing wording, audit nearby and equivalent strings for the same issue; do not let implementation terminology, repeated rhetorical headings, or generic marketing filler leak into the UI.

# Pack One interface formatting

All human-facing UI, including Admin, must follow the design system's [dates and times](docs/DESIGN-SYSTEM.md#human-readable-dates-and-times) and [values and labels](docs/DESIGN-SYSTEM.md#human-readable-values-and-labels) rules. Never expose raw storage/API formats in display or input fields: use readable dates and times, explicit time zones, accessible date/time controls, USD in dollars rather than cents, correctly scaled percentages, grouped counts, readable durations and established product/status names. Distinguish missing data from actual zero; preserve exact underlying values and storage/API contracts. Review affected screens, accessibility, formatting and edit/save round-trip tests before merging.

# Shared web/native design and compact history

Use the current website as the reference for shared screen hierarchy, labels,
ordering, data and disclosure; review actual reachable screens and preserve
native interaction patterns. Follow the [web/native parity](docs/DESIGN-SYSTEM.md#web-and-native-product-parity)
and [compact history](docs/DESIGN-SYSTEM.md#compact-history-charts-and-secondary-statistics)
rules. Document platform-specific exceptions in the
[mobile parity inventory](docs/mobile-parity-inventory.md); never infer
physical-device acceptance from source/CI or TestFlight availability. Owner policy (December 11, 2026): physical-device testing is optional, non-blocking supplemental QA for Pack One releases on both platforms; record actual evidence or not performed. Follow the mobile release runbook for mandatory automated, signed-artifact, provider, policy and authorization gates.

# Portfolio mobile release registry

Use [mobilereleases](https://github.com/killjoy00/mobilereleases) for shared status and the standard release request instructions. App ID: `pack-one`. The app's existing release runbook, immutable artifact checks and release authorization remain authoritative; do not start production releases without explicit owner approval. This repository's portfolio store-status workflow uses existing credentials for read-only provider status and publishes only validated, sanitized release metadata. No secrets or personal data may leave the repository's credential boundary.

# Tag-gated workflows

Some research and release workflows launch when their own file is pushed and the head commit message contains their tag (for example a bracketed workflow name), anywhere in the message, body included. Never quote a workflow tag in a commit message unless you mean to launch that workflow. Use scheduled check-ins rather than background watchers to follow long runs: cloud session machines can be replaced while idle, which stops background processes.

# Direct sponsorship operations

For owner-authorized sponsorship management, follow [the private operator procedure](docs/SPONSORSHIP-AGENT.md). Use the connected Pack 1 Neon project and the repository's sponsorship operator tool. This works alongside the existing Admin page. Keep the plan, statement, results and unreleased artwork private. Client release, a preview, a draft, a booking, public activation and social publication have distinct effects. Only perform the requested operations.
