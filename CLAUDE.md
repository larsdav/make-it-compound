# Make It Compound — Project Context

## Deploy Procedure

When the user says "deploy" (to dev, prod, or both), follow this sequence exactly — no need to ask for clarification.

**Every deploy runs migrations first** (step 0 below). The migrate script
tracks applied files in a `schema_migrations` table in each D1 database —
re-running it is safe and idempotent.

### Full deploy (both envs, standard order: dev first then prod)

```powershell
# 0a. Apply any pending migrations to DEV
npm run migrate:dev

# 1. Clean + deploy dev (main worker)
Remove-Item -Recurse -Force .open-next
npm run deploy:dev

# 2. Deploy consumer to dev
npm run consumer:deploy:dev

# 0b. Apply the SAME pending migrations to PROD
npm run migrate

# 3. Clean + deploy prod (main worker)
Remove-Item -Recurse -Force .open-next
npm run deploy

# 4. Deploy consumer to prod
npm run consumer:deploy
```

### Dev only
```powershell
# 0. Apply pending migrations to DEV
npm run migrate:dev
Remove-Item -Recurse -Force .open-next
npm run deploy:dev
npm run consumer:deploy:dev
```

### Prod only
```powershell
# 0. Apply pending migrations to PROD
npm run migrate
Remove-Item -Recurse -Force .open-next
npm run deploy
npm run consumer:deploy
```

### Migration commands

| Command | What it does |
|---|---|
| `npm run migrate` | Apply pending migrations to all prod DBs |
| `npm run migrate:dev` | Apply pending migrations to all dev DBs |
| `npm run migrate:status` | Show applied vs pending for prod |
| `npm run migrate:status:dev` | Show applied vs pending for dev |
| `npm run migrate:dry-run` | Preview what would be applied to prod |

The script reads each file's `-- Apply to: compound-<db>` comment to route it
to the right database. Files missing this comment cause the script to exit
with an error — add the comment before running. Files already recorded in
`schema_migrations` are skipped. Apply order is ascending by filename.

### Rules
- **Migrations on deploy — always run `npm run migrate[:dev]` as step 0.**
  Schema must never lag the worker that expects it.
  - **Apply to BOTH envs** for a full deploy — applying to only one is the
    exact cause of the 2026-05-23 `no such column` drift. The script targets
    all six DBs for the given env in one run.
  - The script is idempotent — running it twice is safe. The `schema_migrations`
    table records each applied filename; already-applied files are skipped.
  - New migration files must have a `-- Apply to: compound-<db>` comment on
    line 1 or 2. The script errors if the comment is missing.
  - **Per-env DB names:** prod uses the plain name (`compound-core`, etc.);
    dev appends `-dev`. The `--env dev` flag (used by `migrate:dev`) handles
    this automatically.
  - If a deploy adds **no** new migration files, the migrate step is a no-op
    (all files already recorded) — safe to run anyway.
- **Always** `Remove-Item -Recurse -Force .open-next` before switching deploy targets (dev↔prod). The OpenNext build appends to `.open-next/cloudflare/next-env.mjs`; stale files from a previous target cause a "Multiple exports with the same name" esbuild error.
- **Always** deploy the consumer worker after the main worker for the same env — `lib/plaid/sync.ts` runs in the consumer.
- If `npm run deploy` (prod) fails with exit code `3221226505` (Windows 0xC0000409 worker crash during static gen), retry once with a fresh `Remove-Item -Recurse -Force .open-next` — it's transient memory pressure, not a code error.
- Warnings about `duplicate-case` in `handler.mjs` and `suspicious-nullish-coalescing` are harmless pre-existing minified-bundle noise — ignore them.
- Use PowerShell syntax (`Remove-Item`, not `rm -rf`) since the shell is PowerShell on Windows.
- Never pass `--no-commit` or similar to skip env swap — the `swap-build-env.mjs` script is required to set the correct `.env.production.local` per target.


## Active Contracts & Known Issues

These are live, must-follow rules extracted from past change notes. (Historical
per-date change logs were removed 2026-06-02 — git history is the record. The
reference sections below this point are the source of truth for how things work.)

**Active contracts (enforce in review):**
- **Profile-cache invalidation.** The middleware serves the per-request profile
  row from KV (`profile:<userId>`, 30s, in [lib/subscription.ts](lib/subscription.ts)).
  Any new code path that writes a cached profile column — `role`,
  `onboarding_completed_at`, `deletion_scheduled_at`, `full_name`,
  `preferred_timezone`, `avatar_r2_key`, `household_id` — MUST call
  `invalidateProfileCache(env.KV_CACHE, userId)`. Gate columns (`role`,
  onboarding/deletion) are correctness-critical; cosmetic columns tolerate the
  30s TTL but should still bust.
- **Category-cache invalidation.** After any create/update/delete/archive of a
  category, call `invalidateCategoriesForUser(userId, env)` (KV `categories:<userId>:v3`).
- **API error shape.** All NEW `/api/*` routes MUST return `{ error, code?, issues? }`
  via the `apiError()` helper in `lib/api-error.ts`. Migration of the ~22 legacy
  routes is incremental — convert as you touch them.
- **`category.kind` vs `flow_role`.** `kind` ('expense'|'income'|'transfer'|'reward'|'interest')
  is the cash-flow axis every savings-rate / safe-to-spend / cash-flow aggregate
  keys off via `transferExclusionClause`. `flow_role` ('saving'|'investing'|'debt_paydown'|null)
  is an orthogonal reporting tag NO aggregate reads. A category that moves money
  toward saving/investing MUST be `kind='transfer'` AND may carry a `flow_role` —
  setting `flow_role` without `kind='transfer'` makes savings-rate double-count it
  as spending (the migration-0060 bug).

**Known issues:**
- **Next.js 16.2.6 `isAbsoluteUrl` browser hydration.** Every page load emits
  `TypeError: (0 , _utils.isAbsoluteUrl) is not a function` from
  `next/dist/client/app-dir/link.js` in the browser bundle — a CJS lazy-getter
  init race against the first `<Link>` render (likely a webpack circular dep).
  Server-side the export resolves fine. In dev this triggers React's
  "unrecoverable error" full-reload path, which can prevent client `onSubmit`
  handlers (login/signup) from attaching after hydration. Workaround: test auth
  flows in a production build (`npm run preview`) where the bundle differs; watch
  the Next changelog for a patch-level fix before relying on dev auth behavior.

## Business Overview
**Brand:** Make It Compound
**App:** Compound — the budgeting product
**Type:** SaaS budgeting app with optional financial coaching, plus content + courses
**Audience:** Middle-income families
**Mission:** Empower middle-income families to take control of their finances — building the knowledge, habits, and confidence to turn everyday dollars into lasting wealth.
**Brand voice:** Motivational, energetic, approachable — not intimidating or overly corporate

### Naming conventions

| Term | Use it for |
|---|---|
| **Make It Compound** | The overall brand, the coaching business, the content platform |
| **Compound** | The budgeting app product, specifically |

Both live at `makeitcompound.com` under the same Next.js project. Marketing copy should preserve the natural relationship between the two without over-explaining it.

**Correct:**
- "Compound is the budgeting app from Make It Compound"
- "Start your free trial of Compound"
- "Connect your Make It Compound coach inside Compound"

**Incorrect:**
- ~~Make It Compound App~~ (too long)
- ~~The Compound App~~ (unnecessary article)
- ~~MIC Compound~~ (acronym feels corporate)
- Don't replace "Make It Compound" with "Compound" — they coexist intentionally

### Home page section structure

The `/` home page (in `app/(main)/page.tsx`) is composed of these sections in order — coach-first as of 2026-05-25:

