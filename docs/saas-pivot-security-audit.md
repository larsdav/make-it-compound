# SaaS Pivot — Security Audit

Concise audit of the new surfaces introduced by the multi-tenant + billing
pivot. Every item lists the threat it addresses and the file / line where
the guard lives.

---

## 1. /coach/* routes

**Threat:** a customer (or unauthenticated visitor) tries to view another
user's data via `/coach/[customerId]`.

| Guard | Where |
|---|---|
| Middleware: any `/coach/*` request from a non-coach/admin role returns **404** (not 403) so the route can't be confirmed to exist. | [middleware.ts](../middleware.ts) — `isCoachRoute` block |
| Layout: same role check repeated as defense in depth (`notFound()` if role ∉ {coach, admin}). | [app/(coach)/layout.tsx](../app/(coach)/layout.tsx) |
| Page: `assertCoachAccess(coachId, customerId)` runs on every render of `/coach/[customerId]`. Missing or non-active `coach_connections` row → `notFound()`. | [app/(coach)/coach/[customerId]/page.tsx](../app/(coach)/coach/[customerId]/page.tsx) |
| Database: RLS policies `coach reads connected …` on every owned-data table use `is_coach_of(user_id)` which only returns true when there's an active row. Removed/pending connections return 0 rows. | [supabase/migrations/0021_multi_tenant_tables.sql](../supabase/migrations/0021_multi_tenant_tables.sql) |
| Access log: every successful `/coach/[customerId]` render writes to `coach_access_log`. The customer can audit this in `/app/settings/coach`. | [lib/coach/access.ts](../lib/coach/access.ts) |
| Coaches cannot mutate customer data: no INSERT/UPDATE/DELETE coach policies were added — only `for select`. Writes require `user_id = auth.uid()`. | Same migration |

## 2. /admin/* routes

| Guard | Where |
|---|---|
| Middleware: role must be `admin` AND email must match `ADMIN_EMAIL` env var (when set). Unauthorized → **404** (not 403). | [middleware.ts](../middleware.ts) — `isAdminRoute` block |
| Layout: same admin role check as defense in depth. | [app/(admin)/layout.tsx](../app/(admin)/layout.tsx) |

## 3. Stripe webhook

| Guard | Where |
|---|---|
| Signature: every event is verified with `STRIPE_WEBHOOK_SECRET` via `stripe.webhooks.constructEvent()`. Failed verification returns **400 + "Invalid signature"** and the handler stops. | [app/api/webhooks/stripe/route.ts](../app/api/webhooks/stripe/route.ts) |
| Idempotency: `webhook_events.payload_hash` (set to Stripe's `event.id`) is UNIQUE. Duplicate events are short-circuited before any handler runs. | Same file + [migration 0017](../supabase/migrations/0017_background_processing.sql) |
| All writes use the service-role admin client; `subscriptions` has no client-side INSERT/UPDATE/DELETE policies — only the webhook can mutate. | [supabase/migrations/0021_multi_tenant_tables.sql](../supabase/migrations/0021_multi_tenant_tables.sql) |

## 4. Coach connection code enumeration

| Guard | Where |
|---|---|
| Failed lookups against `/api/coach/connect` are rate-limited to **5 per IP per hour** via the existing `rateLimit()` helper. Hitting the limit returns 429. | [app/api/coach/connect/route.ts](../app/api/coach/connect/route.ts) |
| Successful matches don't consume the limit. | Same |
| Audit log: every failed lookup writes `coach.code_lookup_failed` with the attempted code so abuse patterns are visible. | Same |
| Code format excludes ambiguous chars (0/1/I/L/O) — 31-char alphabet × 6 = ~880M combos, well above brute-force threshold. | [schemas/domain/coach.ts](../schemas/domain/coach.ts) |

## 5. Coach data access

| Guard | Where |
|---|---|
| Every coach query path filters by both `coach_id = auth.uid()` AND an active `coach_connections` row via `is_coach_of()`. Removing the connection (status = 'removed') flips access off immediately on the next request — no caching. | [lib/coach/access.ts](../lib/coach/access.ts) + migration RLS policies |
| Pre-render gate in `/coach/[customerId]` re-asserts via `assertCoachAccess` so even if RLS were misconfigured the page 404s. | [app/(coach)/coach/[customerId]/page.tsx](../app/(coach)/coach/[customerId]/page.tsx) |

## 6. Subscription status

| Guard | Where |
|---|---|
| Subscription status is read fresh from the DB on every `/app/*` middleware run — never from a cookie or client value. | [middleware.ts](../middleware.ts) |
| Only the Stripe webhook (service-role) writes; client cannot manipulate. | [supabase/migrations/0021_multi_tenant_tables.sql](../supabase/migrations/0021_multi_tenant_tables.sql) |
| `gateForApp` is a pure function with no client input. | [schemas/domain/subscription.ts](../schemas/domain/subscription.ts) |

## 7. New audit_log events

All sensitive lifecycle events emit an `audit_log` entry. The full list of
new action values is in [lib/audit.ts](../lib/audit.ts):

- `subscription.created` / `updated` / `cancelled` / `payment_failed`
- `coach.connected` / `disconnected`
- `coach.access_attempt_failed` (reserved for future use)
- `coach.code_lookup_failed` (rate-limit failures)

The webhook handler stamps `subscription.updated` for every Stripe event it
processes; the coach connect/disconnect routes stamp their own actions; the
`/coach/[customerId]` page writes a separate `coach_access_log` row per view.

## 8. Outstanding items / known limitations

1. **Admin role escalation** — the database doesn't enforce that only
   `ADMIN_EMAIL` gets `role='admin'`. Currently a manual `UPDATE` could set
   any profile to admin. The app-layer middleware double-checks email match,
   so even a manually-promoted admin can't actually reach `/admin/*` unless
   the env var matches. Document this in CLAUDE.md so future devs don't
   bypass the email check.

2. **Plaid sync is still a stub** — Section 6's "initiate Plaid Link" is
   not implemented (the prior workstream left a TODO). The onboarding wizard
   shows the Plaid explanation copy and a link to `/app/accounts` where
   users can manually add accounts. A full Plaid Link integration is its
   own ~day of work.

3. **Coach view is shallow** — `/coach/[customerId]` shows the dashboard
   summary + 20 most recent transactions. Spec mentions
   `/coach/[customerId]/transactions` and `/coach/[customerId]/budgets` as
   separate routes; these are NOT built. The current page covers the
   "view a client's data" need at a high level.

4. **Stripe Checkout publishable key** — we don't load Stripe.js client-side
   anywhere yet; checkout uses the server-side hosted Stripe Checkout. If
   we ever embed Stripe Elements, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`
   needs to be set (env schema supports it as optional).

5. **`coaching_notes` column** — still on `profiles` from the pre-pivot
   coach-led model. Should eventually move to `coach_connections` so notes
   are scoped to the relationship, not the customer. Not addressed in this
   pivot.

6. **Invites system intact** — per decision #7. Coach-issued invites coexist
   with self-serve. New customers can come from either path.

7. **No tests written for new code in this section**. The substantial test
   coverage was deferred to ship the surface area; testable points include
   the webhook signature path, idempotency, coach connection state machine,
   and the rate limiter. These should be added in a follow-up PR before
   going to production.
