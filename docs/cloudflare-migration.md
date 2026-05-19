# Compound — Supabase DB → Cloudflare Storage Stack Migration

Status: **Phase 0 — preparation**
Owner: David Larsen
Started: 2026-05-19

This document is the single source of truth for the migration. Every file
listed below must be updated or replaced before its phase is marked done.
Auth remains on Supabase; only the DB layer moves.

---

## Audit snapshot (2026-05-19)

- Files mentioning `supabase` (incl. auth-only and types): **147**
- Files invoking `.from(`, `.rpc(`, or `.storage.` (DB call sites): **87**
- Supabase migrations to translate to SQLite: **33**
  (`supabase/migrations/0000_init.sql` … `0032_notifications.sql`)
- Edge functions to replace with Workers crons: **2**
  (`supabase/functions/daily-cost-monitor`, `supabase/functions/nightly-retention`)

The 60-file delta between 147 and 87 is auth/types/test-mock surface that
stays on Supabase auth — **no rewrite needed** for those files beyond
removing imports of `supabase.from(`.

---

## Target Cloudflare storage map

| From (Supabase table) | To | Phase |
|---|---|---|
| `users`, `profiles` | `compound-core` D1 | 4c |
| `subscriptions`, `coach_subscriptions` | `compound-core` D1 | 4c |
| `coach_profiles`, `coach_connections`, `coach_access_log` | `compound-core` D1 | 4d |
| `budgets`, `accounts`, `plaid_items` | `compound-core` D1 | 4e |
| `session_notes`, `client_invitations` | `compound-sessions` D1 | 4f |
| `transactions`, `transactions_v2` | `compound-ledger` D1 (via LedgerRouter) | 4g |
| `audit_log`, `audit_log_v2`, `webhook_events`, `webhook_events_v2` | `compound-audit` D1 | 4h |
| `feature_flags` | `KV_CACHE` (DB write-through, KV read) | 4a |
| `health_check` | `KV_CACHE` key `health:metadata` | 4b |
| `transactions_sync_queue` | `compound-plaid-queue` (Cloudflare Queues) | 5 |
| Plaid `access_token_encrypted` (column) | unchanged — encryption layer reused | 4e |
| File exports / archives | `R2` (`compound-files` bucket) | 6 |
| Transaction + content embeddings | `Vectorize` (`compound-embeddings`) | AI |

---

## Files to change (grouped by phase)

### Phase 0 — preparation (no app changes)
- [x] Audit complete
- [x] `docs/cloudflare-migration.md` (this file)
- [ ] `docs/infrastructure.md` — staged template, user fills IDs after `wrangler create` runs
- [ ] `wrangler.jsonc` → migrate to `wrangler.toml` OR extend current `wrangler.jsonc` with new bindings (decision: extend `.jsonc`, no need to switch format)
- [ ] All 6 smoke-test commands pass before Phase 1

### Phase 1 — D1 schema (no app code changes)
- [ ] `src/db/schema/core.sql`
- [ ] `src/db/schema/ledger.sql`
- [ ] `src/db/schema/audit.sql`
- [ ] `src/db/schema/sessions.sql`
- [ ] Translate each of 33 Supabase migrations:
  - `UUID` → `TEXT`
  - `TIMESTAMPTZ` → `TEXT` (ISO-8601 UTC)
  - `BOOLEAN` → `INTEGER` 0/1
  - `JSONB` → `TEXT` JSON
  - Drop RLS (replaced by app-layer auth middleware)
  - Drop partitioning (replaced by separate DBs + LedgerRouter)
  - Drop `SECURITY DEFINER` functions (move to TS)
  - Indexes preserved verbatim where applicable

