# Security

## Purpose

The security contract for the whole codebase. These rules are non-negotiable and
apply to every route, action, query, and worker. Many exist because of a specific
past incident — weakening one re-opens that hole.

## Invariants (non-negotiable)

- **Identity is server-derived, always.** D1 has no RLS. Every query MUST filter by
  `user_id`, and that `user_id` MUST come from the server-side Supabase session
  (`await getUser()` / verified bearer JWT) — NEVER from a request body or URL
  param. This is the single most important rule in the codebase.
- **Service role key is server-only.** `SUPABASE_SERVICE_ROLE_KEY` and
  `DATA_ENCRYPTION_KEY` are never prefixed `NEXT_PUBLIC_`, never referenced in
  client code.
- **All secrets in env vars, validated on startup.** `schemas/env.ts` (Zod) fails
  fast if any required var is missing. Nothing hardcoded.
- **All IDs are UUIDs.** No sequential integers anywhere.
- **Field-level encryption (AES-256-GCM)** on Plaid access tokens, Plaid item IDs,
  bank account masks, any third-party OAuth tokens, and session notes. Key in env
  (`DATA_ENCRYPTION_KEY`, 64 hex); `DATA_ENCRYPTION_KEY_V<N>` +
  `ENCRYPTION_KEY_VERSION` support rotation. Decrypted values never logged or
  returned raw.
- **Unauthorized → 404, not 403, on enumerable surfaces.** `/coach/*`, `/admin/*`,
  and `/api/health` return 404 (no body) to unauthorized callers. Cross-user
  resource misses on `/api/*` return 404 (not 403) AND fire
  `detectUnauthorizedAccess` so probes show in the anomaly log.
- **Admin is gated by role AND email, everywhere admin status is checked
  (2026-07-01, AUTH-1/LIFE-4).** `role='admin'` alone is insufficient for
  `/admin/*` **or** the `/coach/*` admin-bypass — email must also match
  `ADMIN_EMAIL`, via the single `isPlatformAdmin(user, env)` check
  (`lib/auth/require-admin.ts`). `/admin/*` fails **CLOSED** when `ADMIN_EMAIL`
  is unset (an unset/typo'd value locks the platform admin out rather than
  widening the gate to any `role='admin'` row) — `schemas/env.ts` hard-requires
  it in production for exactly this reason. Full detail (including the
  `/coach/*` admin-bypass and the middleware fail-closed behavior) in
  [auth-and-sessions.md](auth-and-sessions.md). Admin bypass does NOT cross the
  `session_notes` privacy boundary (see [coach-platform.md](coach-platform.md)).
- **Destructive actions require recent MFA (step-up).** Account deletion, MFA
  factor removal, recovery-code regeneration, session revocation, and data export
  call `requireRecentMfa` and proceed only if a TOTP challenge was passed within
  the step-up window. New destructive actions MUST add the gate. Full mechanism
  (cookies, secrets, flow) in [auth-and-sessions.md](auth-and-sessions.md).
- **Mandatory MFA is enforced server-side on the REST/bearer surface too
  (2026-07-08).** `getApiUser` blocks a caller who HAS a verified TOTP factor
  but presents an `aal1` token on a data route — the same rule the web
  middleware applies before `/app`, extended to `/api/*` (which middleware
  excludes). This closes the gap where a stolen-password `aal1` token, minted
  directly against the public anon key, could read all financial data despite
  enrolled MFA. Factorless (incl. `mfa_exempt`) accounts are unaffected; block
  is fail-OPEN on lookup error; rollout is staged via `MFA_API_ENFORCEMENT`
  (`off`|`log`|`enforce`). The `allowAal1` carve-out set is frozen by
  [__tests__/security/api-mfa-gate.test.ts](../__tests__/security/api-mfa-gate.test.ts).
  Full mechanism in [auth-and-sessions.md](auth-and-sessions.md).
