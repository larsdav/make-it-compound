# Make It Compound

One product, two purchase paths, under one Next.js app:

- **Compound** — the budgeting app. Marketed coach-first at `makeitcompound.com`.
- **Primary buyer:** financial coaches, advisors, and planners — pay $79 / $159 / $299 per month via `coach_subscriptions`, get the `/coach/*` dashboard + their own Compound app included, plus 10/30/50 sponsored client seats (extra seats $10/mo each).
- **Secondary buyer:** individuals — pay Base $9.99/mo or $99/yr (Plus $16.99/mo or $169/yr) via `subscriptions` to use `/app/*` on their own.

Everything runs on the same codebase at `makeitcompound.com`, uses Supabase for auth identity (data lives in Cloudflare D1), and shares Paddle for billing (with separate product/price IDs per buyer path). Paddle is the sole billing provider — Stripe was removed 2026-06-16; all processor interaction goes through `getBillingProvider()` ([lib/billing](lib/billing)).

> **New here? Start with [docs/app-overview.md](docs/app-overview.md)** — the whole-app front door: zones, every UI surface, flows, and the golden rules, all linking into the per-domain specs.

See [docs/architecture/](docs/architecture/) for the engineering deep-dive (system diagram, infrastructure/bindings, request lifecycle, full data model, both clients, end-to-end flows), [specs/](specs/) for the per-domain behavioral contracts, [SECURITY.md](SECURITY.md) for the security posture, and [RUNBOOK.md](RUNBOOK.md) for incident response.

---

## Tech stack

| Layer | Choice |
|---|---|
| Hosting | Cloudflare Workers (via `@opennextjs/cloudflare`; legacy "Pages" wording = Workers) |
| Framework | Next.js 16 App Router + Tailwind CSS 4 |
| Language | TypeScript (strict mode) |
| CMS / blog | Sanity |
| Auth | Supabase — **auth identity only** (magic link, ES256 JWTs verified via JWKS) |
| App data | Cloudflare **D1** — six SQLite databases, no RLS (every query filters by `user_id`) |
| Financial data | Plaid (`/transactions/sync`, transactions product only) |
| Payments | Paddle Billing (Merchant of Record; consumer + coach product lines) |
| Email | Resend (HTML + plain-text, Svix-signed webhooks for delivery/open tracking) |
| Tests | Jest + React Testing Library |

`@opennextjs/cloudflare` adapts Next's server runtime to Cloudflare Workers. Local dev still uses Node via `next dev`.

---

## Local development from scratch

### Prerequisites

- **Node 20+** (use `nvm install 20`)
- **npm 10+**
- A **Supabase project** — create one at supabase.com (used for **auth identity only**; app data lives in Cloudflare D1)
- A **Cloudflare account** with Wrangler authed (`npx wrangler login`) for the D1/KV/Workers bindings
- A **Plaid sandbox** account (free) for the Plaid integration
- A **Paddle sandbox account** with the consumer prices (Base + Plus, monthly + annual) and three coach prices created
- A **Resend** account with `makeitcompound.com` (or a stand-in dev domain) verified

### Setup

```bash
# 1. Clone + install
git clone <repo-url> make-it-compound
cd make-it-compound
npm install

# 2. Wire up env. `.dev.vars` is a template, `.env.local` is yours and gitignored.
cp .dev.vars .env.local
# … then fill .env.local with real values (see "Environment variables" below)

# 3. Apply D1 migrations to your dev databases
npm run migrate:dev

# 4. Start the dev server
npm run dev          # http://localhost:3000

# 5. Sanity check
npx tsc --noEmit && npm test && npm run lint
```

### Useful local commands

| Command | What it does |
|---|---|
| `npm run dev` | Local Next dev server (Node runtime) |
| `npm test` | Jest test suite |
| `npm run test:watch` | Jest in watch mode |
| `npm run test:coverage` | Jest with coverage report |
| `npm run lint` | ESLint over `app/` and `lib/` |
| `npx tsc --noEmit` | Type-check without emitting |
| `npm run analyze` | Webpack bundle analyzer → `.next/analyze/*.html` |
| `npm run preview` | Build + serve via OpenNext (Cloudflare-compatible) |

---

## Environment variables

Every variable the app reads is validated by Zod at startup ([schemas/env.ts](schemas/env.ts)). The required group fails the build if any is missing; optional ones gate feature paths and the app degrades cleanly.

