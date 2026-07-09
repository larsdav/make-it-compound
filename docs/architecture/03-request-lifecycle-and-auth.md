# 03 · Request Lifecycle & Auth

What happens between a click and a database row. Covers `middleware.ts` (the gateway),
how identity is resolved on web and mobile, sessions/MFA/step-up, the three ways the app
writes data, and the cache layer that sits in front of D1.

---

## 1. `middleware.ts` — the request gateway

`middleware.ts` (~1,500 lines, repo root) runs on **every** request matched by its
`config.matcher`. It is the single enforcement point for sessions, zone access, CSP,
maintenance, and timeouts. Its work, **in order**:

```
 1. Generate a per-request CSP nonce (crypto.randomUUID). NON-marketing paths
    get the full CSP (with nonce) on BOTH the forwarded request header AND the
    eventual response.
    └ The request-header copy is REQUIRED: Next reads the nonce off the incoming
      CSP to stamp framework <script> tags; if they diverge, 'strict-dynamic'
      blocks every chunk. (This nonce is also why /app/* can't be statically
      rendered — see the CSP memory.)
    └ STATIC MARKETING EXCEPTION (2026-07-07): paths in isMarketingCspPath
      (lib/csp.ts; home, pricing, compare, blog, help, resources,
      budgeting-methods, tools, coaches/toolkit, legal, …) skip the
      request-header nonce entirely — that stamp is what forced every
      marketing page into per-request dynamic SSR — and their responses carry
      the nonce-free buildMarketingCsp() policy instead, so they can be
      prerendered/ISR'd (incl. the /coaches ISR directory and /thank-you — a
      prerendered body under a nonce'd CSP would have all its scripts
      blocked; /coaches/toolkit + /tools/* shipped broken exactly this way
      2026-07-09). /c/[slug], /r/[code], /signup stay on the nonce tier
      (request-time by design + coach-authored content). Guard test:
      __tests__/lib/csp-marketing-zone.test.ts walks app/(main). Contract:
      specs/security.md §Security headers.

 2. Health-probe short-circuit (x-health-token path) — skip everything else.

 3. Maintenance mode: if KV `app:maintenance:active` is set and the path is an
    app/portal route, return a 503 HTML page. Owner bypass via the
    `mic-maintenance-bypass` cookie (set from ?mic-bypass=<MAINTENANCE_BYPASS_TOKEN>).
    A per-isolate flag skips the KV read once maintenance is confirmed OFF.

 4. Auth-route IP rate limiting (`rateLimit('auth:ip:<ip>', 10, window)`) for
    /login, /signup, etc.

 5. Classify the path: isAppRoute (/app), isAdminRoute (/admin),
    isCoachRoute (/coach or /coach/ — NOT /coaches/* which is public marketing),
    isAuthArea. Public/marketing paths get NextResponse.next() + CSP and exit early.

 6. Resolve the user from the Supabase session cookie (getRequestUser()). On the
    magic-link callback path it deliberately does NOT run the slow getUser().

 7. Anonymous on a protected route:
      • /admin or /coach  → 404 (non-enumerable; hide their existence)
      • /app              → redirect to /login?next=<path>

 8. Idle + absolute session timeout: checkAndRefreshActivity() against the
    `mic-activity` cookie (HMAC `SESSION_TIMEOUT_SECRET`). Expired → /login?reason=
    session_timeout. (If the secret is unset the check is bypassed — hence it's
    hard-required in prod.)

 9. MFA challenge gate: if the user has a factor but hasn't satisfied MFA this
    session, redirect to /auth/mfa (skipping the MFA pages themselves).

10. Single bundled profile query (role + onboarding_completed_at +
    deletion_scheduled_at + full_name + tz + avatar + household_id + legal
    versions) — served from the KV profile cache (`profile:<userId>`, 300s) and
    backfilled on a miss. From this one read:
      • Deletion scheduled → /auth/deletion-scheduled (cancel within grace).
      • Onboarding incomplete → /app/onboarding (until onboarding_completed_at set).
      • Stale legal docs (terms/privacy/coach-agreement version bump) → /app/legal/reaccept.
      • Role gates: /admin requires role='admin' AND email==ADMIN_EMAIL;
        /coach requires coach/admin role (+ the page checks approval + coach sub).
      • App access: gateForApp() — active/trialing consumer sub OR active coach sub;
        gated cancelled users route to /app/reactivate (always-allowed).

11. Apply security headers + the response CSP, return.
```