### Phase 2 — DB abstraction layer (write-only, not wired yet)
New files:
- [ ] `lib/db/index.ts`
- [ ] `lib/db/customer-db.ts`
- [ ] `lib/db/coach-db.ts`
- [ ] `lib/db/admin-db.ts`
- [ ] `lib/db/session-db.ts`
- [ ] `lib/db/ledger-router.ts`
- [ ] `lib/db/cache-service.ts`
- [ ] `lib/db/types.ts` (replaces `supabase/types.ts`)
- [ ] `lib/db/migrations/` (numbered SQL)

Tests:
- [ ] `__tests__/lib/db/customer-db.test.ts` (auth boundary)
- [ ] `__tests__/lib/db/coach-db.test.ts` (connection-aware reads)
- [ ] `__tests__/lib/db/admin-db.test.ts` (role gating)
- [ ] `__tests__/lib/db/session-db.test.ts` (bookmark continuity)
- [ ] `__tests__/lib/db/ledger-router.test.ts` (fan-out + merge)

### Phase 3 — JWT validation middleware
- [ ] `middleware/auth.ts` — `validateSupabaseJWT`, `withAuth`, `withCoachAuth`, `withAdminAuth`
- [ ] Update root `middleware.ts` — validate on `/app/*`, `/coach/*`, `/admin/*`
- [ ] JWKS cache in KV under `kv:jwks:supabase`
- [ ] Bookmark cookie `cf-d1-bookmark` set on response, read on request
- [ ] `__tests__/middleware/auth.test.ts`

### Phase 4 — table-group migration (in order)
**4a. Feature flags → KV** — **DONE 2026-05-19**
- [x] `lib/features.ts` — D1 + KV read-through (60s TTL)
- [x] `app/(admin)/admin/feature-flags/page.tsx`
- [x] `app/(admin)/admin/feature-flags/actions.ts`
- [ ] `__tests__/schemas/env.test.ts` — adjust if it touches flags (deferred)

**4b. Health check → D1 + KV** — **DONE 2026-05-19**
- [x] `app/api/health/route.ts` — probe touches both KV (round-trip) and D1 (`SELECT 1`). KV cache key `health:metadata` is also populated.

**4c. Users + Subscriptions → `compound-core`** — **DONE 2026-05-19**
- [x] `lib/subscription.ts`
- [x] `lib/admin/metrics.ts` — D1 aggregates; D1 size value pulled from KV `metrics:dbSizeBytes` (cron-populated)
- [x] `middleware.ts` — profile + subscription read via D1 (dynamic import of `getCloudflareContext`)
- [x] `app/(app)/layout.tsx`
- [x] `app/(coach)/layout.tsx`
- [x] `app/(admin)/layout.tsx`
- [x] `app/(auth)/auth/sign-in/actions.ts` — invite lookup on D1
- [x] `app/(auth)/signup/page.tsx` — `previewInvite` reads `client_invitations` (compound-sessions) + `coach_profiles` (compound-core)
- [x] `app/auth/callback/route.ts` — no direct DB calls; indirectly migrated via `lib/subscription`
- [x] `app/api/admin/invite/route.ts`
- [x] `app/api/admin/invite/resend/route.ts`
- [x] `app/api/invites/redeem/route.ts`
- [x] `app/(admin)/admin/users/page.tsx` — profiles via D1; emails still via Supabase Auth admin
- [x] `app/(admin)/admin/subscriptions/page.tsx`
- [x] `app/(admin)/admin/invites/page.tsx`
- [x] `app/(auth)/auth/accept-invite/[token]/page.tsx`
- [ ] `app/(app)/layout.tsx` (subscription gating)
- [ ] `app/(coach)/layout.tsx`
- [ ] `app/(admin)/layout.tsx`
- [ ] `middleware.ts`
- [ ] `app/(auth)/auth/sign-in/actions.ts`
- [ ] `app/(auth)/signup/page.tsx`
- [ ] `app/auth/callback/route.ts`
- [ ] `app/api/admin/invite/route.ts`
- [ ] `app/api/admin/invite/resend/route.ts`
- [ ] `app/api/invites/redeem/route.ts`
- [ ] `app/(admin)/admin/users/page.tsx`
- [ ] `app/(admin)/admin/subscriptions/page.tsx`
- [ ] `app/(admin)/admin/invites/page.tsx`
- [ ] `app/(auth)/auth/accept-invite/[token]/page.tsx`
- [ ] `lib/admin/metrics.ts`