### Required (production startup blocker)

| Variable | Description | Example |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL from Supabase dashboard. HTTPS only (localhost OK in dev). | `https://abcdefg.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public anon key — safe in client bundles. | `eyJhbGciOiJIUzI1NiIs…` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key. **Server-only** — used for auth admin operations (lookup, sign-out, delete user). | `eyJhbGciOiJIUzI1NiIs…` |
| `DATA_ENCRYPTION_KEY` | 64-char hex (32 bytes). AES-256-GCM key for Plaid tokens + coaching notes. Generate with `openssl rand -hex 32`. | `0123…abcd` |
| `RESEND_API_KEY` | Resend API key. | `re_xxxxxxxxxxxx` |

### Plaid

| Variable | Description |
|---|---|
| `PLAID_CLIENT_ID` | Plaid dashboard → Team Settings → Keys |
| `PLAID_SECRET` | Per-environment secret (sandbox / development / production) |
| `PLAID_ENV` | `sandbox`, `development`, or `production` |
| `PLAID_WEBHOOK_SECRET` | Used to verify inbound Plaid webhooks |
| `PLAID_COST_PER_ACCOUNT` | USD per connected ACCOUNT per month — drives admin cost dashboard. Default `0.30` (Plaid 2026 model). Legacy `PLAID_COST_PER_ITEM` is still read as fallback. |
| `PLAID_COST_REFRESH_PER_CALL` | USD per `/api/plaid/refresh-balance` call. Default `0.12` |

### Paddle — consumer

Paddle is the sole billing provider (Stripe removed 2026-06-16). Full env reference + behavior lives in [CLAUDE.md](CLAUDE.md) "Environment Variables".

| Variable | Description |
|---|---|
| `PADDLE_API_KEY` | Bearer token for the Paddle Billing REST API |
| `PADDLE_ENV` | `sandbox` (default) or `production` |
| `PADDLE_WEBHOOK_SECRET` | Notification-destination secret — verifies the `Paddle-Signature` HMAC on `/api/webhooks/paddle` |
| `PADDLE_CLIENT_TOKEN` | Public client-side token for Paddle.js (checkout overlay + Retain) |
| `PADDLE_MONTHLY_PRICE_ID` | `pri_…` consumer Base monthly ($9.99/mo) |
| `PADDLE_ANNUAL_PRICE_ID` | `pri_…` consumer Base annual ($99/yr) |
| `PADDLE_PLUS_MONTHLY_PRICE_ID` | `pri_…` Compound Plus monthly ($16.99/mo) |
| `PADDLE_PLUS_ANNUAL_PRICE_ID` | `pri_…` Compound Plus annual ($169/yr) |

### Paddle — coach platform

| Variable | Description |
|---|---|
| `PADDLE_COACH_STARTER_PRICE_ID` | `pri_…` for $79/mo, 10-client plan (10 sponsored seats included) |
| `PADDLE_COACH_GROWTH_PRICE_ID` | `pri_…` for $159/mo, 30-client plan (30 sponsored seats included) |
| `PADDLE_COACH_PRO_PRICE_ID` | `pri_…` for $299/mo, unlimited (50 sponsored seats included) |
| `PADDLE_COACH_SEAT_PRICE_ID` | `pri_…` for the $10/seat/mo sponsored-seat overage add-on |

### Email + tracking

| Variable | Description |
|---|---|
| `RESEND_FROM_EMAIL` | Sender domain. Defaults to `noreply@makeitcompound.com`. |
| `RESEND_WEBHOOK_SECRET` | `whsec_…` from Resend webhook config. Required for `/api/webhooks/resend` to accept events — without it the route returns 404. |

### Shared secrets — cron + job triggers

Generate each with `openssl rand -hex 32`. All optional in dev; required in production for the corresponding feature.

| Variable | Used by |
|---|---|
| `HEALTH_CHECK_SECRET` | Bearer for `/api/health`. Mirror to GitHub Actions repo secret of the same name. |
| `JOBS_TRIGGER_SECRET` | Bearer for `/api/jobs/*` reconciliation triggers (set on both workers). |
| `COST_MONITOR_TRIGGER_SECRET` | Bearer for the daily cost-monitor cron path. |

### Admin + alerting

| Variable | Description |
|---|---|
| `ADMIN_EMAIL` | Only this email gets the `admin` role at the app layer. Required for `/admin/*` access. |
| `ADMIN_ALERT_EMAIL` | Where cost-monitor + anomaly alerts go. Defaults to `ADMIN_EMAIL`. |

### Marketing + analytics (all optional)

| Variable | Description |
|---|---|
| `NEXT_PUBLIC_SITE_URL` | Origin URL — defaults to `https://makeitcompound.com`. |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile widget for signup/apply captchas. |
| `NEXT_PUBLIC_SANITY_PROJECT_ID`, `NEXT_PUBLIC_SANITY_DATASET`, `SANITY_API_TOKEN` | CMS for `/blog`. |
| `NEXT_PUBLIC_CF_ANALYTICS_TOKEN`, `NEXT_PUBLIC_GA_ID` | Cloudflare Web Analytics / GA4. |
| `RESEND_MARKETING_API_KEY`, `RESEND_TOPIC_NEWSLETTER_ID`, `RESEND_TOPIC_PRODUCT_UPDATES_ID` | Newsletter / marketing email via Resend (full-access key + Topic ids). |
| `NEXT_PUBLIC_SENTRY_DSN` | Runtime DSN read by `lib/sentry-config.ts` (set on the worker). |
| `SENTRY_AUTH_TOKEN` | Build-time CI only — used by the Sentry webpack plugin to upload source maps; never set on the worker. |

The full template lives in [`.dev.vars`](.dev.vars).

---

## Database migrations

Migrations are **Cloudflare D1** files in [`src/db/migrations/`](src/db/migrations/),
numbered `0001_…` upward. Each carries a `-- Apply to: compound-<db>` comment on
line 1–2 that routes it to the right database (one of the six D1 DBs), and each is
**idempotent and additive** — the runner records applied filenames in a
`schema_migrations` table per DB and skips them on re-run.

### Apply migrations

```bash
npm run migrate:dev          # apply pending migrations to all dev DBs
npm run migrate              # apply pending migrations to all prod DBs
npm run migrate:status:dev   # show applied vs pending (dev)
npm run migrate:dry-run      # preview what would apply to prod
```

A new migration file must include the `-- Apply to:` comment or the runner errors.
Full discipline + query rules: [specs/database-and-migrations.md](specs/database-and-migrations.md).
There is no Supabase/Postgres type-gen step — D1 is plain SQLite and types come
from the Zod schemas in `schemas/`.

### Background jobs & crons

Scheduled work runs as **Cloudflare cron triggers on the consumer worker**
(`src/workers/cron/`) — not Supabase Edge Functions or `pg_cron`. The daily pass
(`runDailyCron`, 02:00 UTC) handles transaction archival, retention sweeps, D1
size checks, Plaid orphan detection, and cost alerts; other crons cover cost
alerts, the weekly budget-health score, the mid-month nudge, and the monthly
report. Durable, multi-step jobs (Plaid onboarding sync, account deletion) run as
Cloudflare Workflows. See
[specs/background-jobs-and-workers.md](specs/background-jobs-and-workers.md) and
[docs/workflows.md](docs/workflows.md).

---

## Tests

```bash
npm test              # Run once
npm run test:watch    # Watch mode
npm run test:coverage # With coverage
```

Jest config splits between Node and jsdom by file pattern (see `jest.config.ts`). Component tests use React Testing Library.

CI runs `tsc + lint + test + build` on every PR via [`.github/workflows/ci.yml`](.github/workflows/ci.yml). The build placeholder env vars in that file satisfy the Zod schema's required group so the build can complete without a real Supabase project.

---

## Deployment

Production runs on **Cloudflare Workers** (two workers: the main Next app + the
consumer worker) via the OpenNext adapter. **Deploys are manual** (not
auto-on-push) and **always run D1 migrations first, to both envs for a full
deploy**. The canonical, authoritative sequence — including the mandatory
`Remove-Item -Recurse -Force .open-next` between dev↔prod targets and "deploy the
consumer worker after the main worker" — lives in
[CLAUDE.md](CLAUDE.md) "Deploy Procedure". The short version:

```powershell
npm run migrate:dev            # apply pending D1 migrations to dev
Remove-Item -Recurse -Force .open-next
npm run deploy:dev             # main worker (dev)
npm run consumer:deploy:dev    # consumer worker (dev)
# repeat with migrate / deploy / consumer:deploy for prod
npm run preview                # local Cloudflare-compatible build
```

### Rolling out a schema change

Migrations are **D1** files (`src/db/migrations/NNNN_*.sql`), each routed by its
`-- Apply to: compound-<db>` comment and tracked idempotently in a
`schema_migrations` table per database. `npm run migrate[:dev]` applies pending
files; it's safe to re-run. Schema must never lag the worker, so the migrate step
runs first on every deploy. Keep migrations additive where possible (new columns
nullable) so old reads don't break mid-deploy. Detail:
[specs/database-and-migrations.md](specs/database-and-migrations.md).

### Rollbacks

- **Code:** re-run the deploy from a prior commit (workers don't auto-roll-back).
- **Schema:** never write down-migrations for additive changes; if a migration
  breaks something, add a new forward migration that undoes only the broken part.

See [RUNBOOK.md](RUNBOOK.md) for the full rollback procedure including correlated
config in Paddle + Resend.

### Go-live checklist

The one-time tasks that have to happen **before** the first real user signs up —
creating the Paddle products + price IDs, generating the trigger secrets, setting
secrets on both workers, DNS for Resend deliverability, flipping `SIGNUPS_ENABLED`
— live in the **Pre-Deployment Checklist** in [CLAUDE.md](CLAUDE.md). Run through it once.

---

## Repository layout

```
app/                          Next.js App Router
├── (main)/                   Marketing + public surface
├── (app)/                    Compound consumer app (/app/*)
├── (coach)/                  Compound for Coaches (/coach/*)
├── (admin)/                  Platform admin (/admin/*)
├── (auth)/                   Sign-in / signup / MFA flows
├── api/                      Server routes, webhooks
└── unsubscribe/              Public unsubscribe endpoint

lib/
├── coach/                    Coach-platform domain (apps, billing, invites, notes, limits)
├── plaid/                    Plaid sync, revoke, refresh-balance
├── queue/                    Background worker + dead-letter
├── lifecycle/                Account deletion (soft + hard)
├── hooks/                    React hooks (Realtime, Plaid status, optimistic)
├── supabase/                 Server + admin client wrappers
├── admin/                    Admin metrics aggregator
├── email.ts                  Transactional email sends (Resend wrapper)
├── notifications.ts          In-app notifications + bell
├── encryption.ts             AES-256-GCM field-level
├── audit.ts                  Audit log writer
├── billing/                  Provider abstraction (getBillingProvider) + Paddle impl + webhook parsing
└── …

src/
├── db/migrations/            Cloudflare D1 migrations (0001_… upward, one per file)
└── workers/                  Consumer worker: queue consumers (queue-consumer.ts) + cron/ (daily, cost-alerts, monthly-report, …)

components/                   Shared React components
schemas/                      Zod validators (env + domain)
__tests__/                    Jest test suites
```

---

## Brand naming

| Term | Use it for |
|---|---|
| **Make It Compound** | The overall brand, the coaching business, the content platform |
| **Compound** | The consumer budgeting app product |
| **Compound for Coaches** | The B2B coach-platform product |

`CLAUDE.md` has the long-form brand notes plus copy conventions.

---

## Documentation

- **[docs/app-overview.md](docs/app-overview.md)** — the whole-app front door: zones, every UI surface, flows.
- **[docs/architecture/](docs/architecture/)** — engineering deep-dive: system diagram, infrastructure/bindings/crons, request lifecycle & auth, full data model, web + mobile clients, end-to-end sequence diagrams.
- **[specs/](specs/)** — per-domain behavioral contracts (invariants, data model, flows). [specs/00-architecture.md](specs/00-architecture.md) is the architecture behavioral-contract anchor.
- **[SECURITY.md](SECURITY.md)** — security posture, encryption, explicit `user_id` scoping (D1 has no RLS), incident response, key rotation.
- **[RUNBOOK.md](RUNBOOK.md)** — ops procedures (outages, rollbacks, manual triggers, user deletion).
- **[CLAUDE.md](CLAUDE.md)** — operational playbook (deploy procedure, env vars, active contracts, pre-deployment checklist).

---

## License + contact

Proprietary. Questions: `hello@makeitcompound.com`.
