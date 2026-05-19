# Compound — Cloudflare Infrastructure Registry

Last updated: 2026-05-19 (Phase 0 provisioning complete)
Cloudflare Account: `Dlarsen@autoinsync.com's Account` — `64aa1ee0afc40580ee580b68139fd0ed`
Managed via: Wrangler CLI (no Terraform)

This file is the manual equivalent of Terraform state. Keep it in sync with
production. Every `wrangler create` command should be followed by a commit
that updates this file.

---

## Provisioning checklist (Phase 0)

Run these commands in order. After each one, copy the returned ID into the
matching row below and into `wrangler.jsonc`.

```bash
# D1 Databases
wrangler d1 create compound-core
wrangler d1 create compound-ledger
wrangler d1 create compound-audit
wrangler d1 create compound-sessions

# KV (production + preview)
wrangler kv namespace create compound-cache
wrangler kv namespace create compound-cache --preview

# Queues
wrangler queues create compound-plaid-queue
wrangler queues create compound-stripe-queue
wrangler queues create compound-email-queue

# R2 (compound-files; the existing make-it-compound-opennext-cache bucket stays)
wrangler r2 bucket create compound-files

# Vectorize
wrangler vectorize create compound-embeddings --dimensions=768 --metric=cosine

# AI Gateway — Cloudflare dashboard only:
#   AI > AI Gateway > Create Gateway > name: compound-ai-gateway
#   Then enable Semantic Caching in Settings.

# Secrets
wrangler secret put ENCRYPTION_KEY            # reuse existing 32-byte hex
wrangler secret put HEALTH_CHECK_SECRET       # reuse existing
wrangler secret put CF_API_TOKEN              # new — D1 read perms for size monitor cron
wrangler secret put RESEND_API_KEY            # already in CF Pages, copy to Worker secrets
```

Smoke test — all six must succeed:

```bash
wrangler d1 execute compound-core     --remote --command="SELECT 1"
wrangler d1 execute compound-ledger   --remote --command="SELECT 1"
wrangler d1 execute compound-audit    --remote --command="SELECT 1"
wrangler d1 execute compound-sessions --remote --command="SELECT 1"
wrangler kv key put --binding=KV_CACHE "health:check" "ok"
wrangler kv key get --binding=KV_CACHE "health:check"
```

---

## D1 Databases

| Name | Binding | Database ID | Purpose | Created |
|---|---|---|---|---|
| compound-core | `DB_CORE` | `ff53caaa-1e44-4d3e-80e4-e2d05b28b64b` | users, subscriptions, coach data, budgets, accounts, plaid_items | 2026-05-19 |
| compound-ledger | `DB_LEDGER` | `9de7edc2-1172-496d-92ea-0cffe3f0071a` | transactions (current shard) | 2026-05-19 |
| compound-audit | `DB_AUDIT` | `6926b394-02c0-4299-90e0-b954e3028b55` | audit_logs, webhook_events, plaid_item_errors | 2026-05-19 |
| compound-sessions | `DB_SESSIONS` | `0d0d491a-32d6-4357-841d-ef1d39067c6b` | session_notes, client_invitations, coach_access_log | 2026-05-19 |

Read replication: enable in the CF dashboard for **each** database **after**
the schema is applied. See `docs/cloudflare-migration.md` Phase 1 sequence.

## KV Namespaces

| Name | Binding | Namespace ID | Preview ID | Purpose | Created |
|---|---|---|---|---|---|
| compound-cache | `KV_CACHE` | `e6226dc1b7db4a2598157d118eb2fde8` | `3c2c6ab0b8ea41198f6afe61b59ba33a` | Feature flags, balance cache, JWKS, Plaid cursor, ledger registry, AI summary cache | 2026-05-19 |

## Queues

| Name | Binding | Purpose | Max Batch | Timeout | Created |
|---|---|---|---|---|---|
| compound-plaid-queue | `PLAID_QUEUE` | Async Plaid webhook processing | 10 | 5s | 2026-05-19 |
| compound-stripe-queue | `STRIPE_QUEUE` | Async Stripe webhook processing | 10 | 5s | 2026-05-19 |
| compound-email-queue | `EMAIL_QUEUE` | Re-engagement + transactional emails | 25 | 10s | 2026-05-19 |