- **All `/api/*` input is Zod-validated.** The canonical idiom is the
  `validateBody` / `validateQuery` helpers in [lib/validate.ts](../lib/validate.ts)
  (which wrap `schema.safeParse` and return the `apiError()` response on failure) —
  **not** a raw `.parse()` call, so a grep for `.parse(` will under-count coverage.
  Three legitimate non-Zod exceptions exist and are intentional, not gaps:
  (1) **file-upload routes** (`profile/avatar`, `coach/avatar`, `coach/brand-logo`)
  validate `content-type` + presence + byte-size + a MIME allowlist instead of a
  body schema; (2) **signature-verified webhooks** (`webhooks/paddle`) validate via
  the provider's `parseWebhook` (Paddle-Signature HMAC), not a body schema; (3) the `vitals` beacon and
  `onboarding/complete` use narrow inline checks (metric allowlist / single
  `acceptedTerms === true` flag). Any OTHER new route that reads a JSON body MUST
  use `validateBody`. Responses strip excess fields; errors are generic (no stack
  traces, no internal field names). New routes return the `{ error, code?, issues? }`
  shape via `apiError()` (`lib/api-error.ts`); legacy-route migration is incremental.
- **Every `/api/*` route enforces its own auth — frozen by a test.** Middleware
  excludes `/api/*` by design, so each route must call `getApiUser()`/
  `requireAdmin()`, verify a webhook signature, or check a shared secret. The
  invariant is enforced by
  [__tests__/security/api-route-auth.test.ts](../__tests__/security/api-route-auth.test.ts):
  every `app/api/**/route.ts` must reference a recognized auth mechanism or be
  explicitly listed in the test's `PUBLIC_ROUTES` allowlist with a reason. CI
  fails on a new unauthenticated route.
- **CORS locked** to production domain + localhost. HTTP always redirects to HTTPS.
- **Plaid webhooks validate the `Plaid-Verification` signature** on every request;
  Paddle + Resend webhooks verify their signatures (`PADDLE_WEBHOOK_SECRET`,
  Svix `RESEND_WEBHOOK_SECRET`).

## Audit logging

Every sensitive event writes to `audit_log` (compound-audit): login/logout, failed
logins, any read/write of financial data, Plaid connect/disconnect, account
deletion, settings changes, anomaly detections. Schema: `id, user_id, action,
resource_type, resource_id, ip_address, user_agent, timestamp, success`. The log is
hash-chained (migration 0006) and integrity-checked by `audit-integrity` cron.

**The chain is append-only — never delete or edit interior rows.** A deleted
parent orphans its descendant (rule 2); an in-place edit fails recomputation
(rule 1). Either trips the daily cron as a SEV-1 tamper signal.

**Chain-coverage boundary (documented 2026-07-08).** The canonical hash payload
(`canonicalRowPayload`, identical in `lib/audit.ts` + `lib/audit-core.ts`)
covers `id, user_id, action, resource_type, resource_id, success, metadata,
created_at`. `ip_address` and `user_agent` are stored but deliberately NOT
chain-covered — treat them as best-effort request context, never as
tamper-evident forensic attribution (an insider with `compound-audit` write
access could rewrite them without tripping the verifier). This is a conscious
trade-off: widening the payload now would need a versioned hash scheme (a
retroactive add breaks every historical `row_hash` and fires the SEV-1 alert).
If versioning is ever introduced, cover these two fields in the new scheme.

**Integrity-cron coverage (2026-07-08; resumable cursor 2026-07-10).** The
daily check walks the 90-day hot window via `(created_at, id)` keyset
pagination (previously: only the oldest 10k rows, leaving recent rows
unverified at any real volume), bounded by a per-run `MAX_ROWS` ceiling (50k).
The scan cursor now PERSISTS in KV (`audit:integrity_cursor`, 120d TTL) across
runs instead of restarting oldest-first every day — a run resumes exactly
where the previous one stopped, cycling the whole window over successive days
and wrapping once a full lap completes. If a single run still exhausts the
ceiling before catching up, it fires a distinct
`[SECURITY] audit-log integrity scan INCOMPLETE` admin alert
(`windowComplete:false`) — now a per-cycle-lag signal (the next run resumes
from the cursor), not a permanent never-verified gap — so silent truncation of
the tamper-detection window is impossible; raise `MAX_ROWS` if that alert
keeps appearing.

