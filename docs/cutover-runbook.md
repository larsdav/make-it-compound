# Compound — Supabase → Cloudflare cutover runbook

Last updated: 2026-05-19

This is the production cutover plan. Follow in order. Each step is reversible
up to step 8.

---

## Pre-cutover prerequisites (one-time)

- [ ] All Phase 0–6 code merged (every Supabase DB call now goes to D1)
- [ ] Local `npm run preview` boots and serves `/api/health`, `/admin`, `/app`
- [ ] D1 read replication enabled on all 4 databases (CF dashboard → D1 → Settings)
- [ ] AI Gateway `compound-ai-gateway` created with Semantic Caching enabled
- [ ] WAF rate-limit rules 1–5 configured (see `docs/infrastructure.md`)
- [ ] Cloudflare Email Routing for `support@` and `hello@` configured
- [ ] All secrets set on **both** workers (see "Secrets" below)

## Secrets

Both `make-it-compound` (main) and `make-it-compound-consumer` (queue +
cron) need the same secret set. Set per-worker:

```bash
# Main app
npx wrangler secret put SUPABASE_JWT_SECRET
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put DATA_ENCRYPTION_KEY
npx wrangler secret put HEALTH_CHECK_SECRET
npx wrangler secret put PLAID_CLIENT_ID
npx wrangler secret put PLAID_SECRET
npx wrangler secret put PLAID_WEBHOOK_SECRET
npx wrangler secret put STRIPE_SECRET_KEY
npx wrangler secret put STRIPE_WEBHOOK_SECRET
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put STRIPE_MONTHLY_PRICE_ID         # … etc per .env.local

# Consumer
npx wrangler secret put DATA_ENCRYPTION_KEY        --config wrangler.consumer.jsonc
npx wrangler secret put RESEND_API_KEY              --config wrangler.consumer.jsonc
npx wrangler secret put PLAID_CLIENT_ID             --config wrangler.consumer.jsonc
npx wrangler secret put PLAID_SECRET                --config wrangler.consumer.jsonc
npx wrangler secret put PLAID_WEBHOOK_SECRET        --config wrangler.consumer.jsonc
npx wrangler secret put STRIPE_SECRET_KEY           --config wrangler.consumer.jsonc
npx wrangler secret put STRIPE_WEBHOOK_SECRET       --config wrangler.consumer.jsonc
npx wrangler secret put CLOUDFLARE_API_TOKEN        --config wrangler.consumer.jsonc
npx wrangler secret put ADMIN_ALERT_EMAIL           --config wrangler.consumer.jsonc
```

---

## Cutover sequence

### 1. Maintenance mode ON

```bash
npx wrangler kv key put --binding=KV_CACHE --remote --preview false \
  "app:maintenance:active" "true"
```

The middleware's gate check picks this up within seconds; users see a 503
maintenance page on protected routes.

### 2. Pause Stripe + Plaid webhooks (optional, recommended)

- **Stripe**: dashboard → Developers → Webhooks → disable the endpoint. The
  consumer's idempotency on `(source, payload_hash)` makes this safe but
  pausing eliminates noise during the cut.
- **Plaid**: in Plaid dashboard, temporarily change the webhook URL to a
  rejecting endpoint, OR rely on idempotency.

### 3. Data export from Supabase

```bash
export SUPABASE_DB_URL="postgres://…direct connection string from Supabase dashboard…"
npx tsx scripts/migrate-supabase-to-cloudflare.ts
```

This writes `migrations-out/<dbname>-<table>.sql` for every table. Verify the
row counts printed at the end against `psql` counts on the source DB.

### 4. Load into D1

```bash
for db in core ledger audit sessions; do
  for f in migrations-out/${db}-*.sql; do
    npx wrangler d1 execute compound-${db} --remote --file="$f" || {
      echo "FAILED: $f"; break 2
    }
  done
done
```

Each file uses `INSERT OR REPLACE` so a partial run is safe to re-do.

### 5. Verify row counts

```bash
for db in core ledger audit sessions; do
  npx wrangler d1 execute compound-${db} --remote --command="
    SELECT name, (SELECT COUNT(*) FROM \"\" || name) AS rows
    FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
  " 2>&1 | grep -A1 "rows"
done
```

Compare each table's count against the `migrate-supabase-to-cloudflare`
output. Investigate any drift before continuing.

### 6. Deploy consumer worker

```bash
npm run consumer:deploy
```

Verify in the CF dashboard:
- Workers → `make-it-compound-consumer` → Triggers shows both cron lines
- The consumer is registered as the consumer for all three queues

### 7. Deploy main app

```bash
npm run deploy
```

This brings the Next.js app live against D1. Smoke test these critical paths
in the next 5 minutes:

- [ ] `/api/health` returns 200 (with `x-health-token` header)
- [ ] Login flow: magic link → MFA → dashboard
- [ ] Create a manual transaction
- [ ] Trigger a Stripe webhook test from the dashboard
- [ ] Hit `/admin` and verify metrics render

### 8. Maintenance mode OFF

```bash
npx wrangler kv key delete --binding=KV_CACHE --remote --preview false \
  "app:maintenance:active"
```

### 9. Re-enable webhooks

Reverse step 2 (Stripe webhook endpoint enabled, Plaid webhook URL restored).

---

## Post-cutover monitoring (first 48 hours)

- [ ] Sentry errors stay flat or improve
- [ ] Plaid sync indicator on dashboard shows recent activity
- [ ] At least one Stripe webhook processed successfully
- [ ] Cron observability: `make-it-compound-consumer` logs show daily/Monday firings
- [ ] D1 read replication healthy in CF dashboard

## Phase 8 cleanup (after 30 days stable)

Once production has been stable for 30 days:

```bash
# 1. Drop bridge tables — no longer needed once consumer is the source of truth.
npx wrangler d1 execute compound-core --remote --command="
  DROP TABLE IF EXISTS transactions_sync_queue;
  DROP TABLE IF EXISTS failed_webhooks;
"

# 2. Remove the legacy cron-style /api/jobs/process route.

# 3. Remove the Supabase DB usage that's left behind:
#    • Delete supabase/migrations/ (move to archive folder)
#    • Delete supabase/functions/ (replaced by Workers crons)
#    • Strip DB methods from __mocks__/supabaseMock.ts (keep auth mocks)
#    • lib/supabase/admin.ts and lib/supabase/retry.ts: trim to auth-only
#      helpers (auth.admin.{getUserById, listUsers, signOut, deleteUser, inviteUserByEmail})

# 4. Update CLAUDE.md:
#    • Replace "Supabase (PostgreSQL)" with "Cloudflare D1"
#    • Replace "Supabase Realtime" notes — Realtime is GONE (Phase 8 removes the hooks)
#    • Document the multi-worker layout (main + consumer)
#    • Document the bridge-tables-removed state

# 5. Delete lib/hooks/useRealtimeRefresh.ts and lib/hooks/usePlaidSyncStatus.ts.
#    Replace consumers with 5-second polling OR drop the live-refresh feature.

# 6. Delete src/db/schema files (committed to git history; live schema is now
#    the source of truth).
```

## Rollback plan

If cutover fails between steps 6–8:
- Set maintenance mode back ON (step 1 command)
- `npm run deploy` of the prior commit (the last working Supabase-DB build)
- Investigate offline; the D1 data persists and can be re-imported

If cutover fails between steps 1–5: no action needed; users still see
maintenance mode. Take the time you need to debug.