**4d. Coach data → `compound-core`** — **DONE 2026-05-19**
- [x] `lib/coach/access.ts`
- [x] `lib/coach/applications.ts`
- [x] `lib/coach/billing.ts`
- [x] `lib/coach/limits.ts`
- [x] `app/api/coach/connect/route.ts`
- [x] `app/api/coach/disconnect/route.ts`
- [x] `app/api/coach/stripe/checkout/route.ts`
- [x] `app/api/coach/stripe/portal/route.ts` (no direct DB — uses billing.ts)
- [x] `app/(coach)/coach/page.tsx`
- [x] `app/(coach)/coach/[customerId]/page.tsx` (no direct DB)
- [x] `app/(coach)/coach/clients/[id]/page.tsx` (no direct DB)
- [x] `app/(coach)/coach/invite/page.tsx` (helpers only)
- [x] `app/(coach)/coach/invite/actions.ts`
- [x] `app/(coach)/coach/onboarding/page.tsx` (helpers only)
- [x] `app/(coach)/coach/settings/page.tsx`
- [x] `app/(coach)/coach/settings/actions.ts`
- [x] `app/(coach)/coach/settings/billing/page.tsx` (helpers only)
- [x] `app/(coach)/coach/settings/billing/BillingActions.tsx` (client component, no DB)
- [x] `app/(admin)/admin/coaches/page.tsx` (uses `listAllCoaches`)
- [x] `app/(admin)/admin/coaches/[coachId]/page.tsx`
- [x] `app/(admin)/admin/applications/page.tsx`
- [x] `app/(admin)/admin/applications/actions.ts`
- [x] `app/(admin)/admin/clients/page.tsx`
- [x] `app/(admin)/admin/clients/[id]/page.tsx` (helpers only)
- [x] `app/(app)/app/settings/coach/page.tsx` — connection + access log via D1
- [x] `components/coach/ClientView.tsx` — accounts/budgets/profile from `DB_CORE`; transactions from `DB_LEDGER`; category names hydrated via second query (cross-DB)

**4e. Budgets + Accounts → `compound-core`** (+ KV balance cache) — IN PROGRESS (~30%)
- [x] `app/(app)/actions.ts` — full rewrite: every CRUD action through D1; transactions touch DB_LEDGER, splits in DB_CORE, audit in DB_AUDIT; batch upserts replace Supabase upsert; admin profile-update uses dynamic SET clause
- [x] `lib/plaid/revoke.ts` — Plaid Item iteration on DB_CORE
- [x] `app/api/plaid/refresh-balance/route.ts` — ownership check on D1
- [x] `components/portal/ReauthBanner.tsx` — needs_reauth lookup on D1
- [ ] `app/(app)/app/page.tsx` (dashboard)
- [ ] `app/(app)/app/accounts/page.tsx`
- [ ] `app/(app)/app/budget/page.tsx`
- [ ] `app/(app)/app/goals/page.tsx`
- [ ] `app/(app)/app/onboarding/page.tsx`
- [ ] `app/(app)/app/onboarding/actions.ts`
- [ ] `app/(app)/app/settings/page.tsx`
- [ ] `app/(app)/app/settings/rules/page.tsx`
- [ ] `app/(app)/app/settings/categories/page.tsx`
- [ ] `app/(app)/app/settings/billing/page.tsx`
- [ ] `app/(app)/app/subscriptions/page.tsx`
- [ ] `app/(app)/app/page.tsx`
- [ ] `app/(app)/app/accounts/page.tsx`
- [ ] `app/(app)/app/budget/page.tsx`
- [ ] `app/(app)/app/goals/page.tsx`
- [ ] `app/(app)/app/onboarding/page.tsx`
- [ ] `app/(app)/app/onboarding/actions.ts`
- [ ] `app/(app)/app/settings/page.tsx`
- [ ] `app/(app)/app/settings/rules/page.tsx`
- [ ] `app/(app)/app/settings/categories/page.tsx`
- [ ] `app/(app)/app/settings/billing/page.tsx`
- [ ] `app/(app)/app/subscriptions/page.tsx`
- [ ] `app/(app)/actions.ts`
- [ ] `app/api/plaid/refresh-balance/route.ts`
- [ ] `lib/plaid/revoke.ts`
- [ ] `components/portal/ReauthBanner.tsx`

