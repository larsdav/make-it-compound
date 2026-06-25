# Make It Compound — Architecture Documentation

A complete, self-contained tour of how the system is built: the infrastructure, the
request path, the data model, both clients (web + mobile), and the cross-cutting
domain flows. Read these to become a subject-matter expert on the whole app.

> **Verified against the running code on 2026-06-25.** Where a number, binding, or
> table name appears here it was read out of the actual config/schema, not
> remembered. **Precedence on any conflict:** running code (verify it) →
> [`specs/`](../../specs/) (behavioral contracts) → [CLAUDE.md](../../CLAUDE.md)
> (operational playbook) → `docs/` (this set) → comments.

## How this set is organized

| # | Doc | What it answers |
|---|---|---|
| — | [app-overview.md](../app-overview.md) | **Start here if you're new.** Product, the four zones, every UI surface, the golden rules. The "front door." |
| 01 | [01-system-architecture.md](01-system-architecture.md) | The big picture. One diagram of everything and how the pieces connect. The mental model. |
| 02 | [02-infrastructure.md](02-infrastructure.md) | The two Cloudflare Workers, all bindings, the six D1 DBs, KV/R2/Vectorize/AI/Queues/DOs/Workflows, crons, deploy procedure. |
| 03 | [03-request-lifecycle-and-auth.md](03-request-lifecycle-and-auth.md) | What happens on every request: `middleware.ts` ordering, auth (cookie + bearer), session/MFA/step-up, the three mutation paths, caching. |
| 04 | [04-data-model.md](04-data-model.md) | Every table in every database, why it lives where it does, the migration timeline, and cross-DB relationships. |
| 04a | [04a-column-reference.md](04a-column-reference.md) | The exhaustive field-level dictionary: **every column of every table** (types, defaults, FKs, CHECK enums, comments), dumped from the live D1 schema. |
| 05 | [05-web-app.md](05-web-app.md) | The Next.js App Router app: route groups, RSC vs Server Actions vs `/api/*`, components, the render path. |
| 06 | [06-mobile-app.md](06-mobile-app.md) | The Expo/React Native client: navigation, the API client, state, shared package, theming, push. |
| 07 | [07-domains-and-flows.md](07-domains-and-flows.md) | Sequence diagrams for the flows that span layers: signup→onboarding, Plaid sync, billing webhook, a transaction edit, account deletion, an AI answer. |

The behavioral *contracts* (invariants, error codes, edge cases) for each domain live
in [`specs/`](../../specs/) — this set tells you **how the system is wired and how
data moves**; the specs tell you **what each domain must do**. Each doc links into the
relevant spec instead of restating it, so they can't drift.

## The 60-second mental model

```
makeitcompound.com  ── one Next.js (App Router) codebase, two purchase paths ──
        │                consumer ($9.99–$16.99/mo)  +  coach ($79–$299/mo)
        ▼
  middleware.ts  ── session + zone gating on EVERY request (KV profile cache, 300s)
        ▼
  MAIN WORKER (OpenNext → Cloudflare Workers)
   RSC pages · Server Actions · /api/* (mobile mirrors)
        │                    │
   lib/<domain>  ───────►  6× D1 (SQLite, no RLS — every query filters by user_id)
        │
   enqueue ─► 5 Queues ─► CONSUMER WORKER (queues + 5 crons + Durable Objects + 2 Workflows)
                              └► Plaid sync · emails · notifications · AI narratives · retention
   external: Supabase (auth) · Plaid (banks) · Paddle (billing) · Resend (email) ·
             Sanity (CMS) · RentCast (home value) · FCM (push) · Workers AI + Vectorize (AI)
```

Five facts that explain most decisions:

1. **Two workers, one codebase.** The *main* worker serves all HTTP. The *consumer*
   worker runs everything async (queues, crons, Durable Objects, Workflows) so user
   requests never block. Secrets/bindings they share must be set on **both**.
2. **D1 has no row-level security.** Identity always comes from the verified session
   (cookie) or bearer JWT — **never** from request input — and **every query filters by
   `user_id`**. There are six databases and **no cross-DB foreign keys or cascade**.
3. **Web uses Server Actions; mobile can't call those.** So every consumer-facing
   action has a parallel `/api/*` route, and **both call the same `lib/mutations/`
   helper**. The wire shapes in `schemas/api/` are the web↔mobile contract.
4. **Caches are KV, and each has a mandatory bust hook.** Forgetting to bust is the
   most common class of bug (see the contract list in [CLAUDE.md](../../CLAUDE.md)).
5. **Budget methods are pluggable.** Six methods share one resolution/mapping
   pipeline; method-specific data is JSON + a few per-method tables. Don't assume the
   three-bucket method anywhere.

## What changed recently (so you trust the current picture)

- **Paddle is the sole billing provider** (Stripe fully removed 2026-06-16). All
  billing goes through `getBillingProvider()`; the webhook is `/api/webhooks/paddle`.
- **Two plan tiers**: consumer **Base** ($9.99/mo, $99/yr) and **Plus** ($16.99/mo,
  $169/yr). Plus gates Ask AI, live investment holdings, tax CSV export, and automatic
  home valuation.
- **The mobile client is `mobile/`** (greenfield Expo SDK 54 rebuild, full web parity)
  — the old `apps/mobile/` is gone.
- **Six D1 databases** are bound now: `core`, `ledger`, `audit`, `sessions`, **`cache`**,
  **`notifs`**.
