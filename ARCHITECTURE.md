# Architecture

This document describes how Make It Compound is wired together: the production topology, the data flow for the financial side (Plaid → DB → UI), the authentication flow, and the webhook pipeline.

For a code-tour see [README.md](README.md#repository-layout). For security specifics see [SECURITY.md](SECURITY.md).

---

## 1. High-level topology

```
                ┌──────────────────────┐
                │      User browser    │
                └──────────┬───────────┘
                           │ HTTPS
                           ▼
            ┌──────────────────────────────┐
            │     Cloudflare Pages         │
            │  (Next.js via OpenNext)      │
            │                              │
            │  ┌────────────────────────┐  │
            │  │ Server Components +    │  │
            │  │ Server Actions +       │  │
            │  │ API Route handlers     │  │
            │  └──────────┬─────────────┘  │
            │             │                │
            │  ┌──────────▼─────────────┐  │
            │  │ proxy (middleware.ts)  │  │
            │  │   • auth gate          │  │
            │  │   • subscription gate  │  │
            │  │   • rate limit         │  │
            │  └────────────────────────┘  │
            └──────┬─────────────┬─────────┘
                   │             │
       Supabase JS │             │ Stripe / Plaid / Resend / Sanity
       client      │             │   (server-side only)
                   ▼             ▼
            ┌────────────────────────────┐
            │         Supabase           │
            │ ┌────────────────────────┐ │
            │ │ PostgreSQL (RLS-locked) │ │
            │ │ • profiles, accounts,  │ │
            │ │   transactions (part'd) │ │
            │ │ • coach_*, billing_*    │ │
            │ │ • notifications,        │ │
            │ │   audit_log, etc.       │ │
            │ └────────────────────────┘ │
            │ ┌────────────────────────┐ │
            │ │ Auth (magic link, MFA) │ │
            │ └────────────────────────┘ │
            │ ┌────────────────────────┐ │
            │ │ Realtime (publication) │ │
            │ │  → user browser via WS  │ │
            │ └────────────────────────┘ │
            │ ┌────────────────────────┐ │
            │ │ Edge Functions (Deno): │ │
            │ │ • nightly-retention    │ │
            │ │ • daily-cost-monitor   │ │
            │ │ + pg_cron partitions   │ │
            │ └────────────────────────┘ │
            └────────────────────────────┘

   External services (called from Cloudflare Pages server):
   ┌─────────┐  ┌─────────┐  ┌─────────┐  ┌──────────┐
   │  Plaid  │  │ Stripe  │  │ Resend  │  │ Sanity   │
   │ (banks) │  │ (pay)   │  │ (email) │  │ (CMS)    │
   └─────────┘  └─────────┘  └─────────┘  └──────────┘
```

### What each piece does

- **Cloudflare Pages** serves every page render and route handler. The OpenNext adapter compiles Next.js to a Workers-compatible bundle.
- **Supabase** is the durable layer: Postgres (with RLS enforced on every table), Auth (magic-link + optional TOTP MFA), Realtime (websocket fan-out of row changes), and Edge Functions (Deno runtime, scheduled via the dashboard).
- **Plaid** is read-only — we exchange a Link `public_token` for an `access_token`, then call `/transactions/sync` triggered by webhooks. Never on page renders.
- **Stripe** holds billing source-of-truth. The app mirrors subscription state into `subscriptions` (consumer) and `coach_subscriptions` (B2B) via webhooks. Two separate product lines, classified by price ID.
- **Resend** sends every transactional email. Their Svix-signed webhook drops delivery/open/bounce events into our `email_events` table.
- **Sanity** is the blog CMS. Public marketing pages query Sanity at request time (ISR-cached).

### Multi-zone routing

Four Next.js route groups partition the experience:

| Group | URL prefix | Gate |
|---|---|---|
| `(main)` | `/`, `/blog`, `/pricing`, `/for-coaches`, `/coaches/apply` | Public |
| `(auth)` | `/login`, `/signup`, `/auth/*` | Public; redirects authed users away |
| `(app)` | `/app/*` | Authed + active consumer subscription |
| `(coach)` | `/coach/*` | Authed + role=`coach`/`admin` + approved `coach_profiles` + active `coach_subscriptions` |
| `(admin)` | `/admin/*` | Authed + role=`admin` + email matches `ADMIN_EMAIL` |

The gate logic lives in three places:

1. **`middleware.ts`** — auth + subscription gate before any route renders.
2. **Each `layout.tsx`** — defense-in-depth role/subscription check.
3. **Server Components** — fine-grained per-resource checks (e.g., `assertCoachAccess`).

---

## 2. How Cloudflare Pages, Supabase, and Plaid interact

The product surface and Plaid sync are two largely-independent loops that meet at the Postgres tables.

### Request loop (synchronous, sub-second)

```
User clicks /app/transactions
        │
        ▼
Cloudflare Pages worker boots
        │
        ▼
proxy.ts (middleware)
  • Read Supabase session cookie
  • If no session → redirect /login
  • Load subscription row, gateForApp() decides → allow / redirect
        │
        ▼
React Server Component renders
  • Uses @supabase/ssr server client (user-auth, RLS-bound)
  • Reads transactions, accounts, categories
  • Returns HTML + RSC payload
        │
        ▼
User sees the page
```

The request never hits Plaid. Plaid data lives only in our DB, and the DB read goes through RLS as `auth.uid()`.

### Plaid sync loop (asynchronous, webhook-driven)

```
Plaid notices new transactions on a Connected Item
        │
        ▼
Plaid POSTs to /api/plaid/webhook
        │
        ▼
Cloudflare Pages worker:
  1. Verify Plaid JWT signature via jose
  2. Insert webhook_events row (payload_hash dedupe)
  3. Enqueue a job in transactions_sync_queue
  4. Respond 200 within a few hundred ms
        │
        ▼
Cron worker (every minute) hits /api/jobs/process
  • claim_next_sync_job() — locks one pending job
  • Reads encrypted access_token from plaid_items
  • Decrypts via lib/encryption (AES-256-GCM)
  • Calls Plaid /transactions/sync with the stored cursor
  • Paginates, upserts into transactions, persists new cursor
  • Marks job completed
        │
        ▼
Supabase Realtime broadcasts changes on transactions table
        │
        ▼
User browser (if /app/transactions is open):
  RealtimeMount → useRealtimeRefresh → router.refresh()
  Page re-renders with new data, no manual reload
```

Three failure paths shape behavior:

- **Plaid rate-limit / 5xx** — the `callPlaid` wrapper retries with backoff. After the circuit-breaker trips, the job reschedules.
- **`ITEM_LOGIN_REQUIRED`** — `plaid_items.status` flips to `needs_reauth`. The user sees `<ReauthBanner>` + an in-app notification + an email. The job dead-letters after `MAX_JOB_ATTEMPTS` so we stop hammering.
- **Persistent DB error** — `markJobDeadLetter` flags it, and a `plaid_sync_failed` notification surfaces to the user.

### Why the read path never touches Plaid

Two reasons:

1. **Cost.** Each `/accounts/balance/get` call is metered. If page renders triggered Plaid, the cost would scale with traffic instead of with bank events.
2. **Latency.** Plaid responses average 1-3s. Page renders must be sub-second.

The only request that hits Plaid in real time is `POST /api/plaid/refresh-balance`, bound to the manual "Refresh balance" button on the accounts page and rate-limited 5/min/IP.

---

## 3. Data flow: Plaid → database → UI

This is the canonical end-to-end path for a single transaction.

```
1. User makes a purchase at the merchant.
   ↓ (~24h Plaid latency, varies by institution)
2. Plaid receives the transaction from the bank.
   ↓
3. Plaid POSTs SYNC_UPDATES_AVAILABLE webhook → /api/plaid/webhook
   ↓
4. Webhook handler verifies signature, inserts webhook_events row,
   enqueues a `transactions_sync` job.
   ↓
5. Cron-triggered worker picks the job up within ~1 min.
   ↓
6. Worker decrypts the access_token, calls Plaid /transactions/sync with
   the persisted cursor. Plaid returns { added, modified, removed, cursor }.
   ↓
7. Worker upserts into `transactions` (partitioned by date), updates the
   plaid_items.cursor, marks the sync_queue row completed.
   ↓
8. Postgres publishes the new row over the supabase_realtime publication
   (the WAL-based logical replication slot).
   ↓
9. Any connected user with /app/transactions open receives a postgres_changes
   event over WebSocket. The user-scoped filter (user_id=eq.<self>) means
   only their own rows reach their browser — RLS still applies server-side
   as a second layer.
   ↓
10. useRealtimeRefresh debounces (500ms) and calls router.refresh().
    Next.js refetches the RSC payload; the parent server component re-queries
    transactions via the user-auth Supabase client.
    ↓
11. Browser DOM patches in the new transaction.
```

### Tables involved

| Table | Role |
|---|---|
| `plaid_items` | One row per linked Plaid Item. Holds the encrypted access token + cursor + status. |
| `webhook_events` | Idempotent log of every inbound webhook (Plaid + Stripe). |
| `transactions_sync_queue` | Job queue between webhook receipt and worker processing. |
| `transactions` | Partitioned by `date`, one partition per month. Hot table for reads. |
| `accounts` | Per-bank-account row. Caches `current_balance_cents` + `balance_updated_at`. |
| `audit_log` | Append-only record of every sensitive event (insert, read, delete). |

### Caching strategy

- **No read-side caching of financial data.** `next.config.ts` sets `Cache-Control: private, no-store` on `/api/*`. RSC payloads for `/app/*` rely on Supabase's request-scoped client (cookies → dynamic).
- **Long-cache for statics.** `/_next/static/*` and `/images/*` use `public, max-age=31536000, immutable`.
- **Per-account balance cache.** `accounts.current_balance_cents` is the canonical read source. The only path that hits Plaid for balance in real time is the manual refresh button.

---

## 4. Authentication flow

Supabase Auth handles credentials; the app handles role + subscription gating.

```
1. User visits /signup, enters email.
   ↓
2. signupForm posts to a Server Action which calls
   supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: /auth/callback?next=/app/onboarding } })
   ↓
3. Supabase sends the magic-link email (subject + body managed in Supabase
   dashboard → Auth → Email Templates).
   ↓
4. User clicks the link → lands on /auth/callback?code=<otp>
   ↓
5. /auth/callback route handler:
   a. exchangeCodeForSession(code) — Supabase issues a session JWT.
   b. writeAuditLog({ action: "auth.login" })
   c. ensureSubscription(user.id) — bootstrap a 14-day free_trial row.
   d. If a coach invitation cookie is present, redeemInvitation() creates
      the coach_connections row.
   e. Check Auth Assurance Level (AAL).
      • currentLevel === "aal2" → continue to `next`
      • nextLevel === "aal2"    → redirect /auth/mfa
      • Otherwise               → redirect /auth/mfa/enroll
   ↓
6. After MFA (or immediately if AAL2), user lands on /app/onboarding (new
   signup) or wherever `next` points (returning user).
   ↓
7. proxy.ts on every subsequent request:
   • Read session cookie via @supabase/ssr middleware client.
   • If no session AND path is gated → redirect /login.
   • If session valid → read subscriptions row → gateForApp() decides.
   • Refresh-rotate the session cookie if expiring (handled inside @supabase/ssr).
```

### Why magic-link instead of passwords

- One less credential to leak.
- Forces email ownership at every sign-in (passive 2FA).
- TOTP layered on top via `auth.mfa` covers the "what if email is compromised" gap.

### Sessions

- JWT in an HttpOnly cookie. Set/refreshed by middleware.
- Default Supabase session length: 1 hour for access token; refresh token rotates on use.
- A user can be signed out globally via `auth.admin.signOut(userId, "global")`. Used by:
  - Account deletion (`hardDeleteUser`)
  - Coach disconnection (no — only revokes coach_connections; user keeps their own session)

### Role-based gating layers

```
                                         ┌─ no  → redirect /login
proxy.ts ──────► session valid?  ────────┤
                                         └─ yes → load subscription row
                                                       │
                                                       ▼
                                            gateForApp(subscription)
                                            ┌─ trialing/active   → allow
                                            ├─ past_due          → /app/settings/billing
                                            ├─ cancelled         → /app/settings/billing (reactivation card)
                                            └─ paused / null     → /pricing
                                                       │
                                                       ▼
                                            Server Component renders
                                            (RLS-bound user-auth client)

(coach)/layout.tsx ──► same auth → role check → coach_profiles approved? → coach_subscriptions active?
(admin)/layout.tsx ──► same auth → role=admin AND user.email === ADMIN_EMAIL
```

The triple-check (proxy → layout → component) is intentional: defense in depth. If the middleware logic drifts from the layout logic, the inner check catches it before any data leaks.

---

## 5. Webhook processing flow

The app accepts three kinds of inbound webhooks. All three follow the same pattern: **verify, dedupe, dispatch, ack**.

### Plaid webhook — `/api/plaid/webhook`

```
1. Plaid POSTs.
   ↓
2. Read raw body BEFORE parsing (Plaid signs the bytes).
   ↓
3. Verify Plaid-Verification JWT via jose:
   • Fetch verification key via /webhook_verification_key/get (cached)
   • Verify the JWT signature + claims
   • Reject 401 if invalid
   ↓
4. Parse the body. Dispatch by webhook_type + webhook_code:
   • TRANSACTIONS:SYNC_UPDATES_AVAILABLE      → enqueue sync job
   • TRANSACTIONS:INITIAL_UPDATE              → enqueue sync job
   • TRANSACTIONS:HISTORICAL_UPDATE           → enqueue sync job
   • TRANSACTIONS:DEFAULT_UPDATE              → enqueue sync job
   • ITEM:ERROR (code=ITEM_LOGIN_REQUIRED)    → flagItemNeedsReauth()
   • ITEM:PENDING_EXPIRATION                  → flagItemNeedsReauth()
   • ITEM:USER_PERMISSION_REVOKED             → flagItemNeedsReauth()
   • Other ITEM:ERROR                         → record error, retry-friendly
   ↓
5. Insert webhook_events row (dedup key = payload_hash). Already-seen
   payloads no-op.
   ↓
6. Respond 200 immediately. Heavy lifting is done by the cron worker.
```

### Stripe webhook — `/api/webhooks/stripe`

```
1. Stripe POSTs.
   ↓
2. Read raw body BEFORE parsing.
   ↓
3. verifyStripeSignature(rawBody, "stripe-signature" header, STRIPE_WEBHOOK_SECRET).
   400 if invalid.
   ↓
4. Dedupe by event.id (recorded in webhook_events table with source='stripe').
   Replays no-op.
   ↓
5. Classify by price ID → consumer or coach subscription path:
   • customer.subscription.created/updated
       → handleSubscriptionUpsert
         → subscriptionKindForPriceId() picks consumer vs coach
         → upsert into subscriptions OR coach_subscriptions
   • customer.subscription.deleted
       → set status="cancelled"
       → consumer path: revokeAllUserPlaidItems(userId, "subscription_cancelled")
       → coach path: just flip the row; clients untouched
   • invoice.payment_succeeded
       → bump current_period_ends_at
       → renewed email on billing_reason="subscription_cycle"
   • invoice.payment_failed
       → status="past_due" + sendPaymentFailedEmail
   • customer.subscription.trial_will_end
       → sendTrialEndingEmail
   ↓
6. writeAuditLog + respond 200.
```

### Resend webhook — `/api/webhooks/resend`

```
1. Resend POSTs (Svix format).
   ↓
2. Verify svix signature:
   • Headers: svix-id, svix-timestamp, svix-signature (HMAC-SHA256 base64)
   • Replay window: ±5 minutes
   • Constant-time compare against computed HMAC over
     `${svix_id}.${svix_timestamp}.${rawBody}`
   • 400 on mismatch
   ↓
3. Insert email_events row keyed by (resend_id, event_type, occurred_at).
   Unique constraint makes retries a no-op.
   ↓
4. If event is email.bounced or email.complained:
   • Resolve admin user, create system notification with link to admin log.
   ↓
5. Respond 200.
```

### Idempotency design

All three handlers rely on a unique-constraint insert for deduplication. The constraint is what makes them safe to retry:

| Source | Dedup key | Table |
|---|---|---|
| Plaid | `payload_hash` (SHA-256 of canonical JSON) | `webhook_events` |
| Stripe | `event.id` (stored in `payload_hash`) | `webhook_events` |
| Resend | `(resend_id, event_type, occurred_at)` | `email_events` |

If two copies of the same webhook arrive (because the first 5xx-ed before we could ack), the second insert hits the unique violation and we no-op. The handlers swallow violations specifically without surfacing them — every other DB error logs.

---

## 6. Background processing

Cron-triggered routes do the heavy lifting that mustn't run inline:

| Route | Cadence | Job |
|---|---|---|
| `/api/jobs/process` | Every 1 min | Drain `transactions_sync_queue`, max-attempts dead-letter, cascade webhook_event status |
| `/api/jobs/process-exports` | Every 5 min | Process `data_exports` queue (CSV/JSON generation + Resend attachment) |
| `/api/jobs/reconcile` | Hourly | Catch dropped Plaid webhooks (find Items not synced in N hours, manually enqueue) |
| `/api/jobs/hard-delete` | Daily | Find profiles past their 7-day grace window, run `hardDeleteUser` |
| Edge: `nightly-retention` | Daily 03:30 UTC | Archive old transactions/audit log, purge processed webhooks |
| Edge: `daily-cost-monitor` | Daily 13:00 UTC | Plaid orphan detection, cost-threshold alerts, expire stale coach invites |
| `pg_cron`: `maintain-monthly-partitions` | Daily 03:15 UTC | Create next-month partitions for `transactions`, `audit_log`, `webhook_events` |

All `/api/jobs/*` routes require a bearer token (`JOBS_TRIGGER_SECRET`) and return 404 to anonymous callers (anti-enumeration). Same model for the two edge functions (their own dedicated secrets).

---

## 7. Realtime fan-out

The Supabase Realtime layer broadcasts Postgres changes over WebSocket. Tables in the `supabase_realtime` publication stream their INSERT/UPDATE/DELETE events to subscribed clients.

### Tables in the publication

| Table | Why |
|---|---|
| `transactions` | Live transaction list on `/app/transactions` |
| `accounts` | Live balance + sync status on `/app/accounts` |
| `plaid_items` | Live reauth banner state |
| `transactions_sync_queue` | `<PlaidSyncIndicator>` shows during in-flight sync |
| `subscriptions` | Live billing-state changes after Stripe webhooks |
| `coach_access_log` | Customer transparency log |
| `coach_connections` | Coach dashboard reflects new clients accepting invites |
| `client_invitations` | Coach pending-invites table updates on status change |
| `coach_subscriptions` | Coach billing page after Stripe webhook |
| `notifications` | Notifications bell |

### Tables explicitly NOT in the publication

- `audit_log` — write volume too high, no UI listens
- `webhook_events` — same
- `session_notes` — coach-private; only one viewer at a time

### Client-side wiring

Every page that wants live updates renders:

```tsx
<RealtimeMount tables={[
  { table: "transactions", filter: `user_id=eq.${userId}` },
  "accounts",
]} />
```

The `useRealtimeRefresh` hook (in `lib/hooks/`):

- Opens one channel per table.
- Channel name includes a per-mount random suffix to avoid StrictMode double-mount collisions.
- Debounces a burst of events into a single `router.refresh()` (default 500 ms).
- Cleans up on unmount.
- Inherits RLS — users only receive events for rows they're allowed to read.

---

## 8. Where the codebase boundaries are

A reader looking at any single feature can usually trace it through these layers, in order:

```
Request URL → middleware.ts → app/<group>/<route>/page.tsx
              → React Server Component query (Supabase user-auth client)
              → React (client) component for interactivity
              → Server Action (in actions.ts) or API route
              → Domain helper in lib/
                  → Supabase admin client (service-role, bypasses RLS)
                  → External API (Plaid, Stripe, Resend)
              → Audit log + revalidate + refresh
```

The deeper a path goes, the fewer trust assumptions are valid. By the time you're at a `lib/` helper that takes a `userId: string`, you can assume it was resolved from `auth.uid()` upstream — but every function call is double-scoped (where applicable) to a user_id filter so a future bug elsewhere can't widen access.