1. **Hero** — Coach-first headline "Your clients' real numbers — live, in one dashboard." Primary CTA `Apply to Join` (→ `/coaches/apply`), secondary `See How It Works`
2. **Social proof bar** — "Built for coaches by a coach · Read-only client access · Encrypted session notes"
3. **Problem** — Spreadsheet / Self-report / Catch-up problems (all framed from the coach's POV)
4. **How It Works** — Apply → Invite clients → See live data (`#how-it-works` anchor)
5. **Feature split** — Coach features (green card, primary) + Client features (white card, secondary)
6. **Security** — encryption, read-only by design, Plaid trust
7. **Pricing** — Three coach tiers (Starter/Growth/Pro, $49/$99/$199) (`#pricing` anchor)
8. **Individuals (secondary)** — "Just for me?" — single self-serve trial CTA at $12/mo
9. **FAQ** — 8 questions, accordion (`Accordion` component, collapsed by default)
10. **Final CTA** — Apply to Join + Try It as an Individual

Consumer pricing display values live in **`app/(main)/_home/pricing-constants.ts`** — `PRICE_MONTHLY_USD`, `PRICE_ANNUAL_USD`, `PRICE_ANNUAL_SAVINGS_PCT`, `TRIAL_DAYS`. Coach-tier prices + caps (Starter $49 / Growth $99 / Pro $199, 10 / 30 / unlimited clients) are defined ONCE in **`lib/coach/plans.ts`** (`COACH_PLANS`) — the single source of truth shared by marketing (`COACH_TIERS` re-export → home `/`, `/pricing`, `/for-coaches`, coach onboarding), server billing (`COACH_PLAN_DISPLAY` in `lib/coach/billing.ts`), and limit enforcement (`clientLimitForPlan` in `lib/coach/limits.ts`). Change prices/caps there and verify the matching `STRIPE_COACH_*_PRICE_ID` Stripe products — billing math always uses Stripe as the truth.

### `[PLACEHOLDER]` markers

The marketing pages use `[PLACEHOLDER: …]` inline in both copy and code comments for anything that needs replacing before launch:

- Hero screenshot (`/images/screenshot.png` used as a stand-in — should become a coach-dashboard shot)
- Pricing finalization notes

To find every placeholder: `grep -rn "\[PLACEHOLDER" app/ components/`. All must be resolved before going live — see pre-deployment checklist.

---

## Architecture Overview

This is a single Next.js project that serves **one product with two purchase paths**:

| Brand | Make It Compound — the company |
|---|---|
| **Product** | **Compound** — the budgeting app |
| **Primary buyer** | **Coaches / advisors / planners** — pay $49 / $99 / $199 per month via `coach_subscriptions` to access the `/coach/*` dashboard. Their subscription includes their own Compound consumer app. |
| **Secondary buyer** | **Individuals** — pay $12/mo or $99/yr via `subscriptions` to use `/app/*` on their own. May connect a coach at any time. |

Everything lives at `makeitcompound.com`. The marketing site leads with the coach pitch; individuals are the secondary self-serve path.

| Zone | Path | Description |
|---|---|---|
| Marketing site | `/` | Coach-first home, `/about`, `/pricing`, `/for-coaches`, `/coaches/apply`, blog, resources, `/signup`, `/login`, `/contact` |
| Customer app | `/app/*` | Budgeting app — requires active or trialing consumer subscription OR an active coach subscription (coach plans bundle the consumer app) |
| Coach platform | `/coach/*` | B2B coach dashboard — requires role coach/admin AND approved `coach_profiles` AND active `coach_subscriptions` row |
| Platform admin | `/admin/*` | User + subscription + coach management — requires role admin AND email match `ADMIN_EMAIL` |

The marketing site drives coach applications first and self-serve signups second. Users log in via magic link and land in the `/app/*` budgeting experience; approved coaches additionally see `/coach/*`. Auth is handled by Supabase. Financial data is pulled via Plaid.

---

## Tech Stack

| Layer | Tool |
|---|---|
| Hosting | Cloudflare Pages |
| Frontend | Next.js (App Router) + Tailwind CSS |
| Language | TypeScript (strict mode) |
| CMS/Blog | Sanity |
| Auth | Supabase (magic link) |
| Database | Supabase (PostgreSQL) |
| Financial data | Plaid (transactions) |
| Courses | Teachable (external) |
| Booking | Calendly (embedded) |
| Email marketing | ConvertKit or Beehiiv |
| Video | YouTube (embedded, not self-hosted) |
| Payments | Stripe (subscriptions) |
| Error tracking | Sentry (server/worker via consumer-worker `withSentry` + main-worker forwarding) + Workers tail logs + `error.tsx` digests; client-side Sentry deferred |

---

## Site Structure

```
/                    → Home (coach-first pitch, individuals secondary)
/pricing             → Coach plans primary ($49/$99/$199) + individual plans secondary ($12/$99)
/signup              → Self-serve account creation (handles ?invite=<token>)
/login               → Magic-link sign in
/about               → Company story, what we believe, who we serve
/blog                → SEO content, financial guides (Sanity CMS)
/resources           → Free tools, calculators, lead magnets
/for-coaches         → Deeper sales page for Compound for Coaches
/coaches/apply       → Public coach-application form
/contact             → FAQ + contact methods (apply / email / social)
/studio              → Sanity Studio (dev only, blocked in prod)

/app                 → Compound app root (requires consumer subscription)
/app/dashboard       → Main budgeting dashboard
/app/accounts        → Connected bank accounts
/app/transactions    → Transaction list and categorization
/app/budgets         → Budget setup and tracking
/app/settings        → User settings
/app/settings/coach  → Connect to / disconnect from a coach
/app/onboarding      → First-time setup flow

/coach               → Coach dashboard (requires approved coach_profiles + active coach_subscriptions)
/coach/onboarding    → Plan selection (post-approval, pre-subscription)
/coach/clients/[id]  → Read-only client view + session-notes side panel
/coach/clients/[id]/notes → Full session-notes editor (coach-private)
/coach/invite        → Send and manage client invitations
/coach/settings      → Coach profile + accepting-clients toggle
/coach/settings/billing → Stripe checkout + Customer Portal

/admin               → Platform overview (combined consumer + coach metrics)
/admin/users         → All users
/admin/coaches       → All coaches + per-coach drill-in
/admin/applications  → Pending coach applications (approve/reject)
/admin/orphaned-items → Plaid Items belonging to cancelled subscriptions
/admin/audit         → Audit log
```

---

## Authentication Flow

- Magic link only — no passwords
- Supabase handles magic link generation, delivery, and session management
- After clicking magic link → lands on `/app/dashboard`
- If new user → redirected through `/app/onboarding` first
- Sessions expire after 120 minutes of inactivity (sliding) with a hard 12-hour absolute lifetime cap — enforced by middleware via the HMAC-signed `mic-activity` cookie (`<issued>.<last_active>.<sig>`). A client-side `IdleWatcher` mounted in every portal layout shows a "you're about to be signed out" toast 1 minute before idle expiry and force-logs-out the tab if no activity. Logout broadcasts on a `BroadcastChannel('mic-auth')` so other open tabs unmount sensitive UI immediately
- Refresh token rotation enabled — old tokens invalidated after use
- Logout invalidates session server-side, not just client-side cookie
- All `/app/*` routes protected via middleware — unauthenticated requests redirect to login

---

## Plaid Integration

- Used to connect bank accounts and pull transaction data
- Plaid Link initiated server-side — only authenticated users can generate a Link token
- Access tokens encrypted with AES-256-GCM before storage in Supabase
- Plaid item verified against authenticated user before any data is returned
- Webhook endpoint validates Plaid-Verification signature on every request

### Products requested (cost-optimised)

The Link config requests **`transactions`** only. Other Plaid products
(`auth`, `identity`, `investments`, `liabilities`) are deliberately NOT
requested because each adds to the per-Item monthly cost. If a feature
needs another product, add it to `PLAID_PRODUCTS` in `lib/plaid.ts` AND
prefer `additional_consented_products` over `products` so existing Items
don't have to re-link.

### Sync is webhook-driven ONLY

There is no scheduled polling for transactions. Sync runs only when a
Plaid webhook arrives:

- `TRANSACTIONS:SYNC_UPDATES_AVAILABLE` (modern, /sync) → enqueue
- `TRANSACTIONS:INITIAL_UPDATE` / `HISTORICAL_UPDATE` / `DEFAULT_UPDATE`
  (legacy /transactions/get-era codes) → enqueue
- The handler at `app/api/plaid/webhook/route.ts` writes a row to the
  `webhook_events` idempotency table, then sends a message to the
  `PLAID_QUEUE` Cloudflare Queue binding (`compound-plaid-queue`)
- The **Cloudflare Queue consumer worker** (`src/workers/queue-consumer.ts`,
  bound via `wrangler.consumer.jsonc`) auto-fires when messages arrive and
  calls `lib/plaid/sync` directly — no cron, no polling
- `/api/jobs/process` exists for the **reconciliation path** (drains the
  `transactions_sync_queue` D1 table for stuck/stale jobs), but is NOT
  what the webhook enqueues to
- See `lib/plaid/sync.ts` for the actual sync flavours:
  - First time (cursor IS NULL) → `/transactions/get` for **24 months** → store empty cursor
  - Every subsequent run → `/transactions/sync` with the cursor, paginate, persist after each page

**Never call Plaid from a page render or server action triggered by user
navigation.** Reads always come from the cached DB.

### Balance caching

- `accounts.current_balance_cents` + `accounts.balance_updated_at` are the
  canonical source for any balance shown in the UI.
- The dashboard, accounts page, coach view, and admin view all read from
  these columns. Zero Plaid calls on page render.
- The only path that hits Plaid for balance is `POST /api/plaid/refresh-balance`
  bound to the on-demand "Refresh" button on the accounts page. Rate-limited
  to 5/min/IP so a user mashing the button can't run up the bill.

### Item health monitoring

- `ITEM:ERROR` webhook with `ITEM_LOGIN_REQUIRED` → flip
  `plaid_items.status = 'needs_reauth'` + stamp `requires_reauth_at` and
  `last_error_at`. The `<ReauthBanner>` in `app/(app)/layout.tsx` reads
  this column on every portal page and surfaces a prominent re-auth
  prompt linking to `/app/accounts`.
- Other `ITEM:ERROR` codes → record `last_error` / `last_error_at` and let
  the next sync attempt retry.
- `PENDING_EXPIRATION` / `USER_PERMISSION_REVOKED` → flag as `needs_reauth`.
- The nightly retention Edge Function calls
  `find_stale_error_items('30 days')` to surface Items broken too long for
  manual follow-up — we never auto-revoke a broken Item because the user
  may still come back and re-auth.

### Item cleanup on subscription cancel + account delete

`lib/plaid/revoke.ts` exports `revokeAllUserPlaidItems(userId, reason)`,
which is called from:

- **Stripe webhook** on `customer.subscription.deleted` — stop paying
  Plaid per-Item for a cancelled customer
- **`hardDeleteUser`** during the final account erase

The helper calls `/item/remove` for every non-disconnected Plaid item for
the user, flips `plaid_items.status = 'disconnected'` locally regardless
of Plaid's response (Plaid tokens expire on their own, our DB must be
clean), and audit-logs each attempt with `metadata.reason` so ops can
trace why a revocation happened from the audit log alone.

### Cost dashboard

`/admin` shows:

- Active items count (rows with `plaid_items.status = 'active'`)
- Active connected accounts (`accounts.plaid_item_id IS NOT NULL` for active items)
- Needs-reauth count
- Estimated monthly cost = `active_plaid_accounts × PLAID_COST_PER_ACCOUNT`
- Cost per paying user = monthly cost ÷ count of `subscriptions.status = 'active'`

**Plaid 2026 pricing (per Plaid dashboard) — units are per CONNECTED ACCOUNT, not per Item:**

| Product | Rate | Enabled? |
|---|---|---|
| Transactions | $0.30 per connected account/month | ✅ |
| Recurring Transactions | $0.15 per connected account/month | ✅ (`recurring_streams` table in compound-ledger; webhook `RECURRING_TRANSACTIONS:DEFAULT_UPDATE/HISTORICAL_UPDATE` → `lib/plaid/recurring.ts syncRecurringStreams`; results merged into `lib/recurring.ts enrichBillsWithPlaidStreams` to augment/extend heuristic detection) |
| Transactions Refresh | $0.12 per successful call | ✅ (`/api/plaid/refresh-balance`, rate-limited 5/min/IP) |
| Investments Holdings | $0.18 per connected account/month | ✅ (gated by `PLAID_INVESTMENTS_ENABLED`; `additional_consented_products`) |
| Investments Transactions | $0.35 per connected account/month | ❌ TODO — see [lib/plaid/investments.ts](lib/plaid/investments.ts). Wires the `INVESTMENTS_TRANSACTIONS:DEFAULT_UPDATE` webhook + `/investments/transactions/get` sync to populate buy/sell/dividend rows into the main transactions table. |
| Enrich | $2.00 per 1,000 enrich calls | ✅ (drain capped at 250/day; sandbox routing keeps dev free) |

