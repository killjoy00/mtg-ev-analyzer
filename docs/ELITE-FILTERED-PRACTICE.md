# Elite filtered Practice — selection foundation (#1992)

Status: implementation slice; not yet exposed to players. The inventory audit and database-backed adapter are still pending. No production or development data has been queried for this slice.

- Sets-only requests continue to use the existing custom-set engine. Additional filters will use a separate sampler, bound to the existing eligible trophy inventory. No changes to current Daily, standard Practice, scoring, or replay paths in this slice.
- Each fresh filtered run draws eight distinct puzzles from eight different source drafts. There is no forced pick progression, set mix or difficulty mix. Sequential draws are uniform over remaining matching puzzles, not uniform over source drafts. Recent filtered-run puzzles are excluded until no fresh source remains; the sampler then permits repeats without relaxing any filter. The returned order is shuffled, so fresh/repeat preference is not a pick-position constraint.
- The sampler's adapter is deliberately narrow: exact distinct-source count, exact puzzle count, and stable zero-based offset lookup. All methods must use one coherent serving revision, identical membership/quality/exclusion/filter predicates, and the same normalized filters. No payload JSON scan, random prefix, or cap on matching candidates is permitted. The eventual adapter must return only internal metadata, not answer-bearing filter attributes in the public response. The caller must use the existing seeded PRNG, verify the revision before persistence, and handle retryable revision races.
- Rerolls use the same scope with size one and hard exclusions covering all sources already seen in the run. Recent-run exclusions are preferences only; hard exclusions cannot be relaxed. Insufficient inventory fails closed before drawing, and a missing or inconsistent adapter row fails rather than selecting outside the scope.

## Remaining Phase 1 gates

1. Owner-authorized audit of serving inventory, metadata completeness, rarity and combined filters, Premier records, deck coverage, strength tables, and Star Trek availability. Publish aggregate counts only.
2. Exact filter definitions and normalized request validation, including unknown metadata, OR within criteria and AND across criteria, versioned classifications and Powered Cube pick windows.
3. Versioned publication attributes, indexed adapter, readiness/invalidation, matching count endpoint, Elite enforcement (including no sets), persisted filter config and versions, filtered rerolls, stats exclusion and unchanged historical replay.
4. Integration tests including seeded parity for existing selectors and isolated production-sized performance/storage measurements. Do not migrate or release production without approval.