## R2 Buckets

| Name | Binding | Purpose | Created |
|---|---|---|---|
| make-it-compound-opennext-cache | `NEXT_INC_CACHE_R2_BUCKET` | OpenNext incremental cache (existing) | (pre-existing) |
| compound-files | `R2` | File storage, report exports, audit archives | 2026-05-19 |

## Vectorize Indexes

| Name | Binding | Dimensions | Metric | Purpose | Created |
|---|---|---|---|---|---|
| compound-embeddings | `VECTORIZE` | 768 | cosine | Transaction embeddings, Sanity content embeddings | 2026-05-19 |

## AI Gateway

| Gateway Name | URL | Semantic Caching | Created |
|---|---|---|---|
| compound-ai-gateway | `https://gateway.ai.cloudflare.com/v1/<account-id>/compound-ai-gateway` | enabled | _PENDING_ |

## Workers AI

Bound via `[ai]` block in `wrangler.jsonc` — binding `AI`. No separate
resource. Models used: `@cf/mistral/mistral-7b-instruct-v0.1`,
`@cf/baai/bge-base-en-v1.5`.

## Workers Secrets

| Secret Name | Purpose | Last Rotated |
|---|---|---|
| `ENCRYPTION_KEY` | AES-256-GCM field encryption for Plaid tokens + session notes | _PENDING_ |
| `HEALTH_CHECK_SECRET` | `x-health-token` header validation | _PENDING_ |
| `CF_API_TOKEN` | D1 size lookup in daily cron | _PENDING_ |
| `RESEND_API_KEY` | Alert emails from cron workers | _PENDING_ |
| `PLAID_WEBHOOK_SECRET` | (existing) | (pre-existing) |
| `STRIPE_WEBHOOK_SECRET` | (existing) | (pre-existing) |
| `SUPABASE_SERVICE_ROLE_KEY` | (existing — retained during migration; remove in Phase 8) | (pre-existing) |

## Ledger Shard History

| Shard Name | Database ID | Date Range | Status |
|---|---|---|---|
| compound-ledger | `9de7edc2-1172-496d-92ea-0cffe3f0071a` | 2026-05-19 → present | current |

New rows added here automatically by the LedgerRouter cron when a new shard
is provisioned. Procedure documented in `docs/cloudflare-migration.md`.

## Cron Triggers

| Schedule | Worker | Purpose |
|---|---|---|
| `0 2 * * *` | `daily-cron` | D1 size monitor + audit archive + Vectorize quota |
| `0 3 * * 1` | `daily-cron` (Monday branch) | Stale Plaid Item detector |

## WAF Rate Limit Rules (Cloudflare Dashboard — Security > WAF)

| # | Path | Limit | Scope |
|---|---|---|---|
| 1 | `/api/webhooks/*` | 100/min | per IP |
| 2 | `/api/auth/*` | 10/min | per IP |
| 3 | `/coaches/apply` | 5/hour | per IP |
| 4 | `/api/app/*` | 300/min | per authenticated user |
| 5 | `/api/admin/*` | 30/min | per IP |

---

## Notes

- Terraform is intentionally not used at this stage. Re-evaluate when team
  size > 1 or infra complexity meaningfully grows.
- To add a new ledger shard manually:
  1. `wrangler d1 create compound-ledger-<n>`
  2. Add binding `DB_LEDGER_<n>` to `wrangler.jsonc`
  3. Apply schema with `wrangler d1 execute ... --file=src/db/schema/ledger.sql`
  4. Update KV registry key `ledger:db:registry`
  5. Add row to Ledger Shard History above
  6. Commit `infra: provision compound-ledger-<n>`
- All secrets via `wrangler secret put`. Never commit secret values.
- Preview KV namespace ID is used automatically by wrangler for
  `wrangler dev` local development.
