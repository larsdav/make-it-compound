# Make It Compound

One product, two purchase paths, under one Next.js app:

- **Compound** — the budgeting app. Marketed coach-first at `makeitcompound.com`.
- **Primary buyer:** financial coaches, advisors, and planners — pay $49 / $99 / $199 per month via `coach_subscriptions`, get the `/coach/*` dashboard + their own Compound app included.
- **Secondary buyer:** individuals — pay $12/mo or $99/yr via `subscriptions` to use `/app/*` on their own.

Everything runs on the same codebase at `makeitcompound.com`, shares Supabase for auth + storage, and shares Stripe for billing (with separate product/price IDs per buyer path). See [ARCHITECTURE.md](ARCHITECTURE.md) for the full topology, [SECURITY.md](SECURITY.md) for the security posture, and [RUNBOOK.md](RUNBOOK.md) for incident response.

---

## Tech stack

| Layer | Choice |
|---|---|
| Hosting | Cloudflare Pages (via `@opennextjs/cloudflare`) |
| Framework | Next.js 16 App Router + Tailwind CSS 4 |
| Language | TypeScript (strict mode) |
| CMS / blog | Sanity |
| Auth + DB | Supabase (PostgreSQL + Auth + Realtime + Edge Functions) |
| Financial data | Plaid (`/transactions/sync`) |
| Payments | Stripe (consumer + coach product lines) |
| Email | Resend (HTML + plain-text, Svix-signed webhooks for delivery/open tracking) |
| Tests | Jest + React Testing Library |

`@opennextjs/cloudflare` adapts Next's server runtime to Cloudflare Workers. Local dev still uses Node via `next dev`.

---

## Local development from scratch

### Prerequisites

- **Node 20+** (use `nvm install 20`)
- **npm 10+**
- A **Supabase project** — create one at supabase.com, link it locally with `supabase link --project-ref <id>`
- A **Plaid sandbox** account (free) for the Plaid integration
- A **Stripe test account** with two consumer prices + three coach prices created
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

# 3. Apply database migrations
supabase db push     # OR paste each .sql file from supabase/migrations/ in order

# 4. Regenerate Supabase types after a schema change
supabase gen types typescript --project-id <project-id> > supabase/types.ts

# 5. Start the dev server
npm run dev          # http://localhost:3000

# 6. Sanity check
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
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role key. **Server-only**, bypasses RLS. | `eyJhbGciOiJIUzI1NiIs…` |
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

### Stripe — consumer

| Variable | Description |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_live_…` or `sk_test_…` |
| `STRIPE_PUBLISHABLE_KEY` | `pk_live_…` or `pk_test_…` |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Only if loading Stripe.js client-side directly |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` — verifies `/api/webhooks/stripe` |
| `STRIPE_MONTHLY_PRICE_ID` | `price_…` for the $12/mo consumer plan |
| `STRIPE_ANNUAL_PRICE_ID` | `price_…` for the $108/yr consumer plan |

### Stripe — coach platform

| Variable | Description |
|---|---|
| `STRIPE_COACH_STARTER_PRICE_ID` | `price_…` for $49/mo, 10-client plan |
| `STRIPE_COACH_GROWTH_PRICE_ID` | `price_…` for $99/mo, 30-client plan |
| `STRIPE_COACH_PRO_PRICE_ID` | `price_…` for $199/mo, unlimited |

### Email + tracking

| Variable | Description |
|---|---|
| `RESEND_FROM_EMAIL` | Sender domain. Defaults to `noreply@makeitcompound.com`. |
| `RESEND_WEBHOOK_SECRET` | `whsec_…` from Resend webhook config. Required for `/api/webhooks/resend` to accept events — without it the route returns 404. |

### Shared secrets — cron + edge function triggers

Generate each with `openssl rand -hex 32`. All optional in dev; required in production for the corresponding feature.

| Variable | Used by |
|---|---|
| `HEALTH_CHECK_SECRET` | Bearer for `/api/health`. Mirror to GitHub Actions repo secret of the same name. |
| `JOBS_TRIGGER_SECRET` | Bearer for `/api/jobs/*` cron triggers. |
| `RETENTION_TRIGGER_SECRET` | Bearer for `nightly-retention` edge function. |
| `COST_MONITOR_TRIGGER_SECRET` | Bearer for `daily-cost-monitor` edge function. |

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
| `CONVERTKIT_API_KEY`, `NEXT_PUBLIC_CONVERTKIT_FORM_ID` | Newsletter signup. |
| `SENTRY_DSN`, `SENTRY_AUTH_TOKEN` | Set once you wire Sentry (the shim in `lib/observability.ts` is ready). |