Key collaborators: `lib/auth/request-user.ts` (`getRequestUser`),
`lib/auth/request-profile.ts`, `lib/subscription.ts` (KV profile cache),
`schemas/domain/subscription.ts` (`gateForApp`, `isPathAlwaysAllowed`),
`lib/session-timeout.ts`, `lib/csp.ts` (`buildCsp`), `lib/rate-limit.ts`,
`lib/legal/reaccept.ts`.

> **Identity rule (the one to memorize):** the user id used for any query comes from
> the verified session/JWT resolved here — **never** from a request body or URL param.
> A crafted request can't impersonate another user or claim `role='admin'`.

---

## 2. Authentication

### Web (cookie)

Supabase magic-link. Submitting an email (Turnstile-gated) sends a one-time link;
clicking it establishes the Supabase **session cookie**. Server code reads the verified
user via `getUser()` / `getRequestUser()` (`lib/auth/`). Tokens are signed **ES256**
(asymmetric) — they must be verified via **JWKS**, never as HS256 (see the
`supabase-es256-jwt-keys` memory).

### Mobile (bearer JWT)

The mobile app stores the Supabase access token in `expo-secure-store` and sends
`Authorization: Bearer <jwt>` on every `/api/*` call. The server resolves it in
`lib/auth/api-user.ts` → `getApiUser()`:

```
getApiUser():
  1. Bearer header path (mobile/native) — verify the JWT (JWKS, ES256), return ApiUser.
     ▸ Bearer takes PRECEDENCE over cookie: a valid Bearer token is authoritative.
  2. Fall back to the Supabase session cookie (so /api/* also works from the web).
```

`jwt-fast.ts` provides a fast local verify for the hot path; `getApiCallerSid()` pulls
the session id for step-up checks. The web↔mobile split is: web routes call
`getUser()`/`getRequestUser()`; `/api/*` routes call `getApiUser()`.

### Captcha (Turnstile)

Web enforces Turnstile app-side and **fails closed** if `TURNSTILE_SECRET_KEY` is
missing/misnamed (even on deployed dev). The token is also forwarded to Supabase's
native CAPTCHA to close the direct-Supabase bypass; tokens are single-use. Mobile uses a
WebView-Turnstile. Detail: the `captcha-architecture` memory +
[specs/auth-and-sessions.md](../../specs/auth-and-sessions.md).

### Sessions, MFA, step-up

- **Session timeout:** `mic-activity` cookie (HMAC `SESSION_TIMEOUT_SECRET`) enforces
  idle + absolute lifetime in middleware; `IdleWatcher` + `TimezoneSync` run client-side.
- **MFA:** TOTP only (`/auth/mfa`, `/auth/mfa/enroll`, `/auth/mfa/recovery`); recovery
  codes in `mfa_recovery_codes`.
- **Step-up:** destructive actions (account delete, MFA/recovery changes, session
  revoke, data export) require a recent MFA step recorded in the `mic-mfa-step` cookie
  (HMAC `STEP_UP_SECRET`, falls back to `SESSION_TIMEOUT_SECRET`). If both secrets are
  unset the gate is a no-op — which is why `SESSION_TIMEOUT_SECRET` is boot-fatal in prod.

---

## 3. The three route types in `app/`

| Type | Where | Runtime | Used for |
|---|---|---|---|
| **RSC page** | `page.tsx` (+ a `*Client.tsx` island) | Server render, then hydrate | Reads — fetch data in the server component, pass to a client island |
| **Server Action** | `actions.ts` / `app/(app)/_actions/*` | Server RPC (web only) | Web writes — form submits, mutations from the browser |
| **`/api/*` route** | `app/api/**/route.ts` | HTTP handler | Mobile writes/reads (the mirror), webhooks, jobs, public endpoints |

RSC pages stream HTML for the initial paint; client islands (`*Client.tsx`) handle
interactivity and re-fetch via the API. Server Actions are the browser's write path;
they are **not** reachable from mobile.

---

## 4. The mutation pipeline (web ↔ mobile parity)

The single most important structural pattern. A consumer-facing write exists in two
places that both funnel into one helper:

