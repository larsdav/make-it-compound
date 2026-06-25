# 04 · Data Model

Six Cloudflare D1 (SQLite) databases, no row-level security, no cross-DB foreign keys or
cascade. This doc inventories every table, explains why each database exists, traces the
migration timeline, and maps the logical relationships that the database itself does
**not** enforce.

> Base schema: `src/db/schema/{core,ledger,audit,sessions,cache,notifs}.sql`.
> Incremental changes: `src/db/migrations/NNNN_*.sql` (113 files as of 0109). Each
> migration routes to a DB via its `-- Apply to: compound-<db>` header. Discipline +
> rules: [specs/database-and-migrations.md](../../specs/database-and-migrations.md).
>
> **Field-level reference:** for every column of every table (types, defaults, FKs,
> CHECK enums, inline comments) — dumped from the live D1 schema — see the companion
> **[04a-column-reference.md](04a-column-reference.md)**. This doc is the *why/where*;
> 04a is the exhaustive *what*.

---

## 1. Why six databases

| DB | Role | Reason for the split |
|---|---|---|
| `core` | Source-of-truth entities | The primary OLTP store; has a ~10 GB practical runway we protect by keeping bulk/derived data out. |
| `ledger` | Transactions & money rows | Highest-volume, fastest-growing data; isolated so it can be **sharded** without touching core. |
| `audit` | Compliance & ops ledgers | Hash-chained, append-only `audit_log` + webhook/error/cost ledgers; separated so heavy writes + retention rules don't bloat core. |
| `sessions` | Coach↔client interaction | Coach tables grow with B2B usage; kept out of core to preserve core's runway (`coach-tables-in-sessions` memory). |
| `cache` | Rebuildable derived data | Merchant intelligence + fund metrics — recomputable, high-churn; never the source of truth. |
| `notifs` | Notification feed | High-churn append/read data isolated from core. |

**No cross-DB cascade.** A delete in core does **not** cascade to ledger/sessions/etc.
Every multi-DB delete is issued explicitly — the reason account deletion is a Workflow.
Logical relationships below are by `user_id`/`household_id` convention only.

---

## 2. `compound-core` (`DB_CORE`) — entities & config

The big one (`core.sql`, ~73 KB). Grouped by domain.

**Identity & household**
| Table | Purpose |
|---|---|
| `profiles` | The user record: role, onboarding/deletion stamps, full_name, timezone, avatar_r2_key, household_id, legal versions, `coach_connection_code` (canonical), `monthly_income_cents`, `ai_opt_out`, `last_active_method`, reactivation fields, billing customer ref, plan tier. The KV-cached profile reads from here. |
| `households` | A household groups members under one subscription/budget. |
| `household_invitations` / `household_share_links` | Invite/join a household. |
| `user_hint_dismissals` | Per-user dismissed UI hints/nudges. |
| `onboarding_answers` | Captured onboarding wizard answers. |

**Auth & sessions**
| Table | Purpose |
|---|---|
| `active_sessions` | Tracked sessions for the "active sessions + revoke" UI (step-up gated). |
| `mfa_recovery_codes` | TOTP recovery codes. |
| `invites` | Generic invite records. |

**Billing & coaching access**
| Table | Purpose |
|---|---|
| `subscriptions` | Consumer Paddle subscription (status, plan = cycle, `plan_tier` base/plus, `billing_*_ref` opaque ids, `cancelled_at`, entitlement-lost stamp). Written ONLY by the webhook. |
| `coach_profiles` | Coach public/directory profile, approval, `is_accepting_clients`, directory photo, slug. |
| `coach_subscriptions` | Coach B2B Paddle subscription (Starter/Growth/Pro). |
| `sponsored_seats` | Coach-sponsored client seats (3rd gate source; revoke/lapse stamps `ended_at`, never deleted; 14-day grace). |
| `coach_connections` | The live coach↔client link (`budget_method` override, `inactive_at` soft-pause). |
| `coach_access_log` | Audit of coach access to client data. |
| `coach_settings` | Coach defaults (`allow_client_choice`, default method) snapshotted into invites. |
| `coach_onboarding_progress` | Coach setup checklist state. |

**Accounts & Plaid**
| Table | Purpose |
|---|---|
| `accounts` | Connected + manual accounts (incl. property/vehicle subtypes for net worth). |
| `plaid_items` | Plaid Item (institution login) — access token (encrypted), health/reauth status, cursor. |
| `plaid_orphaned_items` | Items the sync dead-lettered / zombie re-link items, surfaced to admin. |
| `transactions_sync_queue` | Per-job sync state (claimed/processing rows the reconcile cron self-heals). |

