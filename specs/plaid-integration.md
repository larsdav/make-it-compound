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
- **Webhook handling is idempotent — and status-aware (2026-07-01).** The
  handler writes to the `webhook_events` idempotency table before enqueueing.
  A redelivery whose prior row is `processed`/`processing` (or has no readable
  status) short-circuits as a duplicate; one stuck at `failed`/`received` (a
  prior attempt died before enqueueing, or the consumer's handler threw)
  RE-ENQUEUES against the existing row so a transient failure is never
  permanent (safe — sync is cursor-idempotent, double triggers coalesce);
  `dead_letter` is acked with a distinct Sentry alert instead of reprocessing
  forever. Mirrors the Paddle webhook's BILL-2 fix.
  **The primary queue consumer advances the row's status in place
  (2026-07-08):** the webhook route threads the `webhook_events` id into every
  `PLAID_QUEUE` message, and the hot-path consumer
  (`src/workers/queue-consumer.ts`) marks it `processing` → `processed` (or
  `failed`) as it syncs — mirroring the reconciliation-path
  [lib/queue/worker.ts](../lib/queue/worker.ts). Before this the primary path
  left the row `received` forever, so the every-30-min reconcile cron
  (`reenqueueStuckEvents`) re-enqueued EVERY already-synced webhook for a
  redundant second sync (older in-flight messages without the id skip the
  marking, same as before).
  **Every webhook code that does NOT reach `PLAID_QUEUE` resolves its own
  event in the route (2026-07-27).** The 2026-07-08 fix above only covered
  codes that get queued; the rest — `TRANSACTIONS_REMOVED` (removals ride
  `/sync`'s `removed[]`), `RECURRING_TRANSACTIONS_UPDATE`,
  `INVESTMENTS_TRANSACTIONS`, every `ITEM` code (handled inline),
  `NEW_ACCOUNTS_AVAILABLE`, `WEBHOOK_UPDATE_ACKNOWLEDGED`, any unrecognised
  type, and a null `item_id` — are TERMINAL in the handler and had nobody
  downstream to advance them, so they too sat at `received` and reconciliation
  turned each one into a full `/transactions/sync` nothing asked for (in prod:
  153 `TRANSACTIONS_REMOVED` + 42 `RECURRING_TRANSACTIONS_UPDATE` + 9
  `INVESTMENTS_TRANSACTIONS` redundant syncs between 2026-05-29 and 07-27,
  each firing 30–50 min after the webhook landed — and a full 24-month
  `/transactions/get` re-pull, plus Enrich cost, for any Item without a
  cursor). The route now marks them `processed` after the switch. The flag
  that gates this is set BEFORE the `PLAID_QUEUE.send`, not on its success, so
  an attempted-but-FAILED send still leaves the row `received` — that failure
  is precisely what the reconciliation backstop exists for. Adding a new
  webhook branch means either queueing it or letting it fall through to the
  terminal resolve; never leave a third path.
- **Balance UI reads the cache, not Plaid.** `accounts.current_balance_cents` +
  `accounts.balance_updated_at` are canonical for any displayed balance.
  Dashboard, accounts, coach view, and admin view all read these columns.
- **A null Plaid `current` preserves the last-known-good balance, never 0
  (2026-07-08).** Plaid documents `balances.current` as nullable (some
  brokerage/liability rows in the `accounts[]` snapshot). Because
  `current_balance_cents` is canonical for every displayed balance AND net
  worth, `applyAccountBalances` ([lib/plaid/sync.ts](../lib/plaid/sync.ts))
  OMITS the column from the UPDATE when Plaid returns a null `current`
  (refreshing only `available_balance_cents` + the sync timestamps) instead of
  clobbering the stored value with 0 — so a nullable-current account no longer
  flips to $0 and drags net worth down. The `/api/plaid/exchange` re-link
  **repoint** path applies the same rule (omits `current_balance_cents` when
  `balances.current` is null, keeping the repointed row's last-known-good);
  only a brand-new account row seeds 0 (the column is `NOT NULL`) until the
  first sync reports a value.
- **Broken items are never auto-revoked.** A user may re-auth later. The nightly
  job only *surfaces* stale-error items; revocation is explicit (cancel/delete/
  admin action).

## Data model

- `plaid_items` — one row per linked institution. `status` ∈ active /
  needs_reauth / disconnected; `cursor` (NULL = first sync), `requires_reauth_at`,
  `last_error`, `last_error_at`. Tokens/item-id encrypted.
  **`transactions_update_status` (migration 0142, 2026-07-21)** — Plaid's
  top-level `/transactions/sync` field, `'INITIAL_UPDATE_COMPLETE'` while the
  historical backfill is still running behind the already-visible recent
  window, then `'HISTORICAL_UPDATE_COMPLETE'`. Only `incrementalSync`/
  `syncOnePage`'s incremental branch ever populate it — the legacy
  `/transactions/get` call `initialSync`/`syncOnePage`'s initial branch use
  for the first 24-month backfill doesn't return this field at all. NULL
  (pre-migration row, or an item mid-first-incremental-page) is never treated
  as "importing" — only the explicit non-final status is. Surfaced as an
  "Importing transaction history…" line on `/app/accounts` (institution
  grouping only) and as `accounts[].importingHistory` on
  `GET /api/mobile/dashboard` (orthogonal to `health` — an importing item is
  still perfectly healthy, just not done yet).
- `accounts` — connected accounts; `current_balance_cents`, `balance_updated_at`,
  `plaid_item_id`. Canonical balance source.
- `transactions` (compound-ledger) — synced transactions (24-month hot window;
  see [data-lifecycle-and-retention.md](data-lifecycle-and-retention.md)).
  **Enrichment (migration 0140):** `location_city`/`location_region`/
  `location_country`/`location_lat`/`location_lon`, `payment_channel`
  (`in store`/`online`/`other`), `txn_datetime`/`authorized_datetime`,
  `pfc_primary`/`pfc_detailed`/`pfc_confidence` (Plaid's own classifier +
  its confidence — persisted for the LAZY budget-method bucket mapper, since
  sync time has already passed by the time that runs), and one
  `enrichment_data` JSON blob (full `counterparties[]`, `location.address`/
  `postal_code`/`store_number`, the PFC icon url, `transaction_type`/`code`,
  `website`) — queryable fields get columns, everything else lives in the
  blob so a future Plaid enrichment field never needs its own migration.
  The blob's shape is the shared `EnrichmentBlob` type
  ([lib/plaid/enrichment-blob.ts](../lib/plaid/enrichment-blob.ts)) — one
  interface for writer + readers. `merchant_entity_id`/
  `counterparty_entity_id` stamp Enrich-cache-first with the payload's free
  entity ids as fallback (2026-07-22, `payloadEntityIds` — see the cost
  section note).
  All of this rides the base Transactions product already reported above —
  confirmed against the Plaid SDK types that `counterparties` is on the
  base `Transaction` object, NOT gated behind the separately-billed
  `/transactions/enrich` call (`lib/plaid/enrich.ts`, used for a different
  purpose — backfilling manually-added/legacy transactions). No new Plaid
  billing from any of this.
- `recurring_streams` (compound-ledger, migration 0062/0063/0140) — Plaid recurring
  transactions product output. 0140 adds `pfc_confidence`, `is_user_modified`
  (Plaid's `is_user_modified` — not consulted by any cancellation heuristic
  yet), and `last_user_modified_at` (wires up `last_user_modified_datetime`,
  which was declared in the sync code's type since before 0140 but never
  actually read — a dead field until now).
- `account_holdings` / `plaid_holdings` (0023/0042) — investment holdings (gated).
- `transactions_sync_queue` (D1) — reconciliation-path job tracking, NOT the
  primary webhook path.
- `plaid_orphaned_items` — daily-detected active items belonging to cancelled/
  paused subs.
- KV idempotency / rate-limit keys for refresh-balance.

## Flows

### Link
- Link token created server-side only (`/api/plaid/link-token/create`), for
  authenticated users. Three modes: `create` (new bank), `reauth` (reconnect a
  needs-reauth Item), `manage` (update mode + `account_selection_enabled` —
  Account Select). Exchange at `/api/plaid/exchange`. Disconnect a single
  item at `/api/plaid/items/[itemId]/disconnect`.

### Remove a single account (Account Select, manage mode)
- **Plaid has NO server-side "remove one account" call.** `/item/remove` is
  all-or-nothing. The only way to drop one account from a multi-account Item is
  to relaunch Link in **update mode with `account_selection_enabled`** so the
  user deselects accounts in Plaid's own UI. Plaid then stops syncing AND
  billing for the deselected accounts.
- After Link closes, the client POSTs
  `/api/plaid/items/[itemId]/reconcile-accounts`. It calls `/accounts/get`,
  diffs the surviving `account_id`s against our still-linked rows for the Item,
  and for each removed account **detaches it to a frozen manual account**
  (`is_manual=1`, `plaid_account_id`/`plaid_item_id` NULL) — history + last-known
  balance retained, sync stops. The response lists the detached accounts + each
  one's transaction count.
- The client then offers a choice: **keep** the transactions (account lives on
  as a manual account) or **delete** them (delete the now-manual account, which
  also clears its ledger transactions). Re-adding the account later via Account
  Select re-points the existing row (by `institution_id`+`mask`) and resets
  `is_manual=0` (exchange route).
- **Account deletion clears ledger transactions.** `accounts` (core) and
  `transactions` (ledger) are in different D1 DBs and cross-DB FKs are NOT
  enforced — deleting an account row does not cascade. Both the `deleteAccount`
  Server Action and the `DELETE /api/accounts/[id]` mirror explicitly call
  `dbDeleteAccountTransactions` against the user's ledger session.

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
- Weekly (Mondays): `runStaleItemDetector` (`src/workers/cron/stale-items.ts`)
  surfaces items belonging to inactive users (>60 days since `last_active_at`)
  into `plaid_orphaned_items` for manual follow-up (never auto-revoke).

### Disconnect (whole Item, user-initiated)
- `POST /api/plaid/items/[itemId]/disconnect` calls `/item/remove`, flips the
  item to `disconnected`, and **retains all accounts + transactions** by default
  (only future syncing stops).
- **`disconnected` is TERMINAL — no path may revive it (2026-06-22 fix).** Plaid
  keeps delivering already-queued webhooks for minutes after `/item/remove` (or
  indefinitely if removal failed/returned ITEM_NOT_FOUND), and the accounts page
  hides accounts only for `disconnected` items. So every status writer guards
  against resurrection: all sync entry points (`initialSync` / `incrementalSync`
  / `syncOnePage` in [lib/plaid/sync.ts](../lib/plaid/sync.ts)) early-out to a
  no-op when `loadItem` returns a `disconnected` row (no re-ingest of removed
  transactions, no status flip); the sibling-product sync entry points do the
  same — `syncRecurringStreams`
  ([lib/plaid/recurring.ts](../lib/plaid/recurring.ts)) and
  `syncInvestmentHoldings` ([lib/plaid/investments.ts](../lib/plaid/investments.ts),
  2026-07-08) both pin `AND status != 'disconnected'` on their item-load SELECT
  AND their `last_synced_at` UPDATE, so a HOLDINGS/RECURRING webhook still in
  Plaid's queue can't revive a removed Item. AND every
  `status='active'`/`'needs_reauth'`
  write — the four sync completers (incl. `finalizeSync`, which runs with no
  item-load), `markNeedsReauth`, and the webhook's `handleItemError` /
  `flagItemNeedsReauth` — carries `AND status != 'disconnected'`. Reconnecting a
  bank is always a fresh re-link (new `item_id`), never a revive of the
  disconnected row. Symptom this prevented: a disconnect that "didn't stick" —
  the next Plaid sync flipped the item back to `active` and its accounts
  reappeared. The response returns the item's `accounts`
  (id, name, mask, `transactionCount`) so the client can offer an explicit
  "also delete the transaction history?" prompt. **Delete** = `deleteAccount`
  per account (removes the account row AND its ledger transactions); **Keep** =
  the default retain-as-history behavior. Mirrors the per-account
  reconcile prompt; both reuse the same popup in `AccountsManager`.
- **Recurring streams ARE dropped on disconnect** (unlike transactions, which
  are kept as history). A removed Item's `recurring_streams` are orphaned —
  Plaid will never refresh or TOMBSTONE them — so leaving them surfaces ghost
  subscriptions/bills, and a later re-link of the same bank would double every
  bill (the dead streams + the new Item's fresh streams both render via
  `enrichBillsWithPlaidStreams`). Disconnect calls
  `deleteRecurringStreamsForAccounts` ([lib/plaid/recurring.ts](../lib/plaid/recurring.ts))
  for the Item's accounts and busts the recurring caches. The re-link **repoint**
  path in `/api/plaid/exchange` does the same for the accounts it repoints, so a
  re-add catches stale streams left by ANY removal path (Plaid-side, revoke),
  not only our disconnect route.
- **Re-link revokes any Item the repoint fully vacated (zombie-Item leak fix,
  2026-06-22).** Re-linking the same bank mints a NEW `item_id`; the matching
  account rows move onto the new Item by mask, leaving the prior Item(s) with
  zero accounts but `status='active'` and a live access token — a Plaid Item we
  still get billed for (per connected account) that keeps firing webhooks which
  can only dead-letter. After the repoint batch, `/api/plaid/exchange` collects
  the prior `plaid_item_id`s, checks which now own **zero** accounts, and revokes
  exactly those via `revokePlaidItemsByInternalIds(userId, ids, "relink_superseded")`
  ([lib/plaid/revoke.ts](../lib/plaid/revoke.ts)) — never an Item that still owns
  accounts (a partial-overlap re-link). Best-effort: a revoke failure leaves the
  husk for the admin orphaned-items sweep; it never blocks the link. Before this
  fix a user who retried Link N times accumulated N−1 zombie Items (the admin
  active-Item count diverged from the accounts the user actually saw).
- **Re-link/duplicate ingest dedup is id-first, then tuple (2026-07-08;
  pending_transaction_id promoted to authoritative 2026-07-21).**
  `upsertTransactions` ([lib/plaid/sync.ts](../lib/plaid/sync.ts)) dedups a
  batch against existing rows via the pure, separately-tested
  `resolveTransactionDedup` (`__tests__/lib/plaid/dedup-decision.test.ts`), in
  this precedence order:
  1. **Known `plaid_transaction_id` → always the `INSERT … ON CONFLICT`
     upsert path**, even when the row's (date|amount|merchant) tuple drifted —
     Plaid moves `date` when `authorized_date` lands late and fills
     `merchant_name` after enrichment catches up on a fresh Item. This check
     MUST run before the tuple lookup: without it a re-delivered id can
     tuple-match an unrelated stale pending row and queue a promotion that
     adopts an id another row already holds → `UNIQUE constraint failed:
     transactions.plaid_transaction_id`, which fails the whole D1 batch and
     wedges the Item's sync permanently (the 2026-07-08 founder re-link
     incident).
  2. **Plaid's own `pending_transaction_id` resolves to a row we still hold
     pending → promotion, the authoritative signal.** Resolved via a
     SEPARATE, UNWINDOWED `plaid_transaction_id IN (...)` query (not the
     [minDate, maxDate]-bounded existing-row fetch step 4 below reuses) —
     a pending charge can take days or weeks to post, so its stored `date`
     may fall well outside the current batch's window. Unlike the tuple
     match, this isn't fooled by an amount/merchant drift between the
     pending and posted versions (a restaurant tip finalizing the charge is
     the canonical case) — closing the "known limitation" this section used
     to document for exactly that scenario. The promotion UPDATE refreshes
     `amount_cents`/`date`/`name`/`merchant_name` from the posted version (a
     no-op for the tuple-matched path below, since its match criteria already
     requires those to be identical).
  3. A household sibling already holds this exact tuple → skip (joint-account
     double-count guard; the row isn't ours to update).
  4. Tuple match (date|amount|merchant) against our OWN existing rows,
     windowed by the current batch's date range: **pending** → promotion
     (same refresh as above); **posted** → re-link duplicate, skipped.
  Promotions from either signal are verified against a direct id-existence
  query before applying (the window fetch can miss a row whose date moved
  across the window edge); colliding promotions are dropped with a
  `pending_promotion_id_collision_skipped` warn — a promotion must never
  violate the `plaid_transaction_id` UNIQUE index.
  Remaining known limitation: a re-linked Item's backfill row that arrives
  with BOTH a shifted date/merchant AND no `pending_transaction_id` (Plaid
  doesn't always populate it) still slips past step 4 and duplicates
  history. Cleanup of such rows is a manual/admin operation.
  - **Sibling case fixed 2026-07-10: `deleteTransactions` had the same wedge
    shape.** [lib/plaid/sync.ts](../lib/plaid/sync.ts)'s `deleteTransactions`
    bound `data.removed` unchunked into `IN (...)` on BOTH its SELECT and its
    DELETE — a `/transactions/sync` page reporting more than ~99 removed ids
    (large statement-import cleanups, dedup sweeps) threw `too many SQL
    variables`, and because the sync cursor had already advanced past that
    page, every retry re-fetched the identical page and wedged the Item's
    sync permanently, exactly like the pending-promotion case above. Now
    chunked at 80, matching the rest of `lib/plaid/sync.ts`.
  - **Workers-AI categorization skips already-categorized redeliveries
    (2026-07-16).** The transactions `INSERT … ON CONFLICT` clause never
    overwrites a set `category_id` (`COALESCE(transactions.category_id,
    excluded.category_id)` — "once categorized, never overwrite on resync").
    Since Plaid resends rows in `modified` liberally, `upsertTransactions`
    now fetches the existing-row lookup (used for the id/tuple dedup above)
    **before** running the categorization pipeline, and skips the
    `categorizePlaidTransactions` Workers-AI call for any incoming id whose
    existing row already has a `category_id` — that AI result would be
    discarded on write anyway. An existing row that's still uncategorized
    (`category_id IS NULL`) still goes to AI, since the COALESCE is meant to
    backfill it; a brand-new id (no existing row) is unaffected. Rule/PFC/
    system-category passes are unchanged — they're free and still run for
    every row. Caveat: the existing-row lookup is windowed by the batch's
    min/max date, so a redelivered row whose date drifted outside that
    window on this particular sync is still (harmlessly) re-categorized.
    Pure skip-decision extracted as `buildAlreadyCategorizedPlaidIds` /
    `needsAiCategorization` in `lib/plaid/sync.ts`.
  - **Zero-account zombie sweep (2026-06-24).** If that best-effort revoke
    fails, the husk would previously go unmonitored for an ACTIVE, subscribed
    owner (the stale-items + orphan detectors only gate on inactive/cancelled
    users). `detectZeroAccountItems` in [cost-alerts.ts](../src/workers/cron/cost-alerts.ts)
    now closes the gap: a subscription-agnostic daily sweep for `status='active'`
    Items with `NOT EXISTS` accounts, filing each into `plaid_orphaned_items`
    (status `'zero_accounts'`) for the admin revoke UI and alerting on new ones.

### Revocation (`lib/plaid/revoke.ts` → `revokeAllUserPlaidItems`)
Called from: the billing webhook's `subscription_deleted` handler (inline fast
path), `hardDeleteUser`, and the **entitlement reaper** (backstop). Calls
`/item/remove` for every non-disconnected item, flips local status to
`disconnected` regardless of Plaid's response, and audit-logs each attempt with
`metadata.reason`.

### Entitlement reaper (`lib/billing/entitlement-reaper.ts`)
The inline `subscription_deleted` revoke misses the states that never
reach `deleted`: `past_due`/`unpaid`/`paused` sitting in dunning, expired
bootstrapped trials, and missed-webhook cancellations — during which Plaid
keeps billing per connected account. A **daily** sweep (`POST
/api/jobs/reap-entitlements`, bearer `JOBS_TRIGGER_SECRET`, triggered by the
consumer's 09:00 cron over the `MAIN_APP` binding — it runs on the MAIN worker
because `revokeAllUserPlaidItems` needs `getEnvAsync`) revokes items for
entitlement-lapsed users.
- **Timing:** `subscriptions.entitlement_lost_at` (migration 0103) — set ONCE
  on the webhook transition into a non-granting status (COALESCE so dunning
  `subscription.updated` events don't reset the clock), cleared on recovery.
  Expired trials still `trialing` have a NULL stamp; their lapse derives from
  `trial_ends_at`. Once the trial-emails cron flips a card-free trial to
  `cancelled` it stamps `entitlement_lost_at = trial_ends_at` (2026-07-22, both
  the day-7 flip and `sweepExpiredCardFreeTrials`) — a cancelled row with a
  NULL stamp matches neither pre-filter branch and would never be reaped
  (migration 0146 backfilled the stranded rows).
- **Grace is per-status:** cancelled 3d, expired trial 5d, `past_due`/`paused`
  21d (must outlast the processor's payment retries so a recovered payment isn't
  revoked for nothing). A `bank_disconnect_warning` email fires `WARN_LEAD_DAYS` (4)
  before, KV-deduped (`reap-warn:<userId>`). The reaper's message carries
  `reason: "entitlement_lapsed"`, which renders the lapsed-subscription copy
  ("subscription ended — resubscribe within N days to keep your bank
  connections", CTA `/app/settings/billing`, always-allowed for a gated
  consumer) — NOT the stale/dormant sweeps' "hasn't synced / reconnect" copy,
  which is wrong advice for a churned user whose banks sync fine and whose
  `/app/accounts` is behind the sub gate (fixed 2026-07-22; source-pinned by
  `__tests__/src/workers/queue-consumer-bank-disconnect-copy.test.ts`).
- **Never revokes a covered user.** Each candidate is re-checked with
  `isEntitledToApp` ([lib/billing/entitlement.ts](../lib/billing/entitlement.ts)) —
  the same coach/household/sponsored-seat coverage logic the middleware gate
  uses — so a member riding another bundle is skipped. Reactivation clears the
  stamp + `needsPlaidReconnect` already prompts a reconnect. Since 2026-07-07
  `isEntitledToApp` also carries the founder-admin override
  (`isPlatformAdminById`, fail-closed), so the reaper never revokes the single
  `ADMIN_EMAIL` account over its cancelled personal sub — the gap that let the
  inline webhook revoke sever the founder's four live banks on 2026-07-06
  (spec detail: [subscriptions-and-billing.md](subscriptions-and-billing.md)
  §Platform-admin billing bypass).
- **Self-reported health.** Each run writes its result `{scanned, skipped,
  warned, revoked, failed, at}` to KV `metrics:reaperHealth` (no TTL — a dead
  reaper must leave a STALE record, not a vanishing one). The consumer's
  `cost-alerts.ts` `checkReaperHealth` alerts the admin if that record goes 48h+
  stale (daily dispatch broke) or the last run had `failed > 0` (revoke
  erroring) — the backstop's backstop, so dead accounts resuming Plaid cost
  surfaces instead of going silent.

## Edge cases & rationale

- **"item not found" dead-letters** come from orphaned Items created by a failed
  initial link, not from account removal. The worker now skips them rather than
  retrying forever.
- **An Item stranded at Plaid with no `plaid_items` row can only be removed by
  Plaid support (2026-07-27).** `access_token_encrypted` on that row is the
  ONLY handle to an Item: every Item-scoped Plaid call, `/item/remove`
  included, authenticates with the access_token, and Plaid offers no
  list-my-Items endpoint and no `item_id` → access_token lookup (the token IS
  the credential). It is stored in exactly one place — no copy in `audit_log`
  metadata, and `lib/lifecycle/data-export.ts` excludes the column by
  allow-list. **So losing the row loses the Item forever:** it keeps billing
  per connected account and keeps pushing webhooks, and re-linking the bank
  does not help (that mints a NEW Item with a new `item_id` and its own
  token). D1 point-in-time recovery caps at 30 days.
  Two ways to lose it:
  - A link that failed after the token exchange but before the INSERT.
    `releaseOrphanedItem` (2026-06-24) now calls `/item/remove` on every
    post-exchange failure path, so this route is closed.
  - **NEVER hand-`DELETE` a `plaid_items` row.** Nothing in the codebase
    deletes one (the `profiles` FK cascade is the only automatic path, and it
    only fires on account deletion, whose flow revokes first). Use the
    disconnect / revoke path, which calls `/item/remove` BEFORE flipping the
    row to `disconnected` — a raw DELETE silently strands the Item at Plaid
    with no way back.
  `detectUnknownItemWebhooks` ([cost-alerts.ts](../src/workers/cron/cost-alerts.ts))
  is the only surface for them: it diffs the last 14 days of `webhook_events`
  item_ids against `plaid_items` (any status — a `disconnected` row means we
  hold the token and already revoked) and admin-alerts with the Item IDs to
  hand to Plaid. Deliberately NOT filed into `plaid_orphaned_items`: that
  table requires a `user_id` and feeds a revoke UI whose only action is
  `/item/remove` with a stored token, which would always fail here. Known
  stranded Item: `qkbdQvxEOPu63nraNqg4IvNjyBKZJeHNAXXZx` — its row DID exist
  on 2026-05-22 (that day's four `plaid_sync_failed` audit rows carry a
  `user_id` AND a real Plaid HTTP 400, both of which require a successful row
  lookup and a decrypted token) and was gone by 2026-05-30. Since no code path
  deletes `plaid_items`, it was removed by hand — which is why the never-hand-
  DELETE rule above exists. Webhooks still arriving 2026-07-27.
- **Orphan resolution revokes ONLY the flagged Items.** `revokeOrphan` in the
  admin tool calls `revokeOrphanedPlaidItems(userId)`
  ([lib/plaid/revoke.ts](../lib/plaid/revoke.ts)) — which revokes only the
  `plaid_items` referenced by that user's unresolved `plaid_orphaned_items`
  rows, NOT `revokeAllUserPlaidItems`. A user can own orphaned Items AND healthy,
  still-syncing banks; nuking everything was the 2026-06-17 incident (resolving
  one orphan disconnected four live banks). The two detectors populate
  `plaid_orphaned_items.plaid_item_id` differently — `stale-items.ts` stores
  Plaid's external `item_id`, `cost-alerts.ts` the internal `id` (normalized to
  `item_id` 2026-06-17 for new rows) — so the revoke matches a candidate on
  EITHER column.
- **Recurring streams** ($0.15/account, ON TOP of transactions) are merged into
  heuristic bill detection via `lib/recurring.ts enrichBillsWithPlaidStreams` —
  they augment, not replace, the heuristics. Webhook:
  `RECURRING_TRANSACTIONS:DEFAULT_UPDATE/HISTORICAL_UPDATE` →
  `lib/plaid/recurring.ts syncRecurringStreams`.
  - **`PRODUCT_NOT_READY` is expected on a fresh link — return empty, never
    throw (2026-07-27).** Recurring data is DERIVED from the `transactions`
    product (`recurring_transactions` is NOT a valid consent product — see
    `additionalConsentedProducts`), so Plaid needs 180+ days of history before
    it emits streams and the `initial_link` call on a new Item almost always
    returns this. It self-resolves: Plaid pushes
    `RECURRING_TRANSACTIONS_UPDATE` when ready and the webhook re-runs the
    sync. `syncRecurringStreams` was alone in treating it as a hard error —
    an ERROR log + Sentry event on essentially every new Plus link (prod
    item `EjLk3Ov…`, 24s after link, 2026-07-26), and on the WEBHOOK path a
    throw that propagates through `markPlaidEventFailed` and re-raises to make
    the Cloudflare Queue retry toward the DLQ on a condition no retry can fix.
    It now logs `recurring_not_ready` at INFO and returns empty stats —
    identical to `syncInvestmentHoldings` and `initialSync`. **All three
    sibling paths must stay in step.** Note the shared classifier has no
    mapping for this code (`category: "unknown"`), which is harmless —
    `unknown` is `retryable: false`, so `callPlaid` never burned retries on
    it; the code is matched by `errorCode` before category matters.
  - **`is_active` is liveness, `status` is confidence — store and filter BOTH
    (2026-07-09).** A finished stream (loan paid off, subscription ended) stays
    `MATURE` forever with `is_active: false`; the sync parsed the flag but
    never stored it, so a $20,756.42 Capital One loan **payoff** from 2025-06
    fed the dashboard "upcoming bills" list — and therefore Safe-to-Spend —
    every day at its LAST amount ("$23,792 over your safe-to-spend"). The
    upsert now writes `recurring_streams.is_active` (migration 0124 backfills
    from `raw_json`; NULL = pre-column rows, treated active) and
    `loadPlaidStreams` filters `is_active = 0` like TOMBSTONED. MUST NOT feed
    a stream into money math on `status` alone.
  - **Gap-staleness guards the money paths** (`isStreamGapStale`, 1.5× cadence
    since `last_date`): the dashboard-upcoming append/overlay
    (`enrichUpcomingWithMatureStreams` → Safe-to-Spend) and the
    recurring-income append/overlay SKIP gap-stale streams (Plaid's
    `is_active` can lag reality). The bills/forecast variant instead KEEPS
    them with `stale: true` (subscriptions-page "possibly cancelled" review;
    bill reminders + forecast already drop `stale`). All three paths share the
    one helper — don't fork the gap math.
  - **User `exclude` overrides beat the stream merge (2026-07-13).** All three
    enrich variants' "add streams the heuristic missed" append loops MUST skip
    a stream whose normalized display name is in the user's
    `recurring_overrides` excludeSet, not just the heuristic filter. An
    excluded merchant never enters the heuristic list, so its stream arrives
    at the merge unmatched — without the guard the append loop re-adds it
    every compute and the subscriptions page's "Not a Sub" appears to do
    nothing (the 2026-07-13 bug: a `CHASE CREDIT CRD EPAY` credit-card-payment
    stream, PFC `LOAN_PAYMENTS` so the TRANSFER_* guard didn't catch it,
    could not be dismissed). Regression:
    `__tests__/lib/recurring-exclude-stream.test.ts`. Relatedly, the
    transfer-stream skip (`isTransferStream`) covers only PFC
    `TRANSFER_IN`/`TRANSFER_OUT` — Plaid files many transfer-like flows
    (credit-card payments, brokerage sweeps) under other PFCs, so the user
    exclusion is the backstop for those.
  - **Twin-stream dedupe: fresher wins, one row per merchant (2026-07-13).**
    Re-linking a bank issues a NEW Item with new stream ids while the merchant
    (and `merchant_entity_id`) stays the same, so a dead twin and the live
    stream coexist until `deleteRecurringStreamsForAccounts` cleans up (the
    2026-07-06 incident predated that helper — 23 orphaned rows hand-purged
    from prod 2026-07-13). The merge defends in depth: (1) the
    `streamByEntity`/`streamByName` index maps keep the FRESHER stream on key
    collision (`indexStreamPreferFresher`, later `last_date` wins — plain
    last-write-wins made the overlaid bill amount an arbitrary function of SQL
    row order: the "YouTube shows the old rate" bug), and (2) the bills +
    income append loops iterate fresher-first and SKIP a stream already
    represented on the list by entity id or normalized display name (the live
    twin appended while the dead twin duplicated the row at a stale amount).
    Regression: `__tests__/lib/recurring-duplicate-streams.test.ts`.
  - **Display name = MOST FREQUENT raw name in the group; stream match falls
    back to the raw-name group key (2026-07-13).** A bill group's display used
    to be the newest prior-month row's name, so a single Plaid-Enrich mislabel
    on the latest charge renamed the whole group (one CenterPoint charge
    enriched as the wrong brand "Cps Energy") — flipping the override key AND
    breaking the display-name stream match, so the correctly-named stream
    APPENDED a second row for the same bill at a different amount. Both
    aggregators (`computeAllRecurring`, `computeRecurring`) now pick the most
    frequent raw name per group (`pickDisplayName`, ties → most recent) and
    carry the normalized raw-merchant grouping key as `groupNameKey`
    (internal-only — never mapped onto a REST response); stream overlay
    matching and the append-dedup `present` sets try the display name first,
    then `groupNameKey` — covering both the one-row-mislabel case and
    systematic brand-vs-raw divergence ("Microsoft" display vs "MSFT*XBOX"
    stream name). UI corollary: the subscriptions-page controls strip
    (frequency / Edit $ / "Not a Sub") is ALWAYS rendered per row — gating it
    on "has a badge to show" left plain monthly already-charged rows with no
    way to be excluded (mobile was never affected: every row opens
    `RecurringOverrideSheet` on tap). Regression:
    `__tests__/lib/recurring-display-name.test.ts`.
  - **Merchant logos ride the recurring aggregates (2026-07-13).** All three
    `lib/recurring.ts` aggregators (`computeRecurring`, `computeAllRecurring`,
    `computeRecurringIncome`) SELECT `transactions.merchant_logo_url` and carry
    the group's most recent non-null value as `logoUrl` on
    `RecurringMerchant`/`RecurringBill`/`RecurringIncome` (optional — absent on
    KV payloads cached before the field existed; the 25h TTL rolls them over).
    Stream-appended rows get `logoUrl: null` (`recurring_streams` stores no
    logo; the stream OVERLAY path keeps the heuristic row's logo). Every
    surface showing a bill/subscription/forecast/income row renders it via the
    shared `MerchantAvatar` (web `components/app/MerchantAvatar.tsx`, mobile
    `mobile/components/ui/MerchantAvatar.tsx`) — logo when present, category
    emoji on a tinted background as fallback — matching the transactions page.
    Wire: `billsResponseSchema` bills+income rows and the forecast payload's
    week rows carry optional `logoUrl`; `/api/insights/recurring` populates its
    (previously hardcoded-null) `logoUrl`. The Plaid logo host is already
    CSP-allowlisted (`lib/csp.ts` img-src).
  - **Gated by `PLAID_RECURRING_ENABLED` (2026-06-24). PROD=true, dev=false.**
    The gate is the first thing `syncRecurringStreams` checks, so when off the
    recurring product is never initialized (no `/transactions/recurring/get`
    call) and Plaid never fires the webhook or bills for it. The flag was
    documented since migration 0062 but was never actually CHECKED — the product
    billed unconditionally with NO off-switch until the real gate landed. It runs
    ON in prod (the enrichment is worth $0.15/account at current scale); the gate
    is the kill switch if per-account cost grows — flip BOTH `wrangler.jsonc` +
    `wrangler.consumer.jsonc` together.
  - **Double-gated behind Compound Plus (2026-07-10).** Bank-powered
    recurring/bill-stream detection is now a Plus feature, exactly like
    Investments Holdings (`syncInvestmentHoldings`). Both sides gate:
    - **Sync side:** `syncRecurringStreams` checks `PLAID_RECURRING_ENABLED`
      first (unchanged), then — once the item loads — resolves the item
      OWNER's tier via `isPlusTier` (`lib/billing/tier.ts`) and no-ops for a
      base-tier owner (`recurring_sync_skipped_base_tier`, no Plaid call, no
      billing). This is still the single choke point every caller routes
      through (initial-link queue, webhook, onboarding workflow, manual
      `/api/plaid/recurring/sync`, which itself 402s `plus_required` for a
      base caller before attempting the sync), so gating here covers all of
      them.
    - **Read side:** `lib/recurring.ts loadPlaidStreams` (the single function
      all three enrich variants — dashboard-upcoming, bills/forecast, income —
      call) ALSO checks `isPlusTier` and returns an empty stream set for a
      base-tier user, so `enrichBillsWithPlaidStreams` /
      `enrichUpcomingWithMatureStreams` / `enrichIncomeWithPlaidStreams` fall
      through to pure-heuristic results. This matters independently of the
      sync gate: a user who synced streams WHILE on Plus and then downgraded
      to Base still has live `recurring_streams` rows — without the read gate
      those stale rows would keep surfacing as an "exact" next-charge
      date/cancellation signal the user can no longer trust was refreshed.
      The tier check runs once per computation (each of the three is itself
      KV-cached ~daily), and fails TOWARD keeping the merge on an unexpected
      lookup error (feature availability over strictness — the opposite
      direction from the sync gate, which fails closed because THAT path
      spends real Plaid $). After an upgrade back to Plus, enrichment
      reappears once the daily cache rolls (≤1 day) — no cache-bust needed.
    - **Item-level billing caveat:** gating stops NEW product
      initializations at Plaid — a base-tier user (or one who never upgraded)
      never causes Plaid to start billing $0.15/account/mo for their item.
      But Plaid's product billing is sticky PER ITEM once initialized: an item
      that already had Recurring Transactions initialized (e.g. synced while
      the owner was Plus, or from before this gate shipped on 2026-07-10) may
      keep incurring the Plaid-side charge every month even though
      `syncRecurringStreams` now no-ops for it, until the item is
      removed/re-linked. **Detector (2026-07-10):** `detectPlaidProductRatchet`
      (`src/workers/cron/cost-alerts.ts`, wired into `checkCostThresholds`)
      sweeps non-Plus users who still show Plaid-sourced holdings
      (`account_holdings.source='plaid'`) or any `recurring_streams` rows and
      emails the admin (alert key `plaid_product_ratchet`, metric
      `cost.plaid_product_ratchet`) — detect-only, no auto-remediation; the fix
      is a manual item remove/re-link. Users whose `plaid_items` are ALL
      `disconnected` are skipped (2026-08-01): disconnect calls `/item/remove`
      first, so leftover ledger rows are residue, not billing evidence
      (`needs_reauth` still counts as live). `checkHouseholdMargin` is also
      tier-aware (2026-07-10): it resolves each household's Plus grant and
      applies per-tier Base/Plus rates instead of the old uniform
      $0.15/account assumption.
- **Per-household connected-account cap (2026-06-24).** `/api/plaid/exchange`
  hard-caps total connected accounts per household at `PLAID_MAX_HOUSEHOLD_ACCOUNTS`
  (default 20) BEFORE persisting a new Item — net-new (non-repointed) accounts
  past the cap return 403 `account_cap_reached` and the live Item is released at
  Plaid (no orphan). A household bundles ≤6 people on one sub but bills per
  connected account, so this is the hard stop the cost-alert email (>20/household)
  only warns about. Best-effort: a count failure never blocks a legit link.
- **Cross-member household de-duplication (2026-06-24).** A household shares a
  unioned read scope, so once one member connects an account every member
  already SEES it (accounts page + dashboard query `user_id IN (members)`).
  `/api/plaid/exchange` therefore detects when an incoming link **fully**
  duplicates a household member's existing connection — same `institution_id` +
  decrypted `mask` on a non-`disconnected` item (masks are non-deterministically
  encrypted, so it decrypts the other members' rows in memory, same as the
  within-user repoint map) — and **soft-blocks** it: the live Item is released at
  Plaid (no orphan, no billing) and the route returns `409 household_duplicate`
  with `{ duplicate: { institutionName, ownerName, accounts:[{name,mask}] } }`.
  The client (web `PlaidLinkButton` dialog; mobile ActionSheet / onboarding
  `Alert`) prompts "skip — it's already shared" (default) vs. "Connect anyway",
  which re-exchanges with `confirmDuplicate: true` to bypass. **Only the
  all-overlap case blocks** — a member adding a genuinely new account at the same
  bank (partial overlap) proceeds. This prevents both the redundant per-account
  Plaid cost AND the transaction double-count in household aggregates. The shared
  view is read-scope-dependent (it disappears if the owning member disconnects or
  leaves the household) — the prompt copy says so; we never auto-heal that.
  Best-effort: any failure in the check proceeds with the link.
  - **Pre-existing duplicates** (both connected before this shipped, or via
    "Connect anyway") are surfaced by `detectHouseholdDuplicateAccounts` in
    [cost-alerts.ts](../src/workers/cron/cost-alerts.ts): a daily sweep groups
    every household's connected accounts by institution + decrypted mask, and
    files the LATER member's Item into `plaid_orphaned_items`
    (`subscription_status = 'household_duplicate'`) for the admin revoke UI,
    alerting on new ones. **Never auto-revoked** — picking the wrong side deletes
    the member who relies on the connection, and an Item may also own
    non-duplicate accounts. Pure grouping core: `householdDuplicateItemsToFlag`.
- **Investments Transactions is NOT wired** (TODO in `lib/plaid/investments.ts`).
  Holdings ($0.18/account) is gated by `PLAID_INVESTMENTS_ENABLED` via
  `additional_consented_products`.
- **Investments Holdings MUST be initialized on initial link — Plaid won't fire
  a HOLDINGS webhook on its own.** Because `investments` is requested as an
  `additional_consented_products` entry (not an initialized `products` entry),
  Plaid does not initialize the Investments product or send
  `HOLDINGS:DEFAULT_UPDATE`/`HISTORICAL_UPDATE` until we call
  `/investments/holdings/get` at least once. The initial-link sync therefore
  calls `syncInvestmentHoldings` for the new item in BOTH onboarding paths — the
  `initial_link` queue handler in `src/workers/queue-consumer.ts` and the
  `sync-investment-holdings` step in `PlaidOnboardingWorkflow` — alongside the
  recurring-streams pull. The first call both populates `account_holdings` and
  initializes the product so ongoing HOLDINGS webhooks follow; a brand-new item
  may return `PRODUCT_NOT_READY` (handled → empty), with the HISTORICAL_UPDATE
  webhook filling it in shortly after. Without this call the table stays empty
  forever for every connected investment account (the 2026-06-15 "Principal 401k
  holdings never appear" bug). Existing items linked before this fix need a
  re-link (or a manual holdings sync) to backfill.

## Cost model (Plaid 2026 — per CONNECTED ACCOUNT, not per item)

| Product | Rate | Enabled |
|---|---|---|
| Transactions | $0.30 / account / mo | ✅ |
| Recurring Transactions | $0.15 / account / mo | ✅ (flag + Plus-gated) |
| Transactions Refresh | $0.12 / successful call | ✅ (refresh-balance) |
| Investments Holdings | $0.18 / account / mo | ✅ (flag + Plus-gated) |
| Investments Transactions | $0.35 / account / mo | ❌ TODO |
| Enrich | $2.00 / 1,000 calls | ✅ (drain ≤250/day) |

- `PLAID_COST_PER_ACCOUNT` defaults to `0.30`; legacy `PLAID_COST_PER_ITEM` read
  as fallback. `/admin` computes active items, active accounts, needs-reauth,
  estimated monthly cost, and cost per paying user from these columns.
- **Transaction enrichment (location, counterparties, payment_channel,
  PFC confidence — migration 0140) is free**, riding the base Transactions
  row above. It is NOT the same thing as the separately-billed Enrich row
  below (`lib/plaid/enrich.ts`). **Since 2026-07-22 the free payload also
  displaces billed Enrich calls where it can:** descriptions whose payload
  already carried an entity id + a PFC skip the inline Enrich fill AND the
  drain-cron placeholder entirely (`skipFill` in `lookupManyWithInlineFill`
  — cache reads still served; payment networks are NEVER skipped), and the
  `merchant_entity_id`/`counterparty_entity_id` columns are stamped from the
  payload (`payloadEntityIds`) when the Enrich cache has nothing, with a
  later Enrich-backed sync upgrading the value via the upsert's COALESCE.
  Enrich's remaining unique jobs: no-PFC banks (round-2 system detection),
  garbage descriptors (clean name/logo), pass-through recipient resolution
  (Venmo → actual recipient), and manual/CSV rows (which never see a Plaid
  payload).
- **[lib/plaid/cost-model.ts](../lib/plaid/cost-model.ts) is the single source
  of truth for these unit economics (2026-07-10)** — per-account rates, the
  Plus-only recurring/investments adders, Paddle fee constants, and the
  tier-split net revenue (Base $8.99 / Plus $15.64). Both the `/admin`
  dashboard (`lib/admin/metrics.ts`) and every cost-alerts check consume it;
  never hardcode a Plaid rate at a call site again (the 2026-07-10 audit found
  four independent drifted copies).
- **Product billing ratchets at the ITEM level.** Per Plaid's billing model, a
  subscription product (Recurring, Investments) initialized on an Item keeps
  billing as long as the Item exists, even after our code stops calling it
  (e.g. a Plus→Base downgrade). `detectPlaidProductRatchet` (cost-alerts,
  detect-only) lists non-Plus users with leftover Plaid-sourced
  holdings/streams so the admin can detach via Plaid support or a relink —
  skipping users whose Items are all `disconnected`, whose rows are
  post-revoke residue (2026-08-01).

## Implemented by

- `lib/plaid.ts` — `PLAID_PRODUCTS`, Link config
- `lib/plaid/sync.ts` — sync flavours; `lib/plaid/recurring.ts` — recurring
- `lib/plaid/revoke.ts` — `revokeAllUserPlaidItems`
- `lib/plaid/investments.ts` — holdings (gated) + investments-txn TODO
- `app/api/plaid/*` — link-token (create/reauth/manage), exchange, webhook,
  refresh-balance, disconnect, items/[itemId]/reconcile-accounts, recurring/sync
- `lib/mutations/accounts.ts` — `dbDeleteAccountTransactions`,
  `dbDetachPlaidAccountToManual`
- `components/plaid/PlaidLinkButton.tsx` — `mode="manage"` Account Select launcher
- `src/workers/queue-consumer.ts` — drains `PLAID_QUEUE`
- `app/(app)/layout.tsx` — `<ReauthBanner>`
- `app/(admin)/admin/orphaned-items` — manual revoke UI

## Tests

- `__tests__/` Plaid sync/webhook/revoke suites (jest)