```
  Web browser                         Mobile app
     │ Server Action                     │ POST /api/<domain>
     ▼ (app/(app)/_actions/x.ts)         ▼ (app/api/<domain>/route.ts)
     │   validate (Zod)                  │   getApiUser() + validate (Zod, schemas/api)
     └──────────────┬────────────────────┘
                    ▼
        lib/mutations/<domain>.ts   ← the ONE source of write truth
                    │  openWriteSession(db)  → D1 Sessions API
                    │  …mutate…
                    │  flushBookmark(...)     → read-your-writes on replicas
                    │  invalidate<X>Cache(...) (the mandatory bust hook)
                    │  enqueue async work (PLAID_QUEUE / EMAIL_QUEUE / fanout / DO poke)
                    ▼
             D1 (+ KV bust) (+ queue)
```

- `lib/mutations/` files: `accounts`, `budgets`, `categories`, `category-rules`,
  `category-rule-learn`, `category-targets`, `coach-messages`, `goals`, `home-value`,
  `net-worth`, `onboarding`, `pay-schedules`, `transactions` (+ `index.ts`).
- **D1 Sessions API** (`openWriteSession` + `flushBookmark`) gives read-your-writes
  consistency across read replicas — the bookmark is threaded so a follow-up read sees
  the write. (See the `shared-mutation-helpers` memory.)
- Response shapes are pinned in `schemas/api/responses.ts`: the server annotates with
  `satisfies <Shape>`, mobile re-exports them via `import type` (so no Zod runtime ships
  in the React Native bundle). **Stable error codes** (e.g. budget cover
  `same_category|missing_from|missing_to|insufficient`) are part of the contract —
  mobile branches on them, so never rename.
- All new `/api/*` routes return `{ error, code?, issues? }` via `apiError()`
  (`lib/api-error.ts`), pinned by `apiErrorResponseSchema`.

> **Parity is part of "done":** a web change that adds/changes a Server Action must
> add/update its `/api/*` mirror in the same change, or be explicitly deferred with a
> note. See [05-web-app.md](05-web-app.md) §mirrors and
> [specs/mobile-and-api.md](../../specs/mobile-and-api.md).

---

## 5. Caching layer (KV + the bust hooks)

Hot reads are cached in `KV_CACHE`. Each cache has a **required** invalidation function
the write path must call. Forgetting to bust is the most common bug class.

| Cache | Key | TTL | Bust function | Read by |
|---|---|---|---|---|
| Profile | `profile:<userId>` | 300s | `invalidateProfileCache(KV, userId)` | middleware (role/onboarding/deletion/legal gates) |
| Categories (v4, incl. archived) | `categories:<userId>:v4` | — | `invalidateCategoriesForUser(userId, env)` | id→name resolution + pickers |
| Dashboard aggregates | household + month keyed | 6h | `invalidateRecurringCaches` (folded in) | `/app` dashboard trend + category spend |
| Wealth-building | household-scoped | 1h | `invalidateRecurringCaches` / `invalidateCategoriesForUser` (folded in) | dashboard + `/api/wealth-building` |
| Recurring / bills / income | per-user | — | `invalidateRecurringCaches(userId, env)` | bills, subscriptions, expected income |
| App-access gate | per-user | — | `invalidateGateCache(KV, userId)` (+ `invalidateSponsoredClientGates(coachId)`) | `gateForApp` (sponsored seats) |
| Coach directory | specialty/cursor/limit | ~10min | `invalidateCoachDirectoryCache(env)` | `/api/coaches/directory` |

`invalidateRecurringCaches(userId, env)` (`lib/recurring.ts`) is the **one hook** every
transaction-write path calls — it busts recurring/bills/income **and** the dashboard-agg
+ wealth-building caches. Web actions bust eagerly; the mobile `/api/*` path often relies
on the short TTL. Full contract + rationale per cache: [CLAUDE.md](../../CLAUDE.md)
"Active Contracts".

> **Realtime invalidation (the other half):** for changes that should refresh an *open*
> client, the mutation also pokes the user's `NotificationHub` Durable Object, which
> pushes a WebSocket invalidation so web/mobile refetch immediately rather than waiting
> for a TTL. See [02-infrastructure.md](02-infrastructure.md) §5.

Next: [04-data-model.md](04-data-model.md) — every table behind these reads and writes.
