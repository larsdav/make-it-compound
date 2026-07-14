# 01 · System Architecture

The whole system on one page, then the mental models that make it make sense. Read
this before the deep-dives.

---

## 1. The complete picture

```mermaid
flowchart TB
    subgraph clients["Clients"]
        WEB["Web browser<br/>(makeitcompound.com)"]
        MOB["Mobile app<br/>(Expo / React Native)"]
    end

    subgraph cf["Cloudflare (edge)"]
        MW["middleware.ts<br/>session + zone gating · CSP nonce · maintenance ·<br/>rate limit · session timeout · KV profile cache (300s)"]

        subgraph main["MAIN WORKER · make-it-compound (OpenNext)"]
            RSC["RSC pages<br/>(app/(main|auth|app|coach|admin))"]
            SA["Server Actions<br/>(actions.ts, _actions/)"]
            API["/api/* routes<br/>(mobile REST mirror + webhooks + jobs)"]
            LIBM["lib/mutations/* (shared write helpers)<br/>lib/&lt;domain&gt;/* (read + business logic)"]
        end

        subgraph consumer["CONSUMER WORKER · make-it-compound-consumer"]
            QC["queue-consumer.ts<br/>(5 queue handlers + scheduled())"]
            CRON["5 cron slots<br/>daily 02:00 · 09:00 dispatcher · hourly · */30 · */5"]
            DO["Durable Object<br/>NotificationHub (1 per user)"]
            WF["Workflows<br/>PlaidOnboarding · AccountDeletion"]
        end
    end

    subgraph data["Stateful Cloudflare resources"]
        D1[("6× D1 SQLite<br/>core · ledger · audit ·<br/>sessions · cache · notifs")]
        KV[("KV_CACHE<br/>profile/categories/dashboard/…")]
        R2[("R2<br/>compound-files + OpenNext cache")]
        VEC[("Vectorize<br/>compound-embeddings (txns) ·<br/>compound-content (blog)")]
        AI["Workers AI<br/>(via AI Gateway)"]
        Q[["5 Queues + DLQ<br/>plaid·billing·email·fanout·sync-trigger"]]
    end

    subgraph ext["External services"]
        SUPA["Supabase<br/>(magic-link auth, ES256 JWT)"]
        PLAID["Plaid<br/>(bank data)"]
        PADDLE["Paddle<br/>(billing / MoR)"]
        RESEND["Resend<br/>(email)"]
        SANITY["Sanity<br/>(blog/CMS)"]
        RENT["RentCast<br/>(home AVM)"]
        FCM["FCM<br/>(native push)"]
    end

    WEB --> MW
    MOB -->|"Bearer JWT"| MW
    MW --> RSC & SA & API
    RSC & SA & API --> LIBM
    LIBM --> D1 & KV
    LIBM -->|enqueue| Q
    LIBM -->|service binding CONSUMER| consumer
    Q --> QC
    QC --> CRON & DO & WF
    QC --> D1 & KV & R2 & VEC & AI
    QC -->|service binding MAIN_APP| main
    SA & API --> SUPA
    LIBM --> PLAID & PADDLE & RESEND & RENT & AI
    RSC --> SANITY
    QC --> RESEND & FCM & PLAID
    WEB -. "WebSocket (bell/realtime)" .-> DO
    MOB -. "WebSocket (bell/realtime)" .-> DO
```

If Mermaid doesn't render in your viewer, the same shape in ASCII:

```
              WEB browser            MOBILE app (Bearer JWT)
                   │                         │
                   └──────────► middleware.ts ◄──────────┘
                   (session + zone gating, KV profile cache 300s, CSP, rate limit)
                                     │
        ┌────────────────────────────┴───────────────────────────┐
        ▼  MAIN WORKER (OpenNext)                                 │  service binding
   RSC pages · Server Actions · /api/* (mirror+webhooks+jobs)     │   (both ways)
        │                                                         ▼
   lib/mutations/* (shared writes) · lib/<domain>/* (logic)   CONSUMER WORKER
        │                  │                │                  queue-consumer.ts
        ▼                  ▼                ▼                  ├─ 5 queue handlers
   6× D1 (no RLS)      KV_CACHE        5 Queues ──────────────►├─ scheduled() 5 crons
   core/ledger/        profile/cat/    plaid/billing/          ├─ NotificationHub DO
   audit/sessions/     dashboard/…     email/fanout/           └─ 2 Workflows
   cache/notifs                        sync-trigger            (Plaid sync, email,
        │                                  │ (DLQ)              push, retention, AI)
        ▼                                  ▼
   external: Supabase · Plaid · Paddle · Resend · Sanity · RentCast · FCM ·
             Workers AI + Vectorize (via Cloudflare AI Gateway) · R2 files
```

