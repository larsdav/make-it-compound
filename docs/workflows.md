# Cloudflare Workflows

Two durable, multi-step [Cloudflare Workflows](https://developers.cloudflare.com/workflows/)
run on the **consumer worker**. A Workflow is a checkpointed state machine: each
`step.do(name, config, fn)` runs `fn`, persists its return value durably, and
never re-runs once committed. On a crash, deploy, or retry the engine replays
completed steps from their stored results and resumes at the first unfinished
one. Each step has its own retry policy + timeout, so a transient failure retries
in isolation instead of restarting the whole run.

- The **main (OpenNext) worker** only holds the `WORKFLOW_*` bindings so it can
  `create()` instances — it does not host the Workflow classes.
- The **consumer worker** (`wrangler.consumer.jsonc`) hosts both classes
  (re-exported from `src/workers/queue-consumer.ts`).

> **Dashboard note:** the Workflows UI appends an attempt counter to each step
> name — a step named `sync-recurring-streams` shows as `sync-recurring-streams-1`
> on its first attempt, `-2` on a retry. The trailing number is **not** part of
> the step name in code.

> **Instance IDs are pseudonymous, never PII.** Instance ids embed the Supabase
> `userId` (a UUID — same identifier we already log), so a run is greppable by
> user in the dashboard, but they never contain an email or name. Putting PII in
> an instance id would durably write it into Cloudflare's Workflows plane outside
> our D1/Supabase deletion paths — doubly wrong for the deletion workflow. See
> [security.md](../specs/security.md).

---

## 1. PlaidOnboardingWorkflow

**File:** [`src/workers/workflows/plaid-onboarding.ts`](../src/workers/workflows/plaid-onboarding.ts)
· **Binding:** `WORKFLOW_PLAID_ONBOARDING`
· **Step helpers:** [`lib/plaid/sync.ts`](../lib/plaid/sync.ts), [`lib/plaid/recurring.ts`](../lib/plaid/recurring.ts)

### What it's for

The durable, checkpointed **initial transaction sync** for a freshly-linked (or
re-linked) bank — the default onboarding path. Triggered from
[`lib/plaid/trigger-initial-sync.ts`](../lib/plaid/trigger-initial-sync.ts) with
instance id `plaid-onboard-${userId}-${itemId.slice(0, 12)}-${Date.now().toString(36)}`
(unique per trigger, so a re-link genuinely re-syncs rather than dedup-skipping;
the item_id is truncated because Workflows caps user-provided ids at 100 chars —
the full UUID + full ~37-char item_id + timestamp exceeded it and every create()
threw `instance.invalid_id`, silently degrading to the queue path). If the
binding isn't deployed in an env, it falls back to the `PLAID_QUEUE`
`initial_link` message. **Only onboarding** uses the workflow; ongoing
webhook-driven `/sync` deltas keep using the queue.

Because the sync code already runs on the consumer worker, steps import
`lib/plaid/sync` directly — no `MAIN_APP` hop. All step helpers reuse the
idempotent `upsertTransactions` / `applyAccountBalances`, so a single-page re-run
never double-counts. No emails/notifications/counters fire in this path (those
live in `/api/plaid/exchange`).

### Step config

| Config | Retries | Timeout | Used by |
|---|---|---|---|
| `PAGE_STEP` | 4× exponential, 15s base | 2 min | the page-fetch steps |
| `SHORT_STEP` | 2× exponential, 5s base | 60s | every other step |

`MAX_PAGES = 120` is a hard ceiling (120 × 500 = 60k txns — beyond any normal
24-month history); a runaway stops here instead of looping forever.

### Step-by-step

```
load-sync-cursor → fetch-transactions-page-0 → fetch-transactions-page-1 → …
  → finalize-sync → pair-internal-transfers → write-audit-log → sync-recurring-streams
```

```
 /api/plaid/exchange          consumer worker
 (or re-link)            PlaidOnboardingWorkflow          Plaid API        D1 / KV
      │ create(plaid-onboard-uid-item-ts)│                    │              │
      │ ────────────────────────────────▶│ load-sync-cursor   │              │
      │                                   │ ─── read item.cursor ───────────▶│ DB_CORE
      │                          ┌────────┤ fetch-transactions-page-i  (loop; retry 4× / 2 min)
      │                          │        │ ─ transactionsGet / Sync ─▶│      │
      │                          │        │ ◀─ page: txns + accounts ──│      │
      │                          │        │ ─ upsert / applyBalances ───────▶│ DB_LEDGER + DB_CORE
      │                          └────────┤ repeat until done / notReady / MAX_PAGES
      │                                   │ finalize-sync ─ stamp item + bust caches ─▶ DB_CORE + KV
      │       (skipped if notReady) ──────┤ pair-internal-transfers ────────▶│ ledger
      │                                   │ write-audit-log ────────────────▶│ DB_AUDIT
      │                                   │ sync-recurring-streams ─ /recurring/get ─▶ Plaid → DB_LEDGER
```

**`load-sync-cursor`** — `startSyncPosition(itemId)`
Loads the Plaid item and decides the sync mode from its stored `cursor`:
`cursor === null` → `{ mode: "initial", offset: 0 }` (full 24-month backfill);
otherwise `{ mode: "incremental", cursor }` (cursor-based `/sync`). Returns the
starting `SyncPosition`. Throws if the item is gone.

**`fetch-transactions-page-${i}`** (loop, `PAGE_STEP`) — `syncOnePage(itemId, pos)`
Fetches and persists **one page**, returning the next position + counts. This is
the per-page checkpoint: a retry resumes at the *failed* page and never re-pulls
earlier pages. `pos` is reconstructed deterministically on replay because each
completed page step returns its durable outcome, so the loop rebuilds the
position without re-calling Plaid.
- **initial mode:** `transactionsGet` over a 24-month window with `count =
  WORKFLOW_INITIAL_PAGE`, `offset = pos.offset`. Upserts the page; advances
  `offset`; `done` when the running offset reaches Plaid's `total_transactions`.
- **incremental mode:** `transactionsSync` from `pos.cursor`. Upserts `added` +
  `modified`, deletes `removed`, and **persists `next_cursor` per page** (so the
  resume point survives a crash); `done` when `!has_more`.
- On the final page (either mode) it calls `applyAccountBalances` with the
  `accounts[]` Plaid returns alongside the deltas (balances at no extra cost).
- **`PRODUCT_NOT_READY`** (Plaid hasn't pulled txns yet right after Link) is
  caught and returned as `{ done: true, notReady: true }` — not an error — so the
  loop ends cleanly and finalize leaves the cursor null for a webhook to
  re-trigger. Any other Plaid error records the item error and rethrows (→ retry).

**`finalize-sync`** (`SHORT_STEP`) — `finalizeSync(itemId, notReady)`
Stamps completion. If `notReady`, only bumps `last_synced_at` and leaves the
cursor null (a webhook re-runs onboarding later). Otherwise marks the item
`active`, sets `last_synced_at`, clears `last_error*`, and flips a null cursor to
`''` via `COALESCE` (so future syncs use `/sync`; an already-advanced incremental
cursor is left untouched). Then **busts the owner's dashboard-aggregate +
recurring caches** (`invalidateRecurringCaches`, fire-and-forget) because the
per-page upserts may have landed rows into already-closed months.

> The remaining three steps are **skipped entirely when `notReady`** — nothing
> was synced, so there's nothing to pair, audit, or pull recurring streams for.

**`pair-internal-transfers`** (`SHORT_STEP`) — `runPairingForUser(userId)`
Runs both transfer-pairing passes so account-to-account moves and credit-card
payments don't read as spending/income. Pass 1 pairs **Plaid-tagged** transfers
(account transfers + CC payments), auto-confirmed at high confidence on a unique
match. Pass 2 is a heuristic pass over remaining untagged txns, inserted as
`suggested` for user review.

**`write-audit-log`** (`SHORT_STEP`) — `insertAuditRowWithEnv(DB_AUDIT, …)`
Appends one `plaid.sync` row to the hash-chained `audit_log` with
`{ itemId, trigger: "workflow", added, modified, removed }`.

**`sync-recurring-streams`** (`SHORT_STEP`) — `syncRecurringStreams(itemId)`
Pulls Plaid's recurring detection now that history is loaded, so a freshly-linked
item surfaces subscriptions + recurring income **immediately** instead of waiting
for the async `RECURRING_TRANSACTIONS` webhook. Under the hood:
1. Loads the item + decrypts its access token (skips if disconnected).
2. Calls `/transactions/recurring/get` (inflow + outflow streams).
3. Maps Plaid `account_id` → internal account id; builds a category-name→id map
   for auto-categorization.
4. Resolves a dominant `merchant_entity_id` per stream from member transactions
   (jitter-immune matching downstream).
5. **Baseline-sync detection:** if the item's accounts have no existing streams,
   this is first-connect → it **suppresses new-charge notifications** so you
   aren't pinged for every pre-existing subscription. Genuinely new streams in
   later syncs notify once-ever (via `dedupeId`).
6. Upserts inflow/outflow streams into `recurring_streams` (in the owner's ledger
   DB). Best-effort — a permanent failure leaves the webhook path to fill it in.

---

## 2. AccountDeletionWorkflow

**File:** [`src/workers/workflows/account-deletion.ts`](../src/workers/workflows/account-deletion.ts)
· **Binding:** `WORKFLOW_ACCOUNT_DELETION`
· **Step dispatcher:** [`app/api/internal/account-deletion/step/route.ts`](../app/api/internal/account-deletion/step/route.ts)
· **Step helpers:** [`lib/lifecycle/deletion.ts`](../lib/lifecycle/deletion.ts)

### What it's for

Drives the final **hard-delete** sequence for a user whose 7-day soft-delete
grace window has expired. Triggered from `/api/jobs/hard-delete` (main worker)
via the binding, with instance id `acct-del-${userId}-${ymd}` — **stable per
(user, day)** so the hourly cron's repeated `create()` calls dedupe naturally
(an `already-exists` error is treated as "already running").

A workflow is used here for durability: a mid-deletion crash resumes instead of
leaving a user half-deleted with a live, still-billing Plaid token; and each step
gets per-step retry with exponential backoff so a transient Plaid 5xx or Supabase
admin timeout doesn't kill the run.

### Architecture — why each step is a fetch

The workflow lives on the consumer worker, but the deletion helpers depend on
OpenNext's `getEnvAsync()`, which only resolves inside the **main** Next.js
worker. So each step is a `fetch()` into the main worker's dispatcher
(`POST /api/internal/account-deletion/step`) over the `MAIN_APP` service binding,
authed with bearer `JOBS_TRIGGER_SECRET` (constant-time compare; returns **404**,
not 401, on bad auth so the route can't be enumerated). The dispatcher runs the
matching idempotent helper in `lib/lifecycle/deletion.ts` — the same helpers the
legacy sequential `hardDeleteUser()` wrapper uses, so both paths share one
implementation.

> **Two distinct names per step.** The first arg of `step.do(...)` is the
> *dashboard label* (e.g. `revoke-plaid-tokens`); the string passed to
> `callStep(env, "revoke-plaid", …)` is the *dispatcher action key* that selects
> the `switch` branch in the route. They are independent — the action keys are a
> wire contract with the route and must not be renamed casually.

### Step config

`STEP_CONFIG`: 3× exponential retries, 10s base, **60s timeout** per step. The
60s cap keeps a hung Plaid call from burning 15 min (5 min × 3 retries) per stuck
user; the longest real step (Plaid revocation) is bounded to ~10s × items.

### Step-by-step

```
lookup-user → revoke-plaid-tokens → cancel-billing → delete-ai-embeddings
  → revoke-sessions → delete-d1-data → delete-supabase-auth
  → send-confirmation-email
```

Every step is one bearer-authed `fetch` over `MAIN_APP` into the dispatcher
(retry 3× / 60s each):

```
 hourly cron               consumer worker            main worker dispatcher          external
 /api/jobs/hard-delete  AccountDeletionWorkflow  /api/internal/account-deletion/step
      │ create(acct-del-uid-ymd)│                          │                            │
      │ ───────────────────────▶│ lookup-user ───fetch───▶│ lookupAuthUserForDeletion ▶│ Supabase
      │                         │◀─── { exists, email } ───│                            │
      │                         │ exists=false → return early (user_not_found)          │
      │                         │ revoke-plaid-tokens ────▶│ revokePlaidForUser ───────▶│ Plaid (stop billing)
      │                         │ cancel-billing ─────────▶│ cancelBillingForUser ─────▶│ Paddle (cancel sub now)
      │                         │ delete-ai-embeddings ───▶│ (no-op)                     │
      │                         │ revoke-sessions ────────▶│ signOutUserSessions ──────▶│ Supabase
      │                         │ delete-d1-data ─────────▶│ deleteUserD1Rows ─────────▶│ core ⇒cascade, ledger, sessions
      │                         │ delete-supabase-auth ───▶│ deleteAuthUserAndAudit ───▶│ Supabase + audit_log
      │                         │ send-confirmation-email ▶│ sendDeletionCompleted… ───▶│ Resend
```

| Dashboard label | Action key | Helper | What it does |
|---|---|---|---|
| `lookup-user` | `lookup` | `lookupAuthUserForDeletion` | Supabase admin `getUserById`; returns `{ exists, email }`. **If `exists === false` the workflow returns early** (`user_not_found`) — already deleted. |
| `revoke-plaid-tokens` | `revoke-plaid` | `revokePlaidForUser` | Revokes every Plaid item (`revokeAllUserPlaidItems`, reason `account_deletion`). Idempotent — already-disconnected items skipped. Returns `{ revoked, failed }`. Stops the per-account billing. |
| `cancel-billing` | `cancel-billing` | `cancelBillingForUser` | Cancels the consumer + coach processor subscription IMMEDIATELY (`provider.cancelImmediately`) **before** `delete-d1-data` wipes `billing_subscription_ref`. Idempotent (already-cancelled/404 → no-op); a real processor failure throws so the step retries. Unconfigured billing with a live ref logs + skips. Returns `{ cancelled, skipped }`. Prevents the post-deletion double-bill (2026-06-17). |
| `delete-ai-embeddings` | `delete-embeddings` | `deleteUserVectorizeEmbeddings` | Currently a **no-op** (`{ count: 0 }`) — the transaction Vectorize pipeline was removed. Kept as a step so the sequence + history stay stable. |
| `revoke-sessions` | `sign-out` | `signOutUserSessions` | Supabase admin `signOut(userId, "global")` — kills every active session. Idempotent; logs and swallows errors. |
| `delete-d1-data` | `delete-d1` | `deleteUserD1Rows` | Wipes user rows across the D1 DBs (see below). **Throws on any per-DB failure** so the step retries — never proceeds to the auth delete with rows still present. |
| `delete-supabase-auth` | `delete-auth` | `deleteAuthUserAndAudit` | Supabase admin `deleteUser`. Not-found ⇒ treated as success (`idempotent: true`). Writes an `account_deletion.completed` (or `.failed`) row to `audit_log`. |
| `send-confirmation-email` | `send-email` | `sendDeletionCompletedNotification` | Best-effort confirmation email to the looked-up address (no-op if email null). |

#### `delete-d1-data` under the hood

- **compound-core:** a single `DELETE FROM profiles WHERE id = ?` cascades to
  every owned core table (FK `ON DELETE CASCADE`, enforced by D1).
- **compound-ledger** and **compound-sessions** are **separate databases** — no
  cross-DB cascade reaches them — so each user-referencing table is wiped
  explicitly: ledger `transactions`; sessions `session_notes`,
  `client_invitations`, `coach_action_items`, `coach_messages`,
  `coach_goal_proposals`, `coach_meeting_cadences`. Each sessions predicate
  matches **both** `coach_id` and `client_id` (the user may be either role).
  > Keep this list in sync with `src/db/schema/sessions.sql`: any new
  > user-keyed sessions table must be added here, or its rows (incl. coach↔client
  > message content + financial proposals) leak past account deletion.
- Runs all deletes with `Promise.allSettled`, then **throws** a combined summary
  if any rejected (so the step's retry kicks in). An earlier version that
  swallowed failures let the auth-user delete proceed while ledger/sessions rows
  survived — a silent leak with no audit trail.

> **`audit_log` is intentionally retained** — deletion does **not** erase it
> (it's hash-chained tamper-evidence). See the audit-log contract in
> [security.md](../specs/security.md) and
> [data-lifecycle-and-retention.md](../specs/data-lifecycle-and-retention.md).

---

## Changing a workflow

- **Renaming a `step.do` label changes its durable checkpoint key.** An instance
  that is mid-run when the rename deploys will not resume from checkpoint — it
  re-executes the renamed steps. Both workflows are built on idempotent steps and
  are short-lived, so this is safe; just avoid deploying a rename during a
  known-critical run.
- **Don't rename account-deletion *action keys*** (`callStep`'s 2nd arg) without
  updating the dispatcher's `switch` + `BodySchema` enum in the same change —
  they're a wire contract.
- Keep `delete-d1-data`'s table list in sync with the sessions schema (above).
- Operational/runbook context: [RUNBOOK.md](../RUNBOOK.md) §6 (data deletion) and
  the Plaid sync sections; spec home is
  [background-jobs-and-workers.md](../specs/background-jobs-and-workers.md).
