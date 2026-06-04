# Plaid Integration

## Purpose

Plaid connects bank accounts and pulls transaction data. The integration is
deliberately cost-minimized: only the `transactions` product is requested, sync
is **webhook-driven only** (no polling), balances are served from a DB cache, and
broken items are surfaced for manual re-auth rather than auto-revoked.

## Invariants

- **Never call Plaid from a page render or navigation-triggered Server Action.**
  Reads always come from the cached DB. The only on-demand Plaid balance call is
  `POST /api/plaid/refresh-balance` (the accounts-page "Refresh" button),
  rate-limited 5/min/IP.
- **Sync is webhook-driven ONLY.** There is no scheduled transaction polling.
  Sync runs only when a Plaid webhook arrives and is enqueued to the
  `PLAID_QUEUE` Cloudflare Queue; the consumer worker calls `lib/plaid/sync`
  directly.
- **Link requests `transactions` only.** Other products (`auth`, `identity`,
  `investments`, `liabilities`) are deliberately NOT requested — each adds
  per-item cost. To add one, edit `PLAID_PRODUCTS` in `lib/plaid.ts` and prefer
  `additional_consented_products` over `products` so existing Items don't re-link.
- **Access tokens, item IDs, and account masks are encrypted at rest**
  (AES-256-GCM) before storage. Decrypted values are never logged or returned raw.
- **Item ownership is verified before returning data.** Every Plaid item is
  checked against the authenticated user; webhooks validate the
  `Plaid-Verification` signature on every request.
- **Webhook handling is idempotent.** The handler writes to the `webhook_events`
  idempotency table before enqueueing. Duplicate webhooks process once.
- **Balance UI reads the cache, not Plaid.** `accounts.current_balance_cents` +
  `accounts.balance_updated_at` are canonical for any displayed balance.
  Dashboard, accounts, coach view, and admin view all read these columns.
- **Broken items are never auto-revoked.** A user may re-auth later. The nightly
  job only *surfaces* stale-error items; revocation is explicit (cancel/delete/
  admin action).

## Data model

- `plaid_items` — one row per linked institution. `status` ∈ active /
  needs_reauth / disconnected; `cursor` (NULL = first sync), `requires_reauth_at`,
  `last_error`, `last_error_at`. Tokens/item-id encrypted.
- `accounts` — connected accounts; `current_balance_cents`, `balance_updated_at`,
  `plaid_item_id`. Canonical balance source.
- `transactions` (compound-ledger) — synced transactions (24-month hot window;
  see [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md)).
- `recurring_streams` (compound-ledger, migration 0062/0063) — Plaid recurring
  transactions product output.
- `account_holdings` / `plaid_holdings` (0023/0042) — investment holdings (gated).
- `transactions_sync_queue` (D1) — reconciliation-path job tracking, NOT the
  primary webhook path.
- `plaid_orphaned_items` — daily-detected active items belonging to cancelled/
  paused subs.
- KV idempotency / rate-limit keys for refresh-balance.

## Flows

### Link
- Link token created server-side only (`/api/plaid/link-token/create`), for
  authenticated users. Exchange at `/api/plaid/exchange`. Disconnect a single
  item at `/api/plaid/items/[itemId]/disconnect`.

### Sync (`lib/plaid/sync.ts`)
- **First time** (cursor IS NULL) → `/transactions/get` for **24 months** → store
  empty cursor.
- **Every subsequent run** → `/transactions/sync` with the cursor, paginate,
  persist after each page.
- Webhook codes that enqueue: `TRANSACTIONS:SYNC_UPDATES_AVAILABLE` (modern) and
  legacy `INITIAL_UPDATE` / `HISTORICAL_UPDATE` / `DEFAULT_UPDATE`.

### Item health (`ITEM:ERROR` webhook)
- `ITEM_LOGIN_REQUIRED` / `PENDING_EXPIRATION` / `USER_PERMISSION_REVOKED` →
  `status='needs_reauth'`, stamp `requires_reauth_at` + `last_error_at`. The
  `<ReauthBanner>` in `app/(app)/layout.tsx` surfaces a re-auth prompt.
- Other codes → record `last_error`/`last_error_at`, let next sync retry.
- Nightly: `find_stale_error_items('30 days')` surfaces long-broken items for
  manual follow-up (never auto-revoke).

### Revocation (`lib/plaid/revoke.ts` → `revokeAllUserPlaidItems`)
Called from: Stripe `customer.subscription.deleted` and `hardDeleteUser`. Calls
`/item/remove` for every non-disconnected item, flips local status to
`disconnected` regardless of Plaid's response, and audit-logs each attempt with
`metadata.reason`.

## Edge cases & rationale

- **"item not found" dead-letters** come from orphaned Items created by a failed
  initial link, not from account removal. The worker now skips them rather than
  retrying forever.
- **Recurring streams** ($0.15/account) are merged into heuristic bill detection
  via `lib/recurring.ts enrichBillsWithPlaidStreams` — they augment, not replace,
  the heuristics. Webhook: `RECURRING_TRANSACTIONS:DEFAULT_UPDATE/HISTORICAL_UPDATE`
  → `lib/plaid/recurring.ts syncRecurringStreams`.
- **Investments Transactions is NOT wired** (TODO in `lib/plaid/investments.ts`).
  Holdings ($0.18/account) is gated by `PLAID_INVESTMENTS_ENABLED` via
  `additional_consented_products`.

## Cost model (Plaid 2026 — per CONNECTED ACCOUNT, not per item)

| Product | Rate | Enabled |
|---|---|---|
| Transactions | $0.30 / account / mo | ✅ |
| Recurring Transactions | $0.15 / account / mo | ✅ |
| Transactions Refresh | $0.12 / successful call | ✅ (refresh-balance) |
| Investments Holdings | $0.18 / account / mo | ✅ (flag-gated) |
| Investments Transactions | $0.35 / account / mo | ❌ TODO |
| Enrich | $2.00 / 1,000 calls | ✅ (drain ≤250/day) |

- `PLAID_COST_PER_ACCOUNT` defaults to `0.30`; legacy `PLAID_COST_PER_ITEM` read
  as fallback. `/admin` computes active items, active accounts, needs-reauth,
  estimated monthly cost, and cost per paying user from these columns.

## Implemented by

- `lib/plaid.ts` — `PLAID_PRODUCTS`, Link config
- `lib/plaid/sync.ts` — sync flavours; `lib/plaid/recurring.ts` — recurring
- `lib/plaid/revoke.ts` — `revokeAllUserPlaidItems`
- `lib/plaid/investments.ts` — holdings (gated) + investments-txn TODO
- `app/api/plaid/*` — link-token, exchange, webhook, refresh-balance, disconnect,
  recurring/sync
- `src/workers/queue-consumer.ts` — drains `PLAID_QUEUE`
- `app/(app)/layout.tsx` — `<ReauthBanner>`
- `app/(admin)/admin/orphaned-items` — manual revoke UI

## Tests

- `__tests__/` Plaid sync/webhook/revoke suites (jest)