The full template lives in [`.dev.vars`](.dev.vars).

---

## Database migrations

Migrations live in [`supabase/migrations/`](supabase/migrations/) and are numbered `0000_…` through `0032_…`. Each is **idempotent and additive** — re-running an existing migration is a no-op.

### Apply migrations

```bash
# Recommended — uses the Supabase CLI's migration runner
supabase db push

# Alternative — paste each migration into the Supabase SQL editor in order
```

### Regenerate types

After any schema change, regenerate the TypeScript types:

```bash
supabase gen types typescript --project-id <project-id> > supabase/types.ts
```

Diff the result against the manually maintained additions in `supabase/types.ts` — anything we declare by hand (Compound for Coaches tables, notifications, email_events) should still be present.

### Schedule the edge functions

Two edge functions need scheduled invocations. Set these via the Supabase Dashboard → Edge Functions → schedule:

| Function | Cron | What it does |
|---|---|---|
| `nightly-retention` | `30 3 * * *` (03:30 UTC) | Archives old transactions, purges processed webhooks, flags stale items |
| `daily-cost-monitor` | `0 13 * * *` (13:00 UTC) | Plaid orphan detection, cost threshold alerts, expires stale coach invitations |

There's also a `pg_cron` job for monthly partition maintenance — added once via the SQL editor:

```sql
select cron.schedule('maintain-monthly-partitions', '15 3 * * *',
  $$select public.maintain_monthly_partitions();$$);
```

---

## Tests

```bash
npm test              # Run once
npm run test:watch    # Watch mode
npm run test:coverage # With coverage
```

Jest config splits between Node and jsdom by file pattern (see `jest.config.ts`). Component tests use React Testing Library.

CI runs `tsc + lint + test + build` on every PR via [`.github/workflows/ci.yml`](.github/workflows/ci.yml). The build placeholder env vars in that file satisfy the Zod schema's required group so the build can complete without a real Supabase project.

**Current count:** 40 test suites, 479+ tests.

---

## Deployment

Production is **Cloudflare Pages** with the OpenNext adapter. Every push to `main` triggers a deploy:

1. Cloudflare Pages clones the repo.
2. Build command: `npm run deploy` (via `opennextjs-cloudflare build && opennextjs-cloudflare deploy`).
3. Cloudflare injects the production env vars at runtime.

### Manual deploy

```bash
# Build + push to the configured CF Pages project
npm run deploy

# Build + preview locally (Cloudflare-compatible)
npm run preview
```

### Rolling out a schema change

Migrations run **separately** from code deployment — Cloudflare Pages doesn't touch Supabase. The safe order:

1. Make the migration additive-only (new columns nullable, new tables/policies don't break old reads).
2. `supabase db push` against the production project **before** the code that depends on it deploys.
3. Push code to `main`. CF Pages deploys.
4. Regenerate types. Commit the diff.
5. Once confident, optionally tighten the schema (NOT NULL, drop legacy columns) in a follow-up migration.

### Rollbacks

- **Code:** Cloudflare Pages → Deployments → Rollback (one click).
- **Schema:** never write down-migrations for additive changes. If a migration breaks something, write a new `_revert_*.sql` that undoes only the broken part.

See [RUNBOOK.md](RUNBOOK.md) for the full rollback procedure including correlated config in Supabase + Stripe + Resend.

### Go-live checklist

A separate document — [`GO_LIVE.md`](GO_LIVE.md) — covers the one-time tasks that have to happen **before** the first real user signs up: creating the 5 Stripe products, generating the trigger secrets, scheduling the edge functions, DNS for Resend deliverability, etc. Run through it once.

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
├── stripe.ts                 Stripe SDK + price-id classification
└── …

supabase/
├── migrations/               0000 … 0032
├── functions/
│   ├── nightly-retention/    Edge function (Deno)
│   └── daily-cost-monitor/   Edge function (Deno)
└── types.ts                  Hand-maintained schema types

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

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — system topology, data flow, auth flow, webhook flow.
- **[SECURITY.md](SECURITY.md)** — security posture, encryption, RLS structure, incident response, key rotation.
- **[RUNBOOK.md](RUNBOOK.md)** — ops procedures (outages, rollbacks, manual triggers, user deletion).
- **[GO_LIVE.md](GO_LIVE.md)** — one-time production go-live checklist.
- **[CLAUDE.md](CLAUDE.md)** — long-form context for AI-assisted coding sessions.

---

## License + contact

Proprietary. Questions: `hello@makeitcompound.com`.