A typical Plaid Link brings 3-5 accounts per Item (checking + savings + CC
+ loans). At $0.30/account, a household with one Item averaging 4 accounts
costs $1.20/month — about double the legacy $0.50/Item estimate. The
admin cost dashboard reflects this. Adding Investments Holdings on a
broker Item with 3 accounts (brokerage + IRA + 401k) adds $0.54/mo.

`PLAID_COST_PER_ACCOUNT` defaults to `0.30`. Legacy `PLAID_COST_PER_ITEM`
env var is still read as a fallback so existing deploys don't break.

---

## Real-time UI updates

The portal uses two patterns to keep the UI fresh without page reloads.

### 1. Optimistic mutations + `router.refresh()`

Every user-initiated mutation should:

1. Optimistically update local component state (so the UI feels instant)
2. Call the Server Action
3. On success: rely on the action's `revalidatePath()` and call `router.refresh()` if needed
4. On error: roll back the local state and show a toast via `sonner`

Reference implementation: `TransactionRow.handleCategoryChange`. The pattern is intentionally light — no client cache library is needed because the App Router invalidates server-rendered pages via `revalidatePath`.

### 2. WebSocket invalidation for server-driven changes

For changes that happen without user action (Plaid webhook sync, Stripe webhook flipping subscription status, coach access events):

- The consumer worker owns a `NotificationHub` Durable Object keyed by `idFromName(userId)` — one DO per user, so user isolation is enforced at the routing layer (no cross-user leakage possible).
- Server-side mutations call `lib/realtime.pushInvalidate(userId, tables)` after they commit. That posts an `mic:invalidate` message to the user's DO, which fans it out to every open WebSocket connection for that user.
- Pages opt in via the **`<RealtimeMount tables={[...]} />`** helper (`components/portal/RealtimeMount.tsx`). The mount:
  - Subscribes to the `mic:invalidate` window event dispatched by `useNotificationStream` (the notifications WebSocket inside `components/portal/NotificationsBell/`)
  - Debounces a burst of events (default 500 ms) into a single `router.refresh()` — so a Plaid sync that writes 200 transactions does not trigger 200 re-renders
  - Cleans up the listener on unmount

### Adding Realtime to a new page

```tsx
// at the bottom of a server-rendered page
<RealtimeMount tables={["transactions", "accounts"]} />
```

Pick only the tables this page actually reads. Pages with too many tables will refresh more often than they need to.

### Adding optimistic-update to a new mutation

```tsx
const [value, setValue] = useState(initialValue);

async function save(newValue: string) {
  const previous = value;
  setValue(newValue);           // optimistic
  const result = await mutateAction(newValue);
  if (result?.error) {
    setValue(previous);          // rollback
    toast.error(result.error);
  }
}
```

The Server Action handles `revalidatePath()`; the rest of the page picks up the fresh data on the next render automatically.

---

## User Roles & SaaS Model

The app is a self-serve multi-tenant SaaS with an optional coach connection.

### Roles

- **customer** — self-serve user. Default for all signups. Owns their data.
- **coach** — verified financial coach. Read-only access to connected customers via `coach_connections`. No write access ever.
- **admin** — platform admin. One person (you). Locked at the app layer to `ADMIN_EMAIL`.

Legacy `user` / `client` role values exist in the enum for back-compat; migration 0021 backfills them to `customer`.

### Subscription gating

- Every `/app/*` request reads the user's row from `subscriptions` AND from `coach_subscriptions` (keyed by the same user id), then runs both through `gateForApp()`.
- Active statuses: `trialing`, `active` → allow.
- `past_due` → redirect to `/app/settings/billing` with a banner.
- `cancelled` / `paused` → redirect to `/pricing`.
- `/app/onboarding` and `/app/settings/billing` are always reachable so users can complete setup or fix payment.
- Subscription writes come from one source only: the Stripe webhook handler at `/api/webhooks/stripe` using the service-role key. Never trust client-side status.
- **Coach bundling:** Compound is included in every coach plan. If the caller has an `active` or `trialing` `coach_subscriptions` row, `gateForApp` grants `/app/*` access regardless of the consumer-subscription state. Coaches paying for the practice-management platform shouldn't ALSO pay $12/mo for the app they use to coordinate with their clients. Marketing should reflect this: "Includes your own Compound subscription." Implemented in [schemas/domain/subscription.ts](schemas/domain/subscription.ts) — the coach trial expiry is honored the same way as the consumer trial.

### Coach connections

- A customer types a coach's `MIC-XXXXXX` code in `/app/settings/coach`.
- `/api/coach/connect` validates the code (rate-limited 5 failed/hour/IP) and inserts an active `coach_connections` row.
- `/api/coach/disconnect` flips status to `removed` and the coach loses access on the next request.
- Coach view at `/coach/clients/[id]` asserts an active connection on every render and writes to `coach_access_log`.
- RLS policies use `is_coach_of(user_id)` for SELECT only. Coach cannot INSERT/UPDATE/DELETE customer data.

### Database tables added by the pivot

- `subscriptions` — one row per user. Service-role write only. Status read on every `/app/*` request.
- `coach_connections` — `(customer_id, coach_id, status)`. Partial unique index enforces one active coach per customer.
- `coach_access_log` — append-only audit of coach data accesses. Customer can read their own log.

### Stripe webhook events handled

- `customer.subscription.created/updated` → upsert subscription row
- `customer.subscription.deleted` → mark cancelled
- `invoice.payment_succeeded` → bump `current_period_ends_at`, send renewed email on `billing_reason=subscription_cycle`
- `invoice.payment_failed` → set `past_due`, send payment-failed email
- `customer.subscription.trial_will_end` → send trial-ending reminder

Idempotency: every event is deduped via `webhook_events.payload_hash = event.id`. Replays are no-ops.

### Security rules — coach data access

1. Every coach query path filters by both `coach_id = auth.uid()` AND an active `coach_connections` row. Never return customer data without both checks.
2. `/coach/*` and `/admin/*` return **404** (not 403) for unauthorized callers so the routes can't be enumerated.
3. Admin role alone is not sufficient for `/admin/*` — email must also match `ADMIN_EMAIL`.
4. Coach connection code lookups are rate-limited at the IP level. Failed lookups are audit-logged.

---

## Security Implementation

### Non-Negotiables — Always Enforce
- D1 has no RLS. Every query MUST filter by `user_id`, and that `user_id` MUST come from the server-side Supabase session (`await getUser()`) — never from a request body or URL param.
- Supabase service role key never referenced in client-side code — server-side only
- All secrets in environment variables — nothing hardcoded
- All IDs are UUIDs — no sequential integers anywhere
- CORS locked to production domain and localhost only
- HTTP always redirects to HTTPS

### Encryption
- Field-level encryption on all sensitive values before storage:
  - Plaid access tokens
  - Plaid item IDs
  - Bank account masks
  - Any third-party OAuth tokens
- AES-256-GCM via Node crypto
- Encryption key stored in environment variable — never in code
- Decrypted values never logged, never returned raw to the client

### API Security
- Every protected endpoint validates session token first
- Input validation via Zod on every request body
- Responses strip excess fields — return only what the UI needs
- Error responses are generic — no stack traces, no internal field names
- Request size limits on all endpoints
- Rate limiting via Cloudflare on all routes
- `/api/health` is gated by the `x-health-token` header. Requests without a
  token, or with a wrong token, return **404 with no body** (not 401/403) so
  the endpoint cannot be confirmed to exist. The successful body is
  `{ status, timestamp }` only — no env names, no version, no error
  detail. See [docs/health-check.md](docs/health-check.md).

### Rate Limiting
- Magic link generation: max 5 requests per email per 15 minutes
- Auth endpoints: max 10 attempts per IP per 15 minutes
- Configured via Cloudflare — not application-level

### Audit Logging
Every sensitive event writes to the `audit_logs` table:
- User login and logout
- Failed login attempts
- Any read or write of financial data
- Plaid connection and disconnection
- Account deletion
- Settings changes
- Anomaly detections

Audit log schema: `id, user_id, action, resource_type, resource_id, ip_address, user_agent, timestamp, success`

### Anomaly Detection
Alerts triggered and logged when:
- 10+ failed login attempts from one IP in 10 minutes
- Single user reads 1000+ records in 60 seconds
- Plaid webhook fails signature validation
- Request attempts to access another user's resource

Alerts sent to admin email via environment variable.

### Security Headers (Cloudflare)
- Strict-Transport-Security
- X-Content-Type-Options
- X-Frame-Options
- Content-Security-Policy
- Referrer-Policy
- Permissions-Policy

---

## Database Guidelines

- **D1, not Postgres.** Auth identity comes from Supabase, but all data lives in six D1 databases: `compound-core` (live app state), `compound-ledger` (transactions + holdings + monthly summaries), `compound-audit` (audit_log + webhook_events + email_events + budget_reallocations), `compound-sessions`, `compound-cache` (global cross-user cache rows — `merchant_intelligence`, `fund_metrics`), and `compound-notifs` (per-user notifications). D1 has no RLS — every query in app code must filter by `user_id` explicitly. The server-side `getUser()` helper from Supabase Auth is the only trusted source of identity.
- **Identity rule:** never accept `user_id` from a request body or URL param. Read it from the session via `await getUser()` inside the route/Server Action and use the verified value.
- Indexes on all foreign keys and frequently queried columns
- All IDs are UUIDs
- Never use `SELECT *` — always specify columns
- Paginate all endpoints that could return large result sets
- D1 schema lives in `src/db/schema/{core,ledger,audit,sessions}.sql`; incremental migrations live in `src/db/migrations/NNNN_*.sql`. Apply remotely with:
  ```bash
  npx wrangler d1 execute <db-name> --remote --file=src/db/migrations/<file>.sql
  ```