**Categories & rules**
| Table | Purpose |
|---|---|
| `categories` | User categories with `kind` (expense/income/transfer/reward/interest) + `flow_role` (saving/investing/debt_paydown). The `kind`/`flow_role` axes drive every aggregate. |
| `category_rules` | Auto-categorization merchant rules (defaults re-seed each login unless tombstoned). |
| `transaction_links` / `transaction_splits` | Category links + split rows (parent nulled in ledger; splits stored here). |

**Budget core**
| Table | Purpose |
|---|---|
| `budgets` | Per-category monthly targets (envelope amount + rollover). |
| `budget_reallocations` | "Cover" moves between categories. **Lives in `audit`**, not core (per the live dump). |
| `budget_health_scores` | Weekly computed budget score. |
| `budget_setup` | The per-user budget method row: `budget_method`, `method_data` JSON, effective `monthly_income_cents`, `archived_at`/`archived_reason`, `cancelled_at`. One active row per user (partial unique index). |
| `pay_schedules` | Pay cadence for expected-income math. |

**Per-method structure tables** (one budget per household; method-defining writes are owner-only)
| Table | Method |
|---|---|
| `fixed_bills`, `sinking_funds` | Plan-Ahead / three-bucket |
| `zero_based_categories`, `zero_based_transaction_mappings` | Zero-based (soft-deleted post-setup) |
| `envelope_buckets`, `envelope_ledger`, `envelope_transaction_mappings` | Envelope (lazy month roll, negative carry, soft-delete) |
| `method_mapping_rules` | Learned merchant→bucket rules (all four mapping methods) |
| `method_category_links` | Explicit ledger-category→bucket links |
| `method_bucket_target_links` | Bucket target links |

> 50/30/20 (`fifty_thirty_twenty_categories`, `fifty_thirty_twenty_mappings`; migration
> 0086) and the custom-method family (`custom_method_templates`, `custom_method_buckets`,
> `custom_method_client_setup` with `template_snapshot`, `custom_method_bucket_targets`,
> `custom_method_mappings`; migration 0087) live in core too. PYF has **no** category
> tables by design.

**Goals, debts, net worth**
| Table | Purpose |
|---|---|
| `goals` | Savings goals + targets/contributions. |
| `savings_goal_contributions` | Contributions toward goals. |
| `debts` | Debt balances, rates, payoff strategy. |
| `debt_payments` | Debt payment history. |
| `net_worth_snapshots` | Point-in-time net worth for trend/milestones. |
| `weekly_wins` | "Win of the week" surfaced records. |

**Notifications & exports** (in core)
| Table | Purpose |
|---|---|
| `notifications` | Notification rows (also a dedicated `notifs` DB copy). |
| `notification_preferences` | In-app/email/push prefs incl. `inapp_budget_alerts_enabled`, `budget_alert_threshold_pct`, weekly-digest pref. |
| `notification_log` | Sent-notification ledger (dedup). |
| `data_exports` | Data-export jobs (drained by the `*/5` cron). |

---

## 3. `compound-ledger` (`DB_LEDGER`) — money rows

| Table | Purpose / key columns |
|---|---|
| `transactions` | The ledger. `user_id`, `account_id`, `category_id`, `amount_cents`, date, merchant, `excluded_from_rate`, split parent nulling, `source` (plaid/ai/rule/manual). The shardable hot table. |
| `transaction_monthly_summary` | Pre-aggregated monthly rollups for fast reads. |
| `transfer_pairs` | Matched transfer-in/transfer-out pairs. |
| `account_holdings` | Investment holdings (Plaid-synced or manual) for the retirement/projection view. |

Sharding: ledger is designed to split into two halves keyed by user; the
`schema_migrations` table is per-DB. Runbook: [docs/ledger-sharding-runbook.md](../ledger-sharding-runbook.md).

---

## 4. `compound-audit` (`DB_AUDIT`) — compliance & ops

| Table | Purpose |
|---|---|
| `audit_log` | **Hash-chained, append-only.** Each row chains to the prior hash; a break is a SEV-1 tamper signal. Retained through account deletion by design; never edit/delete interior rows or recompute hashes. Legal erasures registered in `lib/audit-known-breaks.ts`. |
| `webhook_events` | Inbound webhook idempotency/audit (Plaid, Paddle, Resend). |
| `plaid_item_errors` | Plaid item error history (reauth, etc.). |
| `email_events` | Resend delivery/open/bounce events (webhook source of truth). |
| `email_send_counters` | Per-window send counts (plan-limit backstop). |
| `cost_alert_history` | Cost-tripwire firings (Plaid per-account, household margin, home-value). |
| `failed_webhooks` | Webhooks that failed processing (for replay/inspection). |

---