**External anchoring (whole-DB-rewrite defense).** The in-DB chain alone cannot
catch a rewrite of the ENTIRE table — a wholesale rewrite re-chains consistently
and would re-verify clean. So the integrity cron also pins the chain HEAD outside
the database: each day it writes the current head `row_hash` to R2 as a
self-chained anchor (`audit-anchors/<YYYY-MM-DD>.json`, `lib/audit.ts`
`writeAuditAnchor`) and re-checks that recently-anchored heads still resolve to a
live row (`verifyAuditAnchors`). A rewrite produces different hashes, so a pinned
head disappears (`head_missing`) and alerts as the strongest tamper signal
(`anchor_chain_break` flags a tampered anchor file). Protect the R2 anchor
objects with bucket object-lock + least-privilege access for the full guarantee.

`audit_log` is
therefore RETAINED across account deletion (see
[data-lifecycle-and-retention.md](data-lifecycle-and-retention.md)) — the product
deletion flow never touches it, and you must never hand-`DELETE` it to scrub a
user. A break is **never** "fixed" by recomputing hashes (that launders evidence).
The only sanctioned way to mark an already-investigated, accepted break (e.g. a
legally-compelled erasure that removed a parent) is to register the exact
(orphanId, deletedParentHash) pair in
[lib/audit-known-breaks.ts](../lib/audit-known-breaks.ts): the verifier forgives
that pair for rule 2 ONLY, so a NEW deletion or any edit still fires.

## Anomaly detection

Alerts logged + emailed to `ADMIN_ALERT_EMAIL` when:
- 10+ failed logins from one IP in 10 min
- a single user reads 1000+ records in 60 s
- a Plaid webhook fails signature validation
- a request attempts to access another user's resource (`detectUnauthorizedAccess`)

## Rate limiting

- Magic link: 5 / email / 15 min. Auth endpoints: 10 / IP / 15 min.
- Coach connection-code lookups: 5 failed / hour / IP; failures audit-logged.
- Coach apply: 3 / IP / day. Plaid refresh-balance: 5 / min / IP.
- Configured at the Cloudflare layer where noted; app-level where finer-grained.

## Security headers (Cloudflare / next.config)

Strict-Transport-Security, X-Content-Type-Options, X-Frame-Options,
Content-Security-Policy (violations → `/api/csp-report`), Referrer-Policy,
Permissions-Policy.

**CSP `script-src` trust model (MUST NOT regress) — two tiers since 2026-07-07.**
Both built in [lib/csp.ts](../lib/csp.ts), applied per request in
[middleware.ts](../middleware.ts):

- **Portal/auth/UGC tier (`buildCsp(nonce)`)** — everything except the static
  marketing zone: `/app`, `/coach`, `/admin`, `/auth`, `/login`, `/signup`,
  `/checkout`, `/share`, and the public surfaces that render coach-authored
  free-form content or must stay request-time (`/c/[slug]` coach bios,
  `/r/[code]`, `/signup` — force-dynamic so the SIGNUPS_ENABLED kill-switch
  UI and Turnstile stay request-time).
  `script-src` is `'nonce-<per-request>' 'strict-dynamic' 'unsafe-eval'
  <host-fallback>`. The **per-request nonce is the trust root**: middleware
  generates one nonce, sets the CSP carrying it on BOTH `request.headers`
  (so Next.js stamps `nonce="…"` onto every framework `<script>`) and the
  response header. `'unsafe-inline'` is intentionally absent.
  `experimental.sri` (next.config.ts) is belt-and-suspenders only — it emits
  `integrity=` on STATIC output, so it cannot be the sole trust root for the
  dynamically-rendered `/app/*` surface. A prior "no-nonce, SRI-only" variant
  (taken to unlock PPR) blocked every chunk on `/app/*` in prod; PPR is off
  (`cacheComponents:false`) so the nonce stays. **Do not remove the nonce
  while any `/app/*` route renders dynamically.**