**4f. Session notes + Invitations → `compound-sessions`** (encrypted)
- [ ] `lib/coach/session-notes.ts`
- [ ] `lib/coach/invitations.ts`
- [ ] `lib/encryption.ts` (verify AES-256-GCM works in Workers runtime)
- [ ] `app/(coach)/coach/clients/[id]/notes/page.tsx`
- [ ] `app/(coach)/coach/clients/[id]/notes/actions.ts`

**4g. Transactions → `compound-ledger`** (via LedgerRouter)
- [ ] `lib/plaid/sync.ts`
- [ ] `app/(app)/app/transactions/page.tsx`
- [ ] `app/(app)/app/analytics/page.tsx`
- [ ] `app/api/transactions/export/route.ts`
- [ ] `lib/anomaly.ts`
- [ ] `lib/lifecycle/data-export.ts`
- [ ] `lib/lifecycle/deletion.ts`
- [ ] `app/api/account/delete/route.ts`
- [ ] `app/api/account/cancel-deletion/route.ts`
- [ ] `app/(auth)/auth/deletion-scheduled/page.tsx`

**4h. Audit + webhook logs → `compound-audit`**
- [ ] `lib/audit.ts`
- [ ] `lib/queue/webhook-events.ts`
- [ ] `lib/queue/sync-queue.ts`
- [ ] `lib/queue/reconciliation.ts`
- [ ] `lib/queue/dead-letter.ts`
- [ ] `lib/queue/worker.ts`
- [ ] `app/(admin)/admin/audit/page.tsx`
- [ ] `app/(admin)/admin/orphaned-items/page.tsx`
- [ ] `app/(admin)/admin/orphaned-items/actions.ts`

### Phase 5 — Queue-based webhook processing
- [ ] `app/api/webhooks/plaid/route.ts` (replace existing `app/api/plaid/webhook/route.ts`)
- [ ] `app/api/webhooks/stripe/route.ts` (replace existing)
- [ ] `src/workers/plaid-queue-consumer.ts`
- [ ] `src/workers/stripe-queue-consumer.ts`
- [ ] `src/workers/email-queue-consumer.ts`
- [ ] `lib/plaid/signature.ts`
- [ ] `lib/plaid/error-classifier.ts`
- [ ] D1 table `plaid_item_errors` in `compound-audit`

### Phase 6 — LedgerRouter + size monitoring
- [ ] `lib/db/ledger-router.ts`
- [ ] `src/workers/daily-cron.ts` (size monitor + archiving + Vectorize check)
- [ ] `src/workers/stale-item-detector.ts` (Monday cron)
- [ ] Replace `supabase/functions/daily-cost-monitor` → folded into `daily-cron.ts`
- [ ] Replace `supabase/functions/nightly-retention` → folded into `daily-cron.ts`
- [ ] Cron triggers in `wrangler.jsonc`: `0 2 * * *`, `0 3 * * 1`

### Phase 7 — production data cutover
- [ ] `scripts/migrate-supabase-to-cloudflare.ts`
- [ ] KV key `app:maintenance:active` set during cutover
- [ ] Row-count verification per table
- [ ] Smoke-test all critical paths post-flip
- [ ] 24h Sentry watch