---

## 2. The product, in one paragraph

**Make It Compound** is the company/brand; **Compound** is the budgeting app. One
Next.js codebase serves **one product with two purchase paths**: individual consumers
(Base/Plus subscription) and financial coaches (B2B subscription whose plan bundles
their own consumer app plus sponsored client seats). Both paths share the same auth,
Plaid, database, email, and AI — they differ only in billing tables, gating, and the
zone they primarily live in. Taglines: customer-facing *"Every dollar, building
on the last."* (`copy.tagline`); coach-facing *"Coach the habit. Compound the
results."* (`copy.taglineCoach` — shown wherever the AUDIENCE is a coach:
coach-recipient emails, the client-snapshot PDF, `/coaches*`/`/for-coaches`
marketing footer; never on consumer surfaces).

The four product zones (route groups in `app/`, enforced by `middleware.ts`):

| Zone | Path | Who gets in |
|---|---|---|
| **Marketing** `(main)` | `/` | Public |
| **Auth** `(auth)` | `/login`, `/signup`, `/auth/*` | Public |
| **Consumer app** `(app)` | `/app/*` | Active/trialing consumer sub **OR** active coach sub |
| **Coach platform** `(coach)` | `/coach/*` | role coach/admin **AND** approved profile **AND** active coach sub |
| **Admin** `(admin)` | `/admin/*` | role admin **AND** email == `ADMIN_EMAIL` |

Full surface inventory: [app-overview.md](../app-overview.md) §§6–9.

---

## 3. Why two workers (the split that shapes everything)

OpenNext owns the main worker's entry point (`.open-next/worker.js`), so background
work that needs queues, cron triggers, Durable Objects, or Workflows **cannot** live in
it. Hence a second, hand-written worker (`src/workers/queue-consumer.ts`).

```
MAIN WORKER (wrangler.jsonc)              CONSUMER WORKER (wrangler.consumer.jsonc)
─────────────────────────────            ───────────────────────────────────────────
Serves all HTTP requests                 Drains all 5 queues + the DLQ
RSC + Server Actions + /api/*            Runs the 5 cron slots (scheduled())
Synchronous, user-facing, <15s CPU       Hosts NotificationHub Durable Object
Enqueues async work                      Hosts the 2 Workflows
                                         Sends all queued email + native push
        │                                         │
        └──── service binding: CONSUMER ─────────►│
        │◄──── service binding: MAIN_APP ──────────┘
```

**The service-binding bounce is load-bearing.** Some logic (Plaid revoke, seat
reconcile, hard-delete, home-value refresh, export drain) needs OpenNext's
`getCloudflareContext`/`getEnvAsync`, which only resolves inside the Next.js worker.
So the consumer's cron *calls back* into the main worker over the `MAIN_APP` service
binding at `/api/jobs/*` (bearer-authed with `JOBS_TRIGGER_SECRET`) rather than running
that logic itself. Conversely, the main worker calls *out* to the consumer via the
`CONSUMER` binding when it needs a Durable Object. Detail: [02-infrastructure.md](02-infrastructure.md).

> **Operational rule:** deploy the consumer **after** the main worker for the same env,
> and set shared secrets on **both**. Full procedure in [CLAUDE.md](../../CLAUDE.md)
> "Deploy Procedure".

---

## 4. The four mental models

### 4.1 Identity & data isolation (no RLS)

D1 is plain SQLite — there is **no row-level security**. Two non-negotiable rules:

1. The user id comes from `await getUser()` (Supabase session cookie, web) or the
   verified **bearer JWT** (`getApiUser()`, mobile) — **never** from a request body or
   URL param.
2. **Every query filters by `user_id`** (or `household_id` for shared resources). There
   is no database-level backstop; the filter *is* the security boundary.