- **No ad-hoc DDL.** Every schema change — `ALTER TABLE`, `CREATE TABLE`, `CREATE INDEX`, etc. — MUST land as a new numbered file under `src/db/migrations/`, then be applied to **every environment** (prod + dev, plus any future staging). Running raw DDL via `wrangler d1 execute "ALTER TABLE ..."` or via the MCP D1 query tool against only one env causes silent schema drift; we hit `D1_ERROR: no such column: emoji` on dev in 2026-05-23 because seven columns had been hand-ALTERed onto prod without a migration file. After applying a migration, audit the other envs with `SELECT sql FROM sqlite_master WHERE type='table' AND name=...` to confirm parity.
- **Numbering.** Use the next free `NNNN_` prefix (zero-padded, four digits). Never reuse a number — duplicate `0014_*` files broke lexical ordering once and forced a rename to `0016_*`. If two PRs racing for the same number land at once, the second one to merge must bump.

---

## Database Performance & Scale

The three tables that grow unbounded (`transactions`, `audit_log`,
`webhook_events`) are kept small via R2 archival, not partitioning. D1 has
no native partitioning, and at our query patterns + retention thresholds we
don't need it — the indexes below keep plans flat well past where archival
truncates the hot window.

### Storage model

| Table | Hot window in D1 | Cold storage |
|---|---|---|
| `transactions` (in `compound-ledger`) | last 24 months | R2 NDJSON at `archives/transactions/<userId>/<YYYY-MM>.ndjson` + permanent `transaction_monthly_summary` aggregates in D1 |
| `audit_log` (in `compound-audit`) | last 90 days | R2 NDJSON at `archives/audit/<YYYY>/<MM>/audit-*.ndjson` |
| `webhook_events` (in `compound-audit`) | `processed`: 90 days, then R2-archived + deleted; `failed`/`dead_letter`/`received`: kept indefinitely, flagged for review at 90 days | R2 NDJSON at `archives/webhooks/<YYYY>/<MM>/webhooks-*.ndjson` |
| `email_events` (in `compound-audit`) | bounces + complaints: 1 year; all other event types: 90 days | R2 NDJSON at `archives/email-events/<YYYY>/<MM>/*.ndjson` |

### Index conventions

Every owned-data table gets:
1. **Composite index on `(user_id, <time-or-sort> desc)`** — primary query
   pattern is "this user's recent rows"
2. **Composite or single-column index on every FK** — so deletes/joins don't
   sequentially scan
3. **Partial indexes for nullable lookups** — e.g.
   `transactions_plaid_idx on (plaid_transaction_id) where plaid_transaction_id is not null`

### Retention schedule

Runs nightly at 02:00 UTC inside `runDailyCron` (`src/workers/cron/daily.ts`).
No separate retention worker; archive + delete happens in the same daily
pass that monitors D1 sizes and runs cost-alert checks:

| Action | Source | Target | Threshold |
|---|---|---|---|
| Archive + delete | `audit_log` | R2 NDJSON | older than 90 days |
| Archive + delete | `transactions` (raw rows in `compound-ledger`) | R2 NDJSON + `transaction_monthly_summary` upsert | older than 24 months |
| Archive + delete | `webhook_events` (status=processed) | R2 NDJSON | older than 90 days |
| Flag for review | `webhook_events` (status in failed/dead_letter/received) | sets `flagged_for_review_at` | older than 90 days — NEVER deleted |
| Archive + delete | `email_events` (bounces + complaints) | R2 NDJSON | older than 1 year (sender reputation evidence) |
| Archive + delete | `email_events` (sent/delivered/opened/clicked/failed) | R2 NDJSON | older than 90 days |

R2 objects are not auto-deleted by the app. If 7-year compliance retention
is required, configure an R2 bucket lifecycle policy in the Cloudflare
dashboard rather than scheduling a delete job.

### Query rules — enforce in code review

- **Never `SELECT *`** on any table. Spell out the columns. (`webhook_events`'
  column list is hoisted into a constant `WEBHOOK_EVENT_COLUMNS` in
  `lib/queue/webhook-events.ts` — same trick recommended elsewhere.)
- **Always filter by `user_id` first** on user-scoped queries — the
  composite index requires it as the leading column.
- **Always set a `LIMIT`** — even on admin pages. The transactions export
  caps at 5,000; admin lists cap at 500.
- **Cursor pagination, not OFFSET.** OFFSET=N requires Postgres to read +
  discard N rows; on millions of rows that's a sequential scan. Use
  `where (date, id) < (last_date, last_id)` and `order by date desc, id desc`.

### Maximum rows per query (rule of thumb)

| Surface | Cap |
|---|---|
| `/app/transactions` page | 100 per page, paginated |
| `/app/analytics` 6-month window | 2,000 hardcoded |
| `/api/transactions/export` | 5,000 hardcoded |
| Admin user/subscription list | 500 hardcoded |
| Any single-row lookup (e.g. `assertCoachAccess`) | 1 (use `.maybeSingle()`) |

### Connection pooling

Supabase ships two connection strings:

| Connection | URL form | Use it for |
|---|---|---|
| **Transaction-mode pooler** | `*.pooler.supabase.com:6543` | All application queries via the JS client. Best for short-lived per-request work — releases connections back to the pool between statements. |
| **Direct** | `db.*.supabase.co:5432` | Migrations + long-lived admin operations + `supabase db push`. Bypasses the pooler. |

The Supabase JS client uses the REST/Realtime endpoint (`*.supabase.co`)
and never connects to Postgres directly — pooling is therefore implicit
for app code. For any process that needs raw Postgres (migrations,
analytics jobs run from a shell), use `psql "$DATABASE_URL_POOLER"` for
transaction-mode work and `psql "$DATABASE_URL_DIRECT"` only for DDL.

### Realtime scope

Realtime is intentionally narrow:

**Enabled** (migration 0022): `transactions`, `accounts`, `plaid_items`,
`transactions_sync_queue`, `subscriptions`, `coach_access_log`.

**Explicitly NOT enabled**: `audit_log`, `webhook_events`. These are
high-volume write paths that the user never needs to see live; broadcasting
their changes would just waste bandwidth.

**Transaction subscriptions are user-scoped**: the `RealtimeMount` for
`transactions` passes `filter: user_id=eq.<id>` so Postgres broadcasts only
the calling user's rows. RLS still applies as a second layer, but the filter
keeps the wire quiet at scale.

---

## Data Lifecycle

### Account Deletion (full sequence)
1. Revoke all active sessions
2. Revoke all Plaid access tokens via Plaid API
3. Delete all transactions, accounts, and financial data
4. Delete all audit logs for the user
5. Delete the user record
6. Confirm no orphaned records remain

### Bank Disconnection
1. Revoke Plaid access token via Plaid API
2. Delete associated transactions and account records
3. Log to audit_logs

### Data Retention
- Store only what is actively used — no hoarding Plaid response fields
- Plaid access tokens deleted immediately on disconnection
- Logs retained for 90 days then purged

### Transaction Archive — D1 hot window + R2 cold storage

Each D1 database is capped at **10 GB**. `compound-ledger` (transactions
table) is the only one that grows unbounded with user activity, so it
runs on a tiered storage model:

| Tier | Where | Window | Used for |
|---|---|---|---|
| **Hot** | `compound-ledger.transactions` | last **24 months** | All UI queries — filters, search (FTS5), reports, analytics, exports |
| **Permanent aggregates** | `compound-ledger.transaction_monthly_summary` | forever | Long-range analytics (>24mo) — `(user_id, month, category_key)` keyed |
| **Cold** | R2 `compound-files` | >24 months | On-demand raw history — exports + audit |

The nightly archive job (`archiveOldTransactions` in
[src/workers/cron/daily.ts](src/workers/cron/daily.ts)) runs at 02:00 UTC
inside `runDailyCron` and:

1. Finds transactions where `date < first-of-month-24-months-ago`
2. Groups by `(user_id, month)` — up to 200 groups per cron invocation
3. For each group: streams NDJSON to
   `r2://compound-files/archives/transactions/<userId>/<YYYY-MM>.ndjson`,
   upserts the per-category row in `transaction_monthly_summary`, then
   `DELETE`s the raw rows from D1. FTS5 triggers cascade automatically.
4. Bounded per-run work so the worker CPU budget is never blown — a
   first-time backlog drains over several cron ticks.

**Reading archived data:** the export endpoint
([app/api/transactions/export/route.ts](app/api/transactions/export/route.ts))
queries D1 first. If D1 is empty AND the requested month is older than
the hot window, it transparently falls back to the R2 archive. Add the
same fallback to any other code path that needs raw history beyond 24
months — `isArchivedMonth(month)` + `loadFromArchive(R2, userId, month)`
is the pattern.

**Reading long-range aggregates:** for "spending in 2022" trend charts,
read from `transaction_monthly_summary` directly. The table is tiny
(one row per user × month × category) so even unbounded growth stays
well inside D1.

### D1 size monitoring + 10 GB ceiling

`checkD1Sizes` runs daily inside the same cron and writes to KV:

| Threshold | Action |
|---|---|
| **8 GB** (warn) | `alert:db_size:<dbName>:<date>` set in KV — admin dashboard surfaces a banner |
| **9.5 GB** (shard needed) | `alert:db_shard_needed:<dbName>` set in KV with no TTL — surfaces until cleared after sharding |

At 9.5 GB the response is to shard `compound-ledger`. The implemented
`LedgerRouter` ([lib/db/ledger-router.ts](lib/db/ledger-router.ts)) shards by
**date range** (each shard owns a `[startDate, endDate]` window; reads fan out
across overlapping shards, writes go to the current shard) — NOT by user_id
hash. Step-by-step procedure (provision the new D1 via wrangler, apply the
ledger schema, add the binding to both worker configs, seal the current shard +
register the next in the KV `ledger:db:registry`, deploy, clear the alert) is in
**[docs/ledger-sharding-runbook.md](docs/ledger-sharding-runbook.md)**. The
archive job is intentionally aggressive (24-month cutoff) so we should never hit
9.5 GB before product-market fit; if we do, the shard work is a one-week
project, not an emergency.