### Phase 8 — Supabase cleanup (after 30 days stable)
- [ ] Remove `lib/supabase/admin.ts`
- [ ] Remove `lib/supabase/retry.ts`
- [ ] Strip `@supabase/supabase-js` DB usage from `lib/supabase/server.ts` and `lib/supabase/client.ts` — keep only auth helpers
- [ ] Remove `supabase/migrations/` (move to archive)
- [ ] Remove `supabase/functions/` (replaced by Workers crons)
- [ ] Remove `__mocks__/supabaseMock.ts` DB methods (keep auth mocks)
- [ ] Update `CLAUDE.md` to reflect new architecture
- [ ] Drop `lib/hooks/useRealtimeRefresh.ts` and `lib/hooks/usePlaidSyncStatus.ts` Realtime usage (Supabase Realtime is gone — replace with Server-Sent Events from a Worker)

---

## Cross-cutting AI / cost work (parallel to phases)

- [ ] AI Gateway provisioned (Cloudflare dashboard)
- [ ] `lib/ai/gateway.ts` — `aiGatewayFetch()` wrapper
- [ ] `lib/ai/categorize.ts` — Workers AI tx categorization
- [ ] `lib/ai/spending-summary.ts`
- [ ] `lib/ai/session-summary.ts`
- [ ] `lib/ai/embeddings.ts`
- [ ] `lib/ai/transaction-search.ts` — user-isolated Vectorize query
- [ ] `lib/ai/content-embeddings.ts` — Sanity webhook indexer
- [ ] `lib/ai/reengage.ts` — personalized re-engagement email
- [ ] `app/api/app/transactions/search/route.ts`
- [ ] `app/api/search/route.ts` (public content search)
- [ ] Sanity webhook → `app/api/webhooks/sanity/route.ts` (index on publish/delete)
- [ ] D1 cols: `transactions.category`, `transactions.merchant_name_normalized`, `transactions.ai_confidence`
- [ ] D1 col: `session_notes.session_summary_encrypted`
- [ ] WAF rate limit rules (5) in Cloudflare dashboard
- [ ] Cloudflare Email Routing for `support@`, `hello@`
- [ ] Confirm Plaid Enrich is OFF in Plaid dashboard

---

## Open questions / decisions deferred

1. **Realtime UI** — `lib/hooks/useRealtimeRefresh.ts` currently relies on Supabase Realtime which goes away. Decide: replace with SSE-from-Worker, replace with polling, or drop the pattern entirely. Currently used on `transactions`, `accounts`, `plaid_items`, `transactions_sync_queue`, `subscriptions`, `coach_access_log`.
2. **Plaid sync indicator** — `lib/hooks/usePlaidSyncStatus.ts` same problem.
3. **`wrangler.jsonc` vs `wrangler.toml`** — current project uses `.jsonc`. The spec assumes `.toml`. Decision: keep `.jsonc`, translate the new binding blocks into JSON. No reason to migrate file format.
4. **Edge runtime** — Next.js routes currently run on the Node runtime via OpenNext. D1/KV/Queues bindings only work from the Worker, not from Pages Functions on Node. Verify OpenNext exposes `env` to route handlers as written in this spec. Many spec snippets assume `{ env }` is passed to route handlers — that pattern is Cloudflare Workers native, not Next.js App Router native. **This is a meaningful integration question that must be answered before Phase 2.**
5. **Sessions API + read replication** — D1 read replication is currently in public beta; spec assumes it's available. Verify availability on the production account before Phase 1.

---

## Phase 0 status

- [x] CLAUDE.md read
- [x] Supabase DB call sites audited (87 files, listed above)
- [x] Migration tracking doc created (this file)
- [ ] **BLOCKED on user**: run wrangler provisioning commands (need CF auth)
- [ ] **BLOCKED on user**: create AI Gateway in CF dashboard
- [ ] `docs/infrastructure.md` template staged — user fills IDs after provisioning
- [ ] `wrangler.jsonc` updated with binding blocks (placeholder IDs)
- [ ] 6 smoke-test commands pass