- **Static marketing tier (`buildMarketingCsp()`)** — the `app/(main)` routes
  with no session data and no user-generated content (`isMarketingCspPath`,
  [lib/csp.ts](../lib/csp.ts) — moved there from middleware.ts 2026-07-09 so
  it's unit-testable: home, pricing, compare, blog, help, resources,
  budgeting-methods, tools, coaches/toolkit, legal, …). These get NO nonce on
  the forwarded request header — the request-header nonce is what forced
  every page into per-request dynamic rendering, defeating marketing ISR and
  inflating crawler TTFB (2026-07-07 SEO audit). `script-src` is `'self'
  'unsafe-inline' 'unsafe-eval' <host-allowlist>` (no `strict-dynamic` —
  browsers ignore `'unsafe-inline'` when a nonce/hash/strict-dynamic is
  present). This is a deliberately weaker policy accepted ONLY because these
  pages render no session data and no free-form UGC; **never add a
  UGC-rendering or session-reading route to `isMarketingCspPath`** —
  `/c/[slug]` and `/r/[code]` stay on the nonce tier by design (per-request
  dynamic anyway, so the strong policy costs them nothing). The inverse
  invariant is just as hard: **any route that can serve a PRERENDERED body
  MUST be on the marketing tier** (`/coaches` ISR directory, `/thank-you`) —
  a nonce'd response CSP over a cached static body blocks every script on
  the page (dead hydration, dead forms). That is exactly how
  `/coaches/toolkit` and `/tools/*` shipped broken (found 2026-07-09): both
  sections were added after the 2026-07-07 CSP split without a matching
  `isMarketingCspPath` entry. **Guard test:**
  `__tests__/lib/csp-marketing-zone.test.ts` walks every `app/(main)`
  `page.tsx` and fails unless the route is marketing-classified, declares
  `force-dynamic`, or is in the test's frozen nonce-tier exception list —
  new marketing pages update the list and the test together. All non-script
  directives are identical across tiers.

## Health check

`/api/health` is gated by the `x-health-token` header (`HEALTH_CHECK_SECRET`).
Missing/wrong token → **404 with no body** (cannot be confirmed to exist). Success
body is `{ status, timestamp }` only. The same secret must be set in CF, the GitHub
Actions repo secret, and the uptime monitor. See
[docs/health-check.md](../docs/health-check.md).

## Edge cases & rationale

- **Turnstile fails closed** — see [auth-and-sessions.md](auth-and-sessions.md). A
  missing secret blocks login rather than letting bots through.
- **Schema drift is a security/correctness hazard** — ad-hoc DDL on one env caused
  `no such column` in prod. All schema changes go through numbered migrations
  applied to every env. See [database-and-migrations.md](database-and-migrations.md).
- **Logging scrubs sensitive fields** automatically (`lib/log.ts`). No
  `console.log` in production code.

## Implemented by

- `lib/auth/` — `getUser()`, bearer/JWKS path
- `lib/encryption.ts` — AES-256-GCM + rotation; session-note helpers
- `lib/api-error.ts` — `apiError()` response shape
- `schemas/env.ts` — startup secret validation
- `lib/log.ts` — structured logging + scrubbing; Sentry forwarding
- `middleware.ts` — gating, header injection, Turnstile
- anomaly/audit: `lib/` audit helpers + `src/workers/cron/audit-integrity.ts`
- [SECURITY.md](../SECURITY.md) — disclosure policy + operational detail

## Tests

- `__tests__/` security/auth/encryption suites; `e2e/` protected-route checks