---

## TypeScript Guidelines

- Strict mode enabled in tsconfig — no exceptions
- No `any` types — use proper interfaces or `unknown` with type guards
- Supabase types generated from schema and used everywhere
- All Plaid API response shapes typed explicitly
- All API request and response bodies typed
- No `@ts-ignore` suppressions without a documented comment explaining why
- Zod schemas defined for all API inputs — shared between client and server where possible

---

## Error Handling

- Every API call in the frontend has loading, success, and error states
- Every server-side function has try/catch with typed error responses
- No unhandled promise rejections
- Global error boundary in the frontend catches unexpected crashes
- User-facing error messages are friendly and actionable — no technical jargon
- Plaid Link errors handled explicitly: connection failures, user cancellations, bank errors
- Supabase errors handled explicitly: connection failures, timeouts, constraint violations
- All pages have fallback UI if data fails to load
- 404 and 500 pages styled and implemented
- No stack traces or internal details ever reach the UI

---

## API Resilience

- Exponential backoff retry on all Plaid API calls (429, 500)
- Circuit breaker: 5 consecutive Plaid failures → pause 60 seconds before retry
- Request timeout limits on all external API calls
- Plaid error codes handled explicitly:
  - `ITEM_LOGIN_REQUIRED` → prompt user to reconnect
  - `INSTITUTION_DOWN` → show maintenance message
  - `RATE_LIMIT_EXCEEDED` → retry with backoff
- Graceful degradation: if Plaid is down, app loads with cached data

---

## Background Jobs

- Transaction sync is async — never blocks a user request
- Plaid webhooks enqueue to the `PLAID_QUEUE` Cloudflare Queue; the consumer worker (`src/workers/queue-consumer.ts`) auto-fires and calls `lib/plaid/sync` directly
- `transactions_sync_queue` D1 table tracks jobs for the reconciliation path (`/api/jobs/process`), not the primary webhook path
- Webhook processing is idempotent — duplicate webhooks processed only once
- Raw webhook payloads stored before processing for replay capability
- Failed webhooks retried 3 times then moved to `failed_webhooks` table with admin alert
- Reconciliation job checks for stale syncs periodically

---

## Logging

- No `console.log` in production — all logging goes through structured logging utility
- Logging utility: includes timestamp, severity, context — scrubs sensitive fields automatically
- Verbose logging in development only
- **Sentry — server/worker capture is LIVE; client-side is deferred.** The consumer worker is wrapped in `@sentry/cloudflare`'s `withSentry`; the main worker forwards `warn`/`error` events to it over the `CONSUMER` service binding via `lib/log.ts` (tagged `source_worker: "main"`), and `instrumentation.ts#onRequestError` routes Next server-side errors through that path. Direct `@sentry/nextjs` init on the main worker stays off because it pulls `@sentry/node` + `@opentelemetry/*`, which OpenNext can't bundle for Workers. Client-side Sentry (`instrumentation-client.ts`) is intentionally a no-op — browser crashes surface via `app/global-error.tsx` + per-segment `error.tsx` digests. Workers tail (`wrangler tail`) still captures structured logs at 100% sampling.
- Slow API responses tracked (threshold: 2 seconds)
- Health check endpoint at `/api/health` — gated by `x-health-token`; returns `{ status, timestamp }` only, never env or error details. Unauthorized callers see 404

---

## Performance Guidelines

(DB query rules — no `SELECT *`, index FKs, no N+1, always `LIMIT`, cursor
pagination — live in **Database Guidelines** + **Database Performance & Scale**.)

- Code splitting by route — each page loads only its own code
- Lazy loading for heavy components: charts, data tables, modals
- All images via `next/image` — WebP format, properly sized
- YouTube embedded via `next/third-parties` or `lite-youtube-embed`
- Supabase Realtime subscriptions unsubscribed on component unmount
- Static assets: long cache TTLs with content hashing
- Target Core Web Vitals: LCP < 2.5s, CLS < 0.1, FID < 100ms
- Target Lighthouse score: 90+ across all metrics

---

## Validation (Zod)

All schemas live in `/schemas`:
- Every API request body has a Zod schema
- Every API response from Plaid and Supabase validated before use
- All environment variables validated on startup — app fails fast if required vars missing
- Financial amounts: validated as numbers with decimal precision limits
- Dates: validated as proper formats with range checks
- All strings: maximum length limits enforced

---

## Notifications

### Email (Resend or Postmark)
Transactional emails implemented for:
- Magic link login
- Welcome after onboarding
- Bank connection confirmed
- Bank requires re-authentication
- Unusual account activity
- Account deletion confirmation
- Data export ready

All emails have plain text fallbacks.

### In-App
- Notification system for in-app alerts
- Plaid re-auth required → persistent banner
- Transaction sync errors → user-facing message with action steps
- All notifications dismissable and tracked as read/unread

---

## Environment Variables

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=          # Server-side only — never expose to client

# Plaid
PLAID_CLIENT_ID=
PLAID_SECRET=
PLAID_ENV=                          # production (not sandbox)
PLAID_WEBHOOK_SECRET=
PLAID_COST_PER_ACCOUNT=             # USD per active CONNECTED ACCOUNT per month (Plaid 2026 model). Default 0.30. Legacy PLAID_COST_PER_ITEM is still read as fallback.
PLAID_COST_REFRESH_PER_CALL=        # USD per /api/plaid/refresh-balance call. Default 0.12.

# Encryption
DATA_ENCRYPTION_KEY=                # AES-256 key (64 hex chars) — generate with: openssl rand -hex 32. Code reads DATA_ENCRYPTION_KEY (see lib/encryption.ts); optional DATA_ENCRYPTION_KEY_V<N> + ENCRYPTION_KEY_VERSION support key rotation.

# Sanity
NEXT_PUBLIC_SANITY_PROJECT_ID=
NEXT_PUBLIC_SANITY_DATASET=
SANITY_API_TOKEN=

# App
NEXT_PUBLIC_APP_URL=
ADMIN_ALERT_EMAIL=
HEALTH_CHECK_SECRET=                # Random 32+ char token — uptime monitor and CI send this as x-health-token. Generate with: openssl rand -hex 32. Must also be set as a GitHub Actions repository secret of the same name.
JOBS_TRIGGER_SECRET=                # Bearer token for /api/jobs/reconcile + /api/jobs/process. Set as a wrangler secret on BOTH the main worker and the consumer worker (consumer uses it to call the main worker's reconcile route via MAIN_APP service binding). `openssl rand -hex 32`.
MAINTENANCE_BYPASS_TOKEN=           # Token to bypass maintenance mode via ?mic-bypass=<token>. Sets a 24h HttpOnly cookie. `openssl rand -hex 32`.
ADMIN_EMAIL=                        # Email of the single platform admin. /admin/* is gated by this AND role='admin'.

# Resend
RESEND_API_KEY=                     # Resend API key. Must be set on BOTH workers — the main worker sends transactional emails inline (welcome, billing, Plaid), the consumer worker sends from the email queue.
RESEND_FROM_EMAIL=                  # Optional override for the from-address. Defaults to "noreply@makeitcompound.com".
RESEND_WEBHOOK_SECRET=              # Svix signing secret (whsec_...) for /api/webhooks/resend. When set, the webhook becomes the source of truth for `email_send_counters` and the inline trackEmailSend() defers to it.

# Marketing
NEXT_PUBLIC_CALENDLY_URL=
NEXT_PUBLIC_TEACHABLE_URL=
NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=

# Stripe billing
STRIPE_SECRET_KEY=                  # sk_live_... (sk_test_... in dev)
STRIPE_PUBLISHABLE_KEY=              # pk_live_... — server-side reference
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=  # Set only if loading Stripe.js client-side
STRIPE_WEBHOOK_SECRET=               # whsec_... — verifies /api/webhooks/stripe
STRIPE_MONTHLY_PRICE_ID=             # price_... created in Stripe Dashboard
STRIPE_ANNUAL_PRICE_ID=              # price_... created in Stripe Dashboard

# Compound for Coaches — three B2B coach price IDs (see "Compound for Coaches" section)
STRIPE_COACH_STARTER_PRICE_ID=       # $49/mo — up to 10 clients
STRIPE_COACH_GROWTH_PRICE_ID=        # $99/mo — up to 30 clients
STRIPE_COACH_PRO_PRICE_ID=           # $199/mo — unlimited clients

# Market data (investment projections)
FMP_API_KEY=                         # Financial Modeling Prep key. Optional — used as fallback to Yahoo Finance via /stable/profile when Yahoo returns empty. Without it, Yahoo failures surface as "data unavailable" in the projection card. Free Basic tier (250 calls/day) is sufficient.