There are no foreign keys or cascades across the six databases, so any delete outside
`core` must be issued explicitly (this is why account deletion is a Workflow, not a
`DELETE … CASCADE`).

### 4.2 Web ↔ mobile parity (the shared-helper pattern)

```
Web Server Action  ─┐
                    ├─► lib/mutations/<domain>.ts  ─► D1 (+ cache bust, + enqueue)
Mobile /api/* route ─┘        (the single source of write truth)
```

Web can't be reached by mobile (Server Actions are web-only RPC), so the same business
logic is exposed twice. Both entry points call the same `lib/mutations/` helper, which
wraps the **D1 Sessions API** (`openWriteSession` + `flushBookmark`) for read-your-writes
on replicas. The request/response **shapes** are pinned in `schemas/api/responses.ts`
(server uses `satisfies`, mobile re-exports via `import type` so no Zod ships in the RN
bundle). **Stable error codes are part of the contract — never rename one.** Detail:
[03-request-lifecycle-and-auth.md](03-request-lifecycle-and-auth.md) §4.

### 4.3 Caching & the bust-hook discipline

Hot reads are cached in `KV_CACHE`. Every cache has a **mandatory invalidation
function** that the write path must call. The canonical hook is
`invalidateRecurringCaches(userId, env)`, which busts recurring/bills/income **and** the
dashboard-aggregate + wealth-building caches in one call — every transaction-write path
calls it. Other busts: `invalidateProfileCache`, `invalidateCategoriesForUser`,
`invalidateGateCache`, `invalidateCoachDirectoryCache`. The full contract list is in
[CLAUDE.md](../../CLAUDE.md) "Active Contracts"; the cache inventory (key, TTL, bust) is
in [03-request-lifecycle-and-auth.md](03-request-lifecycle-and-auth.md) §5.

### 4.4 Budget methods are pluggable

The app supports **six** budgeting methods (Plan-Ahead / three-bucket, zero-based,
50/30/20, custom coach-defined, Pay-Yourself-First, Envelope). They share one
resolution pipeline (`resolveClientBudgetMethod`), one mapping pipeline (rules → links →
AI), and one page-framing layer (`getMethodPageContext`). Method-specific structure is a
JSON `method_data` column on `budget_setup` plus a few per-method tables. **Never assume
the three-bucket method** anywhere in shared code. Detail:
[07-domains-and-flows.md](07-domains-and-flows.md) §Budget methods and
[specs/budget-methods.md](../../specs/budget-methods.md).

---

## 5. Tech stack at a glance

| Layer | Choice |
|---|---|
| Hosting | Cloudflare Workers via **OpenNext** (`@opennextjs/cloudflare`) |
| Framework | **Next.js 16** App Router + React 19 + Tailwind v4 |
| Language | TypeScript strict (no `any`, no unexplained `@ts-ignore`) |
| Auth | **Supabase** magic link (ES256 JWT — verified via JWKS, not HS256) |
| App data | Cloudflare **D1** ×6 (SQLite, no RLS) |
| Cache | Cloudflare **KV** (`KV_CACHE`) + D1 `cache` DB for intelligence tables |
| Files | Cloudflare **R2** (`compound-files` + the OpenNext incremental cache bucket) |
| Bank data | **Plaid** (transactions, balances, recurring streams, investments) |
| Billing | **Paddle** (Merchant of Record) — Stripe removed 2026-06-16 |
| Email | **Resend** (transactional + marketing Contacts/Topics) |
| CMS | **Sanity** (blog/resources; Studio at `/studio`, dev-only) |
| AI | Cloudflare **Workers AI** via **AI Gateway** + **Vectorize** embeddings |
| Push | Web Push (VAPID) + **FCM** (native, via APNs proxy for iOS) |
| Home value | **RentCast** AVM (behind a provider abstraction) |
| Feature flags | Cloudflare **Flagship** (`FLAGS` binding) |
| Analytics | Cloudflare **Analytics Engine** (`compound_events`) |
| Errors/traces | **Sentry** (server + consumer + browser) |
| Mobile | **Expo SDK 54** / React Native + expo-router v6 + NativeWind |

Next: [02-infrastructure.md](02-infrastructure.md) for every binding, queue, cron, and
the deploy procedure.
