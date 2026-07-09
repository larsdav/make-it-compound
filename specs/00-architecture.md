# Architecture

## Purpose

Make It Compound is the brand and coaching business; **Compound** is the
budgeting app product. It is a single Next.js (App Router) project that serves
**one product with two purchase paths** — coaches (primary B2B buyer) and
individuals (secondary self-serve buyer) — deployed to Cloudflare Workers via
OpenNext. Auth identity is Supabase; all application data lives in Cloudflare
D1. Everything is served from `makeitcompound.com`.

## Invariants

- **Two names, one product, never merged.** "Make It Compound" = the company /
  coaching business / content platform. "Compound" = the budgeting app. Both
  coexist intentionally; copy MUST NOT replace one with the other. Forbidden
  forms: "Make It Compound App", "The Compound App", "MIC Compound".
- **One codebase, two billing surfaces.** Consumer billing (`subscriptions`) and
  coach billing (`coach_subscriptions`) are separate tables, separate Paddle
  prices, separate gating — but share auth, Plaid, DB, and email infrastructure.
- **Auth identity is Supabase only.** The verified user id comes from
  `await getUser()` (cookie) or the bearer-JWT path. It is NEVER read from a
  request body or URL param. See [security.md](security.md).
- **All data is in D1, not Postgres.** Supabase is auth-only. D1 has no RLS, so
  every query filters by `user_id` explicitly. See
  [database-and-migrations.md](database-and-migrations.md).
- **Two deployed workers.** The main worker (Next app) and the consumer worker
  (queues, crons, Durable Objects). Secrets and bindings that both need must be
  set on BOTH. See [background-jobs-and-workers.md](background-jobs-and-workers.md).
- **Deploys run migrations first, to BOTH envs for a full deploy.** Schema must
  never lag the worker. The canonical procedure is in [CLAUDE.md](../CLAUDE.md)
  "Deploy Procedure" — that section is authoritative for operations.
- **Handled client errors must be observable.** A caught error in a browser
  component is invisible to Sentry by default (the SDK only auto-captures
  *unhandled* errors + error-boundary throws), and the server logger
  (`lib/log.ts`) no-ops its Sentry forward in the browser. So every meaningful
  client `catch` calls `logClientError(event, err, { module })`
  ([lib/log-client.ts](../lib/log-client.ts)) — it captures a Sentry Issue
  (tagged `evt`/`module`, PII-scrubbed via the shared `beforeSend`) AND mirrors
  a `console.error` line. All `error.tsx`/`global-error.tsx` boundaries use it
  (NOT the server `logger`) so client render crashes actually reach Sentry.
  Low-stakes high-frequency UI toggles may stay toast-only to avoid Issue noise.
- **Client `fetch` that gates a spinner must have a timeout.** A bare `fetch`
  only rejects on a *network* failure, so a stalled (accepted-but-silent) server
  pins the spinner forever even behind a `try/catch`. Read-on-mount loads use
  `fetchJson(url, { timeoutMs, retries })` ([lib/fetch-json.ts](../lib/fetch-json.ts)),
  which bounds the wait with `AbortSignal.timeout` and adds opt-in exponential-
  backoff retry. **Retry is for idempotent requests only** (GET, or a deduped
  POST) — never a payment/irreversible write; the helper defaults to `retries: 0`.

## Product model

| | |
|---|---|
| **Brand / company** | Make It Compound |
| **Product** | Compound — the budgeting app |
| **Primary buyer** | Coaches / advisors / planners — $79 / $159 / $299 per month via `coach_subscriptions`. Their plan **includes** their own Compound consumer app + 10/30/50 sponsored client seats (overage $10/seat/mo). |
| **Secondary buyer** | Individuals — Base $9.99/mo or $99/yr (Plus $16.99/mo or $169/yr) via `subscriptions`. May connect a coach at any time. |
| **Audience** | Middle-income families. |
| **Brand voice** | Motivational, energetic, approachable — not corporate. |
| **Taglines** | Customer-facing (default): *"Every dollar, building on the last."* (`copy.tagline`, [lib/copy.ts](../lib/copy.ts) / `mobile/constants/copy.ts`). Coach-facing: *"Coach the habit. Compound the results."* (`copy.taglineCoach`) — shown wherever the AUDIENCE is a coach: coach-recipient emails (audience-selected shells, see [notifications-and-realtime.md](notifications-and-realtime.md) §Email), the client-snapshot PDF footer, the `/coaches*`/`/for-coaches` marketing footer, and coach outreach. Selection is by RECIPIENT, not topic — client-recipient mail about a coach and mixed surfaces (auth, mobile login) keep the customer tagline. |