## 5. `compound-sessions` (`DB_SESSIONS`) — coach↔client

| Table | Purpose |
|---|---|
| `session_notes` | Private coach notes on a client. |
| `client_invitations` | Coach-issued client invites (snapshot `coach_settings` incl. method). |
| `coach_action_items` | Action items a coach assigns; client sees them on the dashboard. |
| `coach_messages` | The client↔coach message thread. |
| `coach_goal_proposals` | Goals a coach proposes; client accepts/declines. |
| `coach_meeting_cadences` | Per-client session cadence + `next_session_at` (drives the hourly brief). |
| `coach_assignments` | Coach-assigned tasks/assignments (migration 0102). |

---

## 6. `compound-cache` (`DB_CACHE`) & `compound-notifs` (`DB_NOTIFS`)

`cache.sql`:
| Table | Purpose |
|---|---|
| `merchant_intelligence` (+ `_audit`) | Cross-user merchant enrichment (name/category/logo) — derived, rebuildable. |
| `fund_metrics` (+ `_audit`) | Per-fund 10y CAGR/volatility for investment projections (FMP/Yahoo-sourced). |

`notifs.sql`:
| Table | Purpose |
|---|---|
| `notifications` | The notification feed (high-churn). |

---

## 7. Migration timeline (structural highlights)

113 migration files (`0001`→`0109` plus interleaved). You don't need each one, but these
mark the structural inflection points:

- **Early (0001–0059):** base entities, Plaid items, categories/rules, budgets, goals,
  debts, households, notifications, coach platform tables, audit hash-chain.
- **0060** — category `flow_role` axis (and the bug where transfer-like categories were
  seeded `kind='expense'`, double-counting spend — see `savings-rate-transfer-kind`).
- **0070–0075** — coach connection code consolidation onto `profiles`; default-rule
  tombstones (`dismissed_default_rules`).
- **0082** — property/vehicle account subtypes (illiquid net-worth assets).
- **0083–0095** — the **budget-methods build-out**: base budget-method tables (0083),
  coach methodology settings (0084), invitations carry method (0085), 50/30/20 —
  `fifty_thirty_twenty_categories` + `_mappings` (0086), custom method —
  `custom_method_templates`/`_buckets`/`_client_setup` (with `template_snapshot`)/
  `_bucket_targets`/`_mappings` (0087), method change/archive (0088), existing-user setup
  migration (0089), AI opt-out (0090), coach onboarding (0091), cancellation flow
  `cancelled_at` (0092), Pay-Yourself-First (0093), zero-based soft-delete (0094),
  Envelope + CHECK rebuild (0095).
- **0096–0099** — audit indexes; `method_mapping_rules` (0097); `method_category_links`
  (0098); bucket target links (0099).
- **0100** — `sponsored_seats` (3rd app-access gate source).
- **0101–0103** — weekly-digest pref; `coach_assignments`; subscription
  entitlement-lost stamp.
- **0104** — **billing ref column rename** stripe→`billing_*_ref` (the deploy
  migrate-before-worker hazard incident; expand/contract — see
  `deploy-migrate-before-worker-rename-hazard`).
- **0105** — `merchant_automap_overrides` (everything-store auto-map opt-outs).
- **0106** — home-value integration tables.
- **0107** — subscription `plan_tier` (base/plus).
- **0108** — `profiles.billing_customer_ref`.
- **0109** — grandfather existing subscribers to Plus.

Each DB also has a `schema_migrations` table tracking applied filenames (idempotent).

---

## 8. Cross-DB relationships (logical, not enforced)

```
profiles (core) ──1:N── accounts (core) ──1:N── transactions (LEDGER)
   │  household_id                              │ category_id → categories (core)
   ├──1:1── subscriptions (core)                │ split parent → transaction_splits (core)
   ├──1:1── budget_setup (core) ──1:N── per-method tables (core)
   ├──1:N── goals / debts / net_worth_snapshots (core)
   ├──1:N── plaid_items (core) ──errors──► plaid_item_errors (AUDIT)
   ├──N:1── households (core) ──shares budget+sub──► household members
   └──coach_connections (core)──► coach_profiles (core)
                                  └──► session_notes / messages / action_items / proposals (SESSIONS)

every mutation ──► audit_log (AUDIT, hash-chained, append-only)
notifications fanned out ──► notifications (NOTIFS + core) + NotificationHub DO
```

Because nothing is enforced by the database, the **`user_id`/`household_id` filter in
every query is the integrity boundary** — there is no referential backstop. This is the
single most important thing to internalize before writing a query.

Next: [05-web-app.md](05-web-app.md) and [06-mobile-app.md](06-mobile-app.md) for the
clients that drive all of this.
