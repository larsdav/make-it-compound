# Make It Compound — Specifications

This directory is the **behavioral source of truth** for the project. Each file
specifies what a domain MUST and MUST NOT do, the data it owns, the flows it
runs, the edge cases it handles, and the files that implement it.

The specs exist so that behavior is **spelled out, not rediscovered** — so a
feature can't be silently reverted, deleted, or regressed without a spec change
making it obvious. If the code and a spec disagree, that is a bug in one of
them; it is never "fine."

---

## How to use these specs (governance)

These rules are binding for any change to this repository — human or AI.

1. **Read before you touch.** Before changing a domain, read its spec. The
   invariants are the contract you must preserve.

2. **Specs and code ship together.** A change that alters documented behavior is
   **incomplete** until the matching spec is updated in the same change. Stale
   specs are worse than none. (This mirrors the "documentation must never lag the
   code" rule in [CLAUDE.md](../CLAUDE.md).)

3. **Invariants are load-bearing.** Every line under an `## Invariants` heading is
   a MUST/MUST NOT. Removing or weakening one is a deliberate product decision,
   not a refactor — call it out explicitly and update the spec in the same change.
   Never let an invariant silently lapse because code moved.

4. **Don't regress to "simpler."** If a behavior looks redundant, check the spec's
   *Rationale*/*Edge cases* first. Most non-obvious code here exists because of a
   past incident (schema drift, double-counting, cache staleness, fail-open auth).
   The spec records *why* so it isn't re-litigated.

5. **New work gets a spec.** A new domain or feature adds (or extends) a spec file
   in the same change that adds the code. Add a row to the index below.

6. **Web ↔ mobile parity.** Any change to web behavior MUST be made mobile-friendly
   and mirrored to the mobile app (`mobile/` + `packages/shared` + the `/api/*` REST
   surface) in the same change, or explicitly deferred with a note in
   `mobile/docs/web-parity-gaps.md`. The
   two clients never silently diverge. Details in
   [mobile-and-api.md](mobile-and-api.md).

7. **Precedence.** When sources conflict, trust in this order:
   running **code** (verify it) → **specs/** → **[CLAUDE.md](../CLAUDE.md)** →
   `docs/` → code comments. CLAUDE.md remains the operational playbook (deploy,
   active contracts, known issues); these specs are the behavioral contracts.
   They are complementary — CLAUDE.md tells you *how to operate*, specs tell you
   *what must remain true*.

8. **Verify, don't assume.** Specs reference files by path. Paths drift. Before
   relying on a spec to recommend a change, confirm the referenced file/function
   still exists. If it moved, fix the spec.

9. **Every bug fix ships a guard test.** A bug fixed without a regression test is
   **incomplete**. Add a test (jest, under `__tests__/`) that fails against the old
   buggy behavior and passes against the fix, so the same regression can't silently
   reappear on the next refactor. Prefer fixing the root cause so it's testable
   (e.g. derive a value from its source of truth instead of hand-maintaining a copy),
   then pin the invariant — round-trip/coverage assertions over the whole enum beat a
   single example. (Cause of the 2026-06-22 envelope restore-offer 404: a hand-kept
   slug→method map that drifted from `METHOD_ONBOARDING_PATH`; now derived + guarded
   in `__tests__/lib/budget-methods/onboarding-slug.test.ts`.)

---

## Spec format

Each domain spec uses this skeleton:

- **Purpose** — one paragraph: what this domain is for.
- **Invariants** — the MUST/MUST NOT rules. The regression guardrail.
- **Data model** — tables/columns/KV keys this domain owns or reads.
- **Flows** — the step-by-step behaviors (happy path + key branches).
- **Edge cases & rationale** — non-obvious behavior and *why* it's like that.
- **Implemented by** — the concrete files. Start here when changing behavior.
- **Tests** — where the behavior is locked by tests (extend these, don't delete).

---

## Index

| Spec | Domain |
|---|---|
| [00-architecture.md](00-architecture.md) | Product model, zones, tech stack, workers, repo layout |
| [auth-and-sessions.md](auth-and-sessions.md) | Magic-link auth, session lifetime, MFA, idle/absolute caps, profile cache |
| [subscriptions-and-billing.md](subscriptions-and-billing.md) | Consumer + coach Paddle billing, gating, household bundling |
| [plaid-integration.md](plaid-integration.md) | Link, webhook-driven sync, balance cache, item health, revocation, cost |
| [coach-platform.md](coach-platform.md) | Apply→approve, invitations, session notes, client limits, coach RLS/gating |
| [coach-payments.md](coach-payments.md) | Coach invoicing (v1 track-only): services/retainers, invoice lifecycle, recurring generator, Pro-plan gate |
| [transactions-and-categorization.md](transactions-and-categorization.md) | Transactions, splits, category rules, kind vs flow_role, auto-categorization |
| [budgets-goals-debts.md](budgets-goals-debts.md) | Budgets, expected income, cover/reallocate, goals, debts, net worth |
| [home-value-integration.md](home-value-integration.md) | Home-value (AVM) property valuation, provider abstraction, refresh cron, Plus gating |
| [financial-planning.md](financial-planning.md) | Account tax buckets, HSA vault (reimbursables + evidence packet), FIRE plan (/app/plan), waterfall, what-if levers |
| [budget-methods.md](budget-methods.md) | First-class budget methods, Plan Ahead setup flow, coach three-bucket surfaces |
| [ai-features.md](ai-features.md) | The wired AI surfaces, models, caching, fallbacks, Vectorize isolation |
| [notifications-and-realtime.md](notifications-and-realtime.md) | In-app + email + push, NotificationHub DO, WebSocket invalidation |
| [engagement-and-progress.md](engagement-and-progress.md) | Activity ledger (DAU/retention), Progress surface, streaks/badges, send windows, push priming |
| [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md) | Account deletion, archival, retention schedule, R2 cold storage |
| [security.md](security.md) | Non-negotiables, encryption, API security, audit log, anomaly detection |
| [database-and-migrations.md](database-and-migrations.md) | Six D1 DBs, migration discipline, query rules, indexes, sharding |
| [background-jobs-and-workers.md](background-jobs-and-workers.md) | Consumer worker, crons, queues, workflows, fanout |
| [mobile-and-api.md](mobile-and-api.md) | REST mirror surface, bearer auth, mobile-only routes, native push, shared schemas |
| [marketing-content-legal.md](marketing-content-legal.md) | Home/pricing/blog/resources, Sanity, legal acceptance, naming conventions |

### Proposed (not yet implemented)

| Spec | Domain |
|---|---|
| [proposed-crisp-chat.md](proposed-crisp-chat.md) | PLANNED — Crisp live-chat integration; promote into the index above when it ships |

---

## Status

Seeded 2026-06-04 from the then-current authoritative sources (CLAUDE.md, `docs/`,
`schemas/`, `src/db/migrations/`) and **verified the same day against the code** —
every load-bearing invariant (gating, session caps, Plaid sync/revoke, coach
limits/connection-code, category `kind`/`flow_role`, cache keys, shared mutations,
six D1 DBs, bearer/JWKS auth, mobile routes, household cap) was confirmed against
its implementing file. They capture behavior as built at that point. Keep them
current per the governance rules above.