## Zones

| Zone | Path | Access requirement |
|---|---|---|
| Marketing site | `/` and siblings | Public |
| Customer app | `/app/*` | Active/trialing consumer sub **OR** active coach sub (coach plans bundle the app) |
| Coach platform | `/coach/*` | role coach/admin **AND** approved `coach_profiles` **AND** (for most routes) active `coach_subscriptions` |
| Platform admin | `/admin/*` | role admin **AND** email == `ADMIN_EMAIL` |

Route groups in `app/`: `(main)` marketing, `(auth)` auth flows, `(app)` consumer
app, `(coach)` coach platform, `(admin)` admin. The full route inventory is in
[mobile-and-api.md](mobile-and-api.md) (API) and each domain spec (pages).

## Tech stack

| Layer | Tool |
|---|---|
| Hosting | Cloudflare Workers (via OpenNext); legacy refs to "Pages" mean Workers |
| Frontend | Next.js App Router + Tailwind |
| Language | TypeScript strict mode (no `any`, no unexplained `@ts-ignore`) |
| Auth | Supabase magic link (ES256 JWTs — verify via JWKS, not HS256) |
| Data | Cloudflare D1 (six databases) |
| Financial data | Plaid (transactions product only) |
| CMS/Blog | Sanity |
| Payments | Paddle (Merchant of Record) |
| Email | Resend |
| AI | Cloudflare Workers AI via AI Gateway + Vectorize |
| Error tracking | Sentry (server, consumer worker, and client/browser all live) |
| Booking / video | Calendly / YouTube (external embeds) |

## Repo layout (orientation)

- `app/` — Next App Router routes, grouped by zone (see above).
- `lib/` — domain logic, one folder per domain (`auth`, `coach`, `plaid`,
  `budget`, `ai`, `notifications`, `mutations`, …). `lib/mutations/` holds SQL
  shared by Server Actions and REST mirrors.
- `schemas/` — Zod schemas. `schemas/domain/*` domain models, `schemas/api/*`
  shared request/response shapes, `schemas/env.ts` startup env validation.
- `src/db/schema/{core,ledger,audit,sessions,cache,notifs}.sql` — base D1 schema (six databases).
- `src/db/migrations/NNNN_*.sql` — numbered incremental migrations.
- `src/workers/` — consumer worker entry, crons (`cron/`), Durable Objects,
  workflows.
- `mobile/` — Expo / React Native client (own package, excluded from web
  tsconfig + jest). Shared wire types live in `packages/shared/`.
- `docs/` — operational/architectural references. `specs/` — behavioral contracts.
- `middleware.ts` — session enforcement + gating for all protected routes.
- `wrangler.jsonc` (main worker) + `wrangler.consumer.jsonc` (consumer worker).

## Edge cases & rationale

- **"Cloudflare Pages" is legacy wording.** The app deploys to Workers via
  OpenNext. `serverExternalPackages` does not work (no runtime filesystem) —
  everything is bundled.
- **The marketing site leads with the coach pitch** (coach-first as of
  2026-05-25); individuals are the secondary path. Section order is pinned in
  [marketing-content-legal.md](marketing-content-legal.md).
- **Single platform admin.** Admin is one person, locked at the app layer to
  `ADMIN_EMAIL` — role alone is never sufficient.

## Implemented by

- `middleware.ts` — zone gating entry point
- `next.config.ts`, `open-next.config.ts`, `wrangler.jsonc`,
  `wrangler.consumer.jsonc` — build/deploy config
- `schemas/env.ts` — env validation (fail-fast on missing secrets)
- [CLAUDE.md](../CLAUDE.md) — operational playbook (deploy, contracts, known issues)

## Tests

- `__tests__/` — web unit/integration (jest, not vitest)
- `e2e/` — Playwright
- `mobile/__tests__` — run from inside `mobile/` (`npx vitest run`)