# Monitoring
SENTRY_DSN=
SENTRY_AUTH_TOKEN=
```

**Rules:**
- All secrets validated on startup via Zod — app will not start if any are missing
- `SUPABASE_SERVICE_ROLE_KEY` and `DATA_ENCRYPTION_KEY` are server-side only — never prefixed with `NEXT_PUBLIC_`
- Separate values for development, staging, and production
- Cloudflare Pages environment variables set per environment in the dashboard
- `HEALTH_CHECK_SECRET` must also be configured as a GitHub Actions repository secret (Settings → Secrets and variables → Actions) so the post-deploy smoke test can call `/api/health`. Same value in CF Pages, GitHub Actions, and the uptime monitor.

---

## Development Guidelines

- Deploy via GitHub → Cloudflare Pages (automatic on push to main)
- Use Tailwind for all styling — no CSS modules or styled-components
- Use Next.js App Router — not Pages Router
- Sanity Studio at `/studio` in dev — excluded from public in prod
- Calendly embedded as inline widget on `/book`
- Feature flags and debug modes disabled in production
- Run `npm audit` before every production deployment — resolve all high and critical issues
- Supabase types regenerated after every schema change

---

## Pre-Deployment Checklist

- [ ] All secrets set on both workers via `wrangler secret put` (main + consumer)
- [ ] Plaid environment set to production (not sandbox)
- [ ] D1 migrations applied to all four databases via `wrangler d1 execute <db> --remote --file=...`
- [ ] `npm audit` run — no high or critical vulnerabilities
- [ ] No `console.log` statements in production code
- [ ] No hardcoded secrets anywhere in codebase
- [ ] Workers tail logs reviewed for a clean window — no unexpected errors
- [ ] Health check endpoint returning 200
- [ ] All `/app/*` routes verified as protected — unauthenticated access redirects
- [ ] Account deletion flow tested end to end — database verified clean after
- [ ] Plaid webhook signature validation confirmed working
- [ ] Anomaly detection alerts confirmed sending to admin email
- [ ] robots.txt configured — `/app/*` routes set to noindex
- [ ] Privacy Policy and Terms of Service live and linked from footer and login page
- [ ] All `[PLACEHOLDER]` markers resolved — run `grep -rn "\[PLACEHOLDER" app/ components/` and replace each one (hero screenshot, testimonials, pricing finalization)
- [ ] Pricing constants in `app/(main)/_home/pricing-constants.ts` match the Stripe Dashboard products
- [ ] `STRIPE_MONTHLY_PRICE_ID` and `STRIPE_ANNUAL_PRICE_ID` env vars point to the live Stripe prices that match the displayed dollar amounts
- [x] Better Stack uptime monitors configured — health probe (prod + dev, 30s interval, `x-health-token` header) + functional monitors (homepage, login, pricing, 5min interval)
- [x] Better Stack status page live at https://status.makeitcompound.com

---

## Compound for Coaches (B2B platform)

The coach platform is the second product on this codebase. It shares
infrastructure (auth, Supabase, Stripe, Plaid) with the consumer app but
runs entirely separate billing, RLS surfaces, and user role logic.

> **Planned — Pro-tier "covers connected clients" perk (not yet implemented).**
> `coach_subscriptions.covers_client_subscriptions` exists (default 0) but is
> currently unread. Phase 1 plan: when a coach is on the Pro plan, flip the
> column to 1 in the Stripe webhook, then have `gateForApp` grant `/app`
> access to any user with an active `coach_connections` row whose coach has
> `covers_client_subscriptions = 1`. Surface "Your coach covers your
> subscription" on `/app/settings/billing` for those clients (same bundled-
> state panel pattern as the coach's own billing page). Pro pays ~$1.80/mo
> Plaid per covered client; 30 clients = $54 cost vs $199 revenue (~73%
> margin), still healthy. Per-seat metered billing for Starter/Growth
> coaches is deferred until a real coach asks — premature without pricing
> data from live customers.

### Subscription tiers + Stripe price IDs

| Plan    | Price/mo | Client cap   | Env var |
|---------|----------|--------------|---|
| Starter | $49      | 10 clients   | `STRIPE_COACH_STARTER_PRICE_ID` |
| Growth  | $99      | 30 clients   | `STRIPE_COACH_GROWTH_PRICE_ID`  |
| Pro     | $199     | unlimited (100k cap for indexing) | `STRIPE_COACH_PRO_PRICE_ID` |

Coach subscriptions live in **`coach_subscriptions`** — a separate table
from consumer `subscriptions`. The Stripe webhook handler at
[app/api/webhooks/stripe/route.ts](app/api/webhooks/stripe/route.ts) classifies
events via `subscriptionKindForPriceId()` and writes to the correct table.

### Coach signup flow (self-serve, 2026-05-25)

1. Public submits at **`/coaches/apply`** (rate-limited 3/IP/day)
2. `submitCoachApplication` creates the Supabase auth user (if absent) and
   inserts the `coach_profiles` row with `application_status='pending'`,
   storing background + motivation as `application_data`
3. **Immediately auto-approved** — `submitCoachApplyForm` chains a call to
   `approveCoachApplication(userId, userId)` which:
   - flips `coach_profiles.application_status` → `approved`
   - bumps `profiles.role` to `coach`
   - generates a `coach_connection_code` (`MIC-XXXXXX` format)
4. `sendCoachApprovedEmail` ("you're in") goes to the new coach with their
   code + link to `/coach/onboarding`. Admin also gets a notification email
   (informational only — no approval action needed)
5. Coach signs in via magic-link → lands at `/coach/onboarding`, picks a plan,
   completes Stripe Checkout
6. Stripe webhook upserts `coach_subscriptions` row, layout unblocks `/coach/*`
7. **Activation reminder cron** (`notifyCoachesWithoutSubscription` in
   `src/workers/cron/daily.ts`) emails coaches once if they're 7+ days
   approved with no active `coach_subscriptions`. Dedup via KV
   (`coach:activation_reminder:<coachId>`, 1-year TTL — one reminder ever).

The `/admin/applications` route still exists for ops visibility — applications
no longer require approval action there, but admins can suspend/revoke coaches
via the same surface. Re-approval / re-rejection helpers
(`approveCoachApplication`, `rejectCoachApplication`) remain in
`lib/coach/applications.ts` because rejected/suspended coaches can be flipped
back manually.

### Client invitation flow

1. Coach at **`/coach/invite`** enters client email + optional message
2. `lib/coach/invitations.createCoachInvitation` enforces client limit, generates
   a 32-byte hex token, inserts `client_invitations` row (expires in 7 days)
3. Email sent to client with `${SITE_URL}/signup?invite=<token>`
4. `/signup?invite=<token>` validates the token, stores it in an HttpOnly cookie
5. After magic-link auth, `/auth/callback` consumes the cookie and calls
   `redeemInvitation`, which creates the active `coach_connections` row
6. Coach gets notified the client connected

### Session notes (coach-private)

Stored in **`session_notes`** table, encrypted at rest with AES-256-GCM via
`encryptSessionNote` / `decryptSessionNote` (lib/encryption.ts — same key
schedule as legacy coaching_notes).

- RLS: SELECT/INSERT/UPDATE/DELETE for the owning coach only; admin SELECT;
  **NO client policy at all** — a hard privacy boundary
- Admin-bypass viewers (admin browsing /coach/clients/[id]) do NOT see the
  notes panel; the page redacts it and `/coach/clients/[id]/notes` 404s

### Client limit enforcement

`lib/coach/limits.enforceClientLimit(coachId)` is the single source of truth.
Two code paths must call it before adding a new `coach_connections` row:

- `lib/coach/invitations.createCoachInvitation` — pre-flight
- `lib/coach/invitations.redeemInvitation` — re-checks at redemption time
  (between issuance and acceptance the coach may have hit the cap)

Server-side ONLY. Never trust client-side counts.

### Coach platform RLS — summary

| Table | Owner read | Owner write | Public/peer read | Admin |
|---|---|---|---|---|
| `coach_profiles` | self | self (status/limit columns frozen) | approved + accepting | r/w |
| `coach_subscriptions` | self (read) | service-role only | — | r |
| `session_notes` | coach | coach | — | r (no admin write) |
| `client_invitations` | coach (read) | service-role only | — | r |

### Coach platform routes — gating cheat-sheet

| Route | Auth | Role | coach_profiles approved | coach_subscriptions active |
|---|---|---|---|---|
| `/coach/onboarding` | ✓ | coach | ✓ | not required |
| `/coach/settings` | ✓ | coach | ✓ | not required |
| `/coach/settings/billing` | ✓ | coach | ✓ | not required |
| `/coach` and everything else | ✓ | coach | ✓ | required |
| `/coach/clients/[id]/notes` | ✓ | coach (NOT admin) | ✓ | required |

Admin (`role='admin'` + `email = ADMIN_EMAIL`) bypasses ALL of the above
*except* the `/coach/clients/[id]/notes` privacy boundary.

### Plaid cost impact of the coach model

Each coach who onboards N clients adds Plaid Items (typically 3-5
accounts per Item — checking + savings + CC + loans). At the 2026
$0.30/account rate, with an average of 4 accounts per client:

| Coaches × avg clients | New accounts | New Plaid spend / mo |
|---|---|---|
| 10 × 20  | 800   | $240   |
| 50 × 25  | 5,000 | $1,500 |
| 100 × 30 | 12,000 | $3,600 |

Coach revenue at the same scale (median Growth $99/mo): $990, $4,950, $9,900.
The platform stays profitable on the coach model as long as each coach's
contracted price exceeds `avg_clients × avg_accounts × PLAID_COST_PER_ACCOUNT`.
Growth's 30-client cap × 4 accounts × $0.30 = **$36 of Plaid cost vs $99
revenue** — ~64% gross margin (down from the legacy 85% estimate because
the unit changed). Re-check by setting `PLAID_COST_PER_ACCOUNT`.

### Database tables introduced (migration 0028)

- `coach_profiles` — public-facing coach record, drives apply→approve flow
- `coach_subscriptions` — B2B billing, parallel to consumer `subscriptions`
- `session_notes` — encrypted coach-private notes
- `client_invitations` — coach→client onboarding tokens

Companion helper functions: `coach_active_client_count(uuid)`,
`coach_has_active_subscription(uuid)`, `expire_stale_client_invitations()`.

---

## Cost Monitoring

The admin dashboard at `/admin` surfaces every cost-relevant metric on
demand, and `checkCostThresholds` (`src/workers/cron/cost-alerts.ts`) emails
the admin when any threshold trips. Numbers below are *estimates* — Stripe,
Plaid, and Cloudflare invoices are the authoritative source for billing.

### Per-user cost projections (steady-state)

Assumptions: each paying user has ~1.2 Plaid Items (~4 accounts each at
2026 Plaid rate of $0.30/account/mo); Stripe US standard fees of 2.9% +
$0.30 per monthly charge; D1 + Workers + R2 absorbed under Workers Paid
$5/mo until ~10k MAU; Resend free tier 3,000 sends/mo.

| Active paying users | Plaid accounts | Plaid spend | Stripe fees (mo) | Cloudflare | Resend | **Cost / user / mo** |
|---|---|---|---|---|---|---|
| 100   | ~480    | $144     | $35      | $5     | $0     | **$1.84**  |
| 1,000 | ~4,800  | $1,440   | $348     | $5     | $0     | **$1.79**  |
| 10,000| ~48,000 | $14,400  | $3,480   | $30*   | $20**  | **$1.79**  |

\* At 10k MAU Workers Paid plus add-ons (Vectorize over-quota, KV reads) likely runs ~$30/mo.
\*\* Resend Pro 50k sends/mo.

> **Households break the per-user assumption above.** This table is keyed
> *per paying user*, but a household bundles up to `MAX_HOUSEHOLD_MEMBERS`
> (6) people onto the owner's **single** subscription (`gateForApp` household
> bundling). Each member links their own Plaid accounts, so cost scales
> per-member while revenue stays flat at one $12 sub. A maxed 6-person
> household at ~4 accounts each ≈ 24 accounts × $0.30 = **$7.20/mo Plaid on
> $12 revenue** — nothing like the ~$1.79 above. The real margin driver is
> therefore cost-per-**account**, which is exactly what the `/admin`
> dashboard's `plaidPerPayingUser` (Plaid cost ÷ active subs) and
> `estimatedProfitMargin` already compute — trust those over this static
> table. The 6-member ceiling is enforced at BOTH the invite and redemption
> paths in [lib/household.ts](lib/household.ts) (`MAX_HOUSEHOLD_MEMBERS`);
> `checkHouseholdPlaidCost` in `src/workers/cron/cost-alerts.ts` alerts on any
> household exceeding 20 connected accounts (the per-user >5-items alert is
> keyed on `user_id` and cannot see household aggregates).

### Automated alert thresholds

Implemented in `src/workers/cron/cost-alerts.ts`. Each `(metric, threshold,
period_month)` tuple fires AT MOST ONCE per month via the `cost_alert_history`
dedup ledger in `compound-audit`. Resetting an alert means deleting its row.

| Metric | Threshold | Source of truth | Action |
|---|---|---|---|
| Plaid Items count | 500 / 1,000 / 2,000 (tripwires) | `plaid_items` where status='active' | Email admin — re-evaluate per-account contract |
| D1 aggregate size | 8 GB (warn) | `metrics:dbSizeBytes` KV (written by daily cron) | Email admin — verify retention is running |
| D1 aggregate size | 9.5 GB (shard) | same | Email admin — begin user-hash sharding on compound-ledger |
| Resend monthly sends | 80% of plan limit | `email_send_counters.count` | Email admin — review Resend plan |
| Plaid Items per user | > 5 active | inline SQL `GROUP BY user_id HAVING > 5` | Email admin — investigate outlier |
| Connected accounts per household | > 20 | inline SQL `GROUP BY profiles.household_id` | Email admin — sub-sharing / oversized household eating the single-sub margin |
| Orphaned Plaid Items | ≥ 1 new today | `plaid_orphaned_items` (idempotent insert per day) | Email admin — review at `/admin/orphaned-items` |
| Plaid cost share of MRR | ≥ 10% | computed (admin UI only, not alerted) | Margin warning on dashboard |

### Plaid orphan detection

- Runs daily at 02:00 UTC inside `runDailyCron` (no separate cron worker)
- Detects active `plaid_items` belonging to users with `cancelled`/`paused` subscriptions
- Inserts each new orphan into `plaid_orphaned_items` (idempotent — daily detection key)
- **Never auto-revokes** — admin manually confirms revocation at
  `/admin/orphaned-items`. The button calls `revokeAllUserPlaidItems` (same
  helper used by hard-delete and the Stripe `subscription.deleted` webhook)
- Resolved rows stay in the table as a historical audit trail

### Feature flags

Removed from the codebase (commits `5401435` + `05d3901`, 2026-05-26). The
old `lib/features.ts` + `public.feature_flags` table + `/admin/feature-flags`
admin page + `isFeatureEnabled()` callsites are all gone. Runtime toggling
moved to **Cloudflare Flagship** (binding `FLAGS` in [wrangler.jsonc](wrangler.jsonc),
app id in dash → Flagship). The binding is declared but currently has no
in-code readers — re-introduce a thin wrapper around
`env.FLAGS.getBooleanValue(key, defaultValue, { targetingKey: userId })`
when the first gated feature lands.

### Bundle size baseline

Run `npm run analyze` to regenerate the interactive treemaps (uses webpack
because @next/bundle-analyzer isn't Turbopack-compatible yet). Reports
write to `.next/analyze/{client,nodejs,edge}.html`.

#### Cloudflare Worker bundle (server-side)

Baseline (recorded 2026-05-20, Next 16.2.6):

| Bundle | Uncompressed | Gzip | CF limit |
|---|---|---|---|
| Main worker (`handler.mjs`) | 11.8 MB | **2.7 MB** | 10 MB ✅ |
| Middleware (`handler.mjs`) | 807 KB | **178 KB** | 10 MB ✅ |

Worker bundle composition: ~4 MB is Next.js + React framework (unavoidable);
~4 MB is app page/chunk code; ~1.4 MB is third-party SDKs (Stripe, Supabase,
Sanity — all server-only). `serverExternalPackages` does not work in the CF
Workers context because there is no filesystem at runtime — everything must
be bundled by OpenNext.

The main lever for future worker size reduction is moving to a lighter
framework or splitting into multiple workers — both deferred until needed.

#### Client-side bundles

Baseline (recorded 2026-05, Next 16.2.6, webpack target):

- **Total client `.next/static/chunks/` size:** ~11 MB raw (~3 MB gzipped)
- **Largest individual chunks:**
  - `72d7f31f.*.js` (2.3 MB) — Sanity Studio. Only loaded at `/studio`,
    which is dev-gated; doesn't affect production-user payload.
  - `8280.*.js` (1.6 MB) — Sanity Studio shared.
  - `2841.*.js` (772 KB) — Recharts. Loaded on `/app/analytics` only.
  - `a4634e51.*.js` (500 KB) — jsPDF + autotable. Loaded on the PDF
    export path only.
  - `1660.*.js` (496 KB) — Plaid Link client.
- **Framework baseline:** 188 KB.

**Target maximum** for any *user-route* first-load JS: **300 KB gzipped**
(roughly 900 KB raw). Routes currently inside the budget: marketing pages
(`/`, `/about`, `/pricing`), auth pages, and most `/app/*` pages.

**Routes that exceed the target** (acceptable because lazy-loaded behind
explicit user action):
- `/app/analytics` — Recharts
- `/app/transactions/export` — jsPDF
- `/studio/*` — Sanity Studio (dev-only)

**Dependencies over 50 KB to keep an eye on:**

| Dep | Size (min) | Used at | Lighter alternative |
|---|---|---|---|
| `sanity` + studio | 2.3 MB | `/studio` (dev only) | none — keep gated |
| `recharts` | 770 KB | `/app/analytics` | `chart.js` (~250 KB) or roll thin SVG charts |
| `jspdf` + autotable | 500 KB | PDF export | **Keep client-side (decision 2026-06-01).** Server-side via Cloudflare Browser Rendering was evaluated and deferred: the chunk is already lazy-loaded behind an explicit export click and never hits any user route's first-load budget, so the perf rationale is hollow — while Browser Rendering adds a recurring paid add-on, ~1–3s render latency, and a new failure mode on the coach **compliance** export path that currently works. Revisit ONLY on a product trigger (a coach wants prettier/branded compliance or snapshot PDFs) or if client-side jsPDF starts failing (e.g. mobile memory on huge exports); if so, scope it to the coach PDFs only and consider `pdf-lib` (runs in Workers, no paid browser) before Browser Rendering. |
| `react-plaid-link` | 490 KB | `/app/accounts` Link button | none — required by Plaid |
| `next-sanity` | ~120 KB | blog rendering | none — required |
| `stripe` | ~100 KB (server) | `/api/webhooks/stripe` | server-only, no client impact |
| `plaid` (SDK) | ~150 KB (server) | webhook + sync | server-only, no client impact |
| `papaparse` | ~50 KB | CSV import (`CsvImport.tsx`) | already lazy-loaded via `await import()` — no action needed |
| ~~`canvas-confetti`~~ | ~~60 KB~~ | **removed 2026-05-20** | replaced with vanilla JS particle burst in `GoalsDebtsManager.tsx` |

When adding a new dependency over 50 KB minified, audit it: does the route
already exceed the user-route target, or is it lazy-loaded behind an
explicit user action? If neither, find a lighter alternative.

---

## AI Features

All AI features use **Cloudflare Workers AI** via the `env.AI` binding, routed through
**Cloudflare AI Gateway** (`AI_GATEWAY_URL`) for caching, analytics, and rate limiting.
Vector search uses **Cloudflare Vectorize** (`compound-embeddings` index, 768-dim BGE).

Full details — models, surfaces, caching, cost estimates — in [docs/ai-usage.md](docs/ai-usage.md).

### Quick reference

> **Dead AI modules removed (2026-06-01).** `lib/ai/spending-summary.ts`, `lib/ai/tax-suggest.ts`, `lib/ai/session-summary.ts`, and `lib/ai/session-note-summary.ts` were deleted — they routed through the gateway but had **zero callers** anywhere in the app (orphaned duplicates). The live "weekly spending insight" is `lib/ai/insights.ts` (`generateInsight`), NOT the old `spending-summary.ts`. The `/app/taxes` page uses local `TAX_LINES` constants + manual tax-line routes, never an AI suggester. No coach save path ever called `summarizeSessionNote`. Barrel exports in `lib/ai/index.ts` updated. The table below is the authoritative list of AI features that actually fire — anything not listed here is not wired.
>
> **Financial Q&A removed + health-narrative made lazy (2026-06-01, cost-at-scale pass).**
> - **Financial Q&A deleted.** The `/api/chat/financial` route was already disabled (returned 404) with `FinancialChatCard` commented out of the dashboard. Removed `lib/ai/financial-qa.ts` (two AI calls/question — classify + narrate), the route, the component, and both test files. If re-introduced, cache the `classify` step separately — it depends only on question text + category names, not financial data, so it's far more cacheable than `narrate`.
> - **Budget-health narrative is now lazy.** The weekly-score cron (`src/workers/cron/weekly-score.ts`) used to generate a one-sentence AI narrative for **every** scored user every Monday — the bulk of its AI cost, and most users never open the dashboard that week. Now the cron stores `narrative = NULL`; the narrative is generated on the **first** `/api/health-score/latest` read (`lib/ai/health-narrative.ts`) and persisted back to the row (`UPDATE … WHERE narrative IS NULL`, scoped by user_id+score_date). The AI call only fires for users who actually view their score. Switched the model from `8b-instruct-fast` → `3b-instruct` (one templated sentence doesn't need 8b). This is the pattern to copy for any other per-user-cron narrative (e.g. monthly_report) if its cost grows. The cron's `BATCH = 200` user cap still applies — fixing that to process all users will multiply nudge/monthly-report AI cost linearly, so make those lazy too before lifting the cap.

| Feature | Model | Where | Cached? |
|---|---|---|---|
| Transaction auto-categorization | `llama-3.2-3b-instruct` | Plaid queue consumer | No |
| Weekly spending insight | `llama-3.1-8b-instruct-fast` | Dashboard card (`lib/ai/insights.ts`) | KV 7 days |
| Forecast narrative | `llama-3.1-8b-instruct-fast` | `/app/forecast` low weeks | KV 7 days |
| Anomaly narration | `llama-3.1-8b-instruct-fast` | Notification + email | No |
| Re-engagement email copy | `llama-3.1-8b-instruct-fast` | Email queue consumer | KV 7 days |
| Budget-health narrative | `llama-3.2-3b-instruct` | **Lazy** — generated on first `/api/health-score/latest` read, persisted to the row (`lib/ai/health-narrative.ts`) | DB (per user/week) |
| Mid-month nudge subject | `llama-3.2-3b-instruct` | Nudge cron → email | No (per-user prompt) |
| Monthly report narrative | `llama-3.1-8b-instruct-fast` | Monthly-report cron → email + `/app/reports` | No (per-user prompt) |
| Coach session brief | `llama-3.1-8b-instruct-fast` | `/coach/clients/[id]` | KV 4h |
| Coach bulk outreach personalization | `llama-3.1-8b-instruct-fast` | `/coach/outreach` | No |
| Semantic transaction search | `bge-base-en-v1.5` + Vectorize | Transaction search bar | Vectorize index |
| Sanity content search | `bge-base-en-v1.5` + Vectorize | Marketing site search | Vectorize index |
| Teen budget summary | `llama-3.1-8b-instruct-fast` | Family share link | KV 1 month |

### AI rules

- **User isolation in Vectorize is mandatory.** Every `env.VECTORIZE.query()` call MUST include `filter: { userId: { $eq: userId } }`. There is no row-level security in Vectorize — the filter is the only thing separating users.
- **All AI calls must have a deterministic fallback.** Never block page render or a critical path on an AI call. If the model fails, show a templated message.
- **Privacy:** financial transaction data stays inside Cloudflare's network. Workers AI does not log requests by default. Session notes are encrypted at rest before any AI summary is stored.
- **Estimated total cost:** ~$10–20/month at 1k MAU, ~$80–150/month at 10k MAU.

---

## Mobile API surface (iOS + Android parity)

The native apps consume the same REST `/api/*` routes the web app uses,
authenticated via `Authorization: Bearer <supabase-jwt>` (Supabase JS SDK
on the device → existing bearer path in `lib/auth/api-user.ts`). The web
app continues to use Server Actions; mobile cannot call those, so every
mobile-relevant action has a parallel REST mirror.

### Mobile-only routes (new in branch `claude/mobile-app-audit-ios-android-yW2rB`)

| Route | Purpose |
|---|---|
| `GET  /api/mobile/boot` | Single cold-start payload: user, profile, subscription, gate decision, unread count, server time |
| `GET  /api/mobile/version` | Soft + hard upgrade gate. Reads from KV `mobile:version:{ios,android}`; returns `{ minimum, latest, storeUrl, blocked, updateAvailable, message?, maintenance? }`. Public (pre-auth) |
| `POST /api/devices/register` | Upsert FCM/APNs token for the caller. `{ platform, token, appVersion? }` |
| `POST /api/devices/unregister` | Idempotent delete by `{ token }` |

### Server Action ↔ REST mirror map

Mobile parity routes for every consumer-facing action in `app/(app)/actions.ts`:

| Server Action | REST mirror |
|---|---|
| `createAccount` | `POST   /api/accounts` |
| `renameAccount` | `PATCH  /api/accounts/[id]` (rename-only: body has just `name`) |
| `updateAccount` | `PATCH  /api/accounts/[id]` (full body) |
| `deleteAccount` | `DELETE /api/accounts/[id]` |
| `updateTransactionCategory` / `updateTransactionNote` | `PATCH  /api/transactions/[id]` |
| `createTransaction` | `POST   /api/transactions` (income stored as negative cents) |
| `deleteTransaction` | `DELETE /api/transactions/[id]` (`is_manual=1` in WHERE — Plaid rows protected) |
| `bulkUpdateTransactionCategory` | `POST   /api/transactions/bulk` `{ op:"categorize", ids, categoryId }` |
| `bulkDeleteTransactions` | `POST   /api/transactions/bulk` `{ op:"delete", ids }` |
| `updateCategory` / `archiveCategory` | `PATCH  /api/categories/[categoryId]` (folds both via `archived` field) |
| `upsertBudgets` | already covered by `PUT /api/budget` |
| `copyLastMonthBudget` | `POST   /api/budget/copy-last-month` |
| `coverFromCategory` | `POST   /api/budget/cover` (stable error codes: `same_category`, `missing_from`, `missing_to`, `insufficient`) |
| `deleteBudget` | `DELETE /api/budget/[id]` |
| `applyRoundupToGoal` | `POST   /api/goals/[goalId]/roundup` (clamps to target, returns `{ completed, newTotal }`) |
| `upsertNetWorthSnapshot` | `POST   /api/net-worth/snapshot` (month computed server-side) |

**Pattern:** SQL lives in shared helpers under `lib/mutations/` (one file per domain: `accounts`, `transactions`, `categories`, `budgets`, `goals`, `net-worth`). Both the Server Action and the REST mirror call the same helper — no duplication. The parameter type is `D1Queryable` (exported from `lib/db/server-session`), which is satisfied by both `D1Database` and `D1DatabaseSession`. Server Actions and API routes obtain a session via `openWriteSession(env.DB_CORE)` (forces primary) and flush the bookmark cookie via `flushBookmark(session)` before returning. Cache-invalidation helpers (`invalidateAccountsForUser`, `invalidateCategoriesForUser`, `invalidateRecurringCaches`) and `revalidatePath` stay in the caller, not in the shared helper.

**Cross-user safety on every mirror:** `WHERE user_id = ?` (or
household-scoped `sharedResourceWhere`) is mandatory. No-row-matched
returns 404 (not 403) and fires `detectUnauthorizedAccess` so probes show
up in the anomaly log.

### Native push pipeline

- **Token registration:** `/api/devices/register` writes to the `device_tokens`
  table (migration `0018`).
- **Dispatch:** `lib/notifications.ts` `notify()` appends a fire-and-forget
  call to `dispatchPushIfTokens` (in `lib/notifications/push.ts`) after the
  in-app row insert + WebSocket fanout. Unconditional — no feature flag (the
  whole `lib/features.ts` / `feature_flags` system was removed on main, moved
  to Cloudflare Flagship which has no in-code readers). The dispatch no-ops
  when the user has no registered `device_tokens`, so calling it for every
  notification is safe for web-only users.
- **Transport:** FCM HTTP v1 (covers Android natively + iOS via FCM→APNs
  proxy). One credential, one path. Auth via `FCM_SERVICE_ACCOUNT_JSON`
  wrangler secret — a service-account JSON, base64-encoded OR raw.
- **Dead-token pruning:** dispatcher deletes rows on `UNREGISTERED` /
  `INVALID_ARGUMENT` so the next notification doesn't retry them.
- **Coalescing:** `collapseKey` is set to the notification `type` so a
  phone offline for an hour doesn't buzz five times on reconnect.

### Universal Links + App Links

- `public/.well-known/apple-app-site-association` — iOS. `[PLACEHOLDER:TEAMID]`
  must be replaced with the 10-character Apple Developer Team ID before
  release.
- `public/.well-known/assetlinks.json` — Android. SHA-256 fingerprint of
  the Play upload key must be filled in.
- `next.config.ts` pins both files to `Content-Type: application/json` +
  1-hour cache. Apple silently drops the association if the MIME is wrong.

### Native client (apps/mobile)

The Expo / React Native client lives in `apps/mobile/` as its own
package. It's excluded from the web's tsconfig + jest scopes — run
its tests from inside the directory:

```bash
cd apps/mobile
npm install
npm test          # jest-expo, ~5 component + util suites
npx expo start    # boots the dev client
```

Stack: Expo SDK 52 + React Native 0.76 + `expo-router` + Supabase JS SDK
+ `expo-notifications` + `expo-secure-store` (refresh-token storage). EAS
Build / Update / Submit is preconfigured in `apps/mobile/eas.json`.

The mobile app talks to this same Workers backend over the bearer-auth
path — every `/api/*` route works exactly as the web does, just with
`Authorization: Bearer <supabase-jwt>` instead of cookies. See
`apps/mobile/README.md` for what's implemented and what's deferred.

### Pre-launch checklist for mobile

- [ ] Apply migration 0018 (`device_tokens`) to all four D1 envs (migration
      0019 seeded the now-removed `mobile_push_enabled` flag — no longer needed)
- [ ] `wrangler secret put FCM_SERVICE_ACCOUNT_JSON` on the main worker
- [ ] Fill in iOS team ID + Android SHA-256 in `public/.well-known/*`
- [ ] Set `mobile:version:ios` + `mobile:version:android` in KV with real values
- [ ] Verify Universal Links via Apple's CDN validator
- [ ] Send a test push to a real device to confirm the FCM path (push is
      unconditional — no flag to flip)
- [ ] App Store Reader-exemption form filed (or StoreKit fallback ready)

---

## Out of Scope (for now)

- On-site payment processing
- Custom course platform
- SMS-based MFA (TOTP only if MFA added)
- ~~Native mobile app~~ — REST-mirror surface now complete; client app is the next workstream
```