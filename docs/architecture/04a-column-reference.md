# 04a · Column Reference (every table, every column)

The complete column dictionary for all six D1 databases. This is the companion to
[04-data-model.md](04-data-model.md) — that doc explains *why* each table exists and how
they relate; this one is the exhaustive field-level reference.

> **Source of truth & method.** Generated directly from the **live database schema**
> (`sqlite_master`) of the dev D1 instances (migrated through `0109`), dumped via
> `wrangler d1 execute compound-<db>-dev --remote`. This reflects the **actual current
> columns including every `ALTER TABLE … ADD COLUMN`** — it is not reconstructed from the
> base `src/db/schema/*.sql` files (which have drifted from the live schema). Captured
> 2026-06-25. To regenerate after new migrations: re-dump `sqlite_master` and re-run the
> parser.

## How to read the Notes column

- `PK` primary key · `UNIQUE` · `NOT NULL`
- `default X` column default (`now()` = the `strftime(...'now')` timestamp default)
- `FK→table.col (ON DELETE …)` a foreign key **within the same database** (D1 has no
  cross-database FKs — a `user_id` in `ledger` has no FK back to `core.profiles`)
- `enum: a,b,c` an inline `CHECK (col IN (...))` constraint
- `— text` the column's own inline SQL comment, verbatim from the schema

Types are SQLite storage classes (`TEXT`, `INTEGER`, `REAL`, `BLOB`). Money is
`INTEGER` cents everywhere. Timestamps are `TEXT` ISO-8601 (`YYYY-MM-DDTHH:MM:SS.sssZ`).

## What lives where (corrected against the live dump)

The dump corrected a few placements that the prose in 04-data-model.md inferred:

- **`budget_reallocations`** is in **`audit`**, not core.
- **`recurring_streams`** is in **`ledger`** (with the transactions); **`recurring_overrides`**,
  **`planned_cashflow_events`**, **`tax_inputs`**, **`pyf_flagged_transactions`**,
  **`device_tokens`**, and the full **`custom_method_*`** + **`fifty_thirty_twenty_*`**
  families are in **`core`**.
- **`push_subscriptions`** is in **`notifs`** (alongside `notifications`).
- **`ledger`** carries a **`transactions_fts`** FTS5 full-text index over transactions
  (plus its shadow tables, collapsed here).
- No `notification_log`/`weekly_wins`/etc. surprises — those are in core as expected.

Counts: **core 65 · ledger 6 (+FTS) · audit 8 · sessions 7 · cache 4 · notifs 2**.

---

## `compound-core` (`DB_CORE`) — 65 tables

<sub>Tables: [accounts](#accounts) · [active_sessions](#active_sessions) · [budget_health_scores](#budget_health_scores) · [budget_method_history](#budget_method_history) · [budget_setup](#budget_setup) · [budgets](#budgets) · [categories](#categories) · [category_rules](#category_rules) · [category_targets](#category_targets) · [coach_access_log](#coach_access_log) · [coach_connections](#coach_connections) · [coach_onboarding_progress](#coach_onboarding_progress) · [coach_profiles](#coach_profiles) · [coach_settings](#coach_settings) · [coach_subscriptions](#coach_subscriptions) · [custom_method_bucket_targets](#custom_method_bucket_targets) · [custom_method_buckets](#custom_method_buckets) · [custom_method_client_setup](#custom_method_client_setup) · [custom_method_mappings](#custom_method_mappings) · [custom_method_templates](#custom_method_templates) · [data_exports](#data_exports) · [debt_payments](#debt_payments) · [debts](#debts) · [device_tokens](#device_tokens) · [dismissed_default_rules](#dismissed_default_rules) · [envelope_buckets](#envelope_buckets) · [envelope_ledger](#envelope_ledger) · [envelope_transaction_mappings](#envelope_transaction_mappings) · [fifty_thirty_twenty_categories](#fifty_thirty_twenty_categories) · [fifty_thirty_twenty_mappings](#fifty_thirty_twenty_mappings) · [fixed_bills](#fixed_bills) · [goals](#goals) · [home_value_estimates](#home_value_estimates) · [household_invitations](#household_invitations) · [household_share_links](#household_share_links) · [households](#households) · [invites](#invites) · [merchant_automap_overrides](#merchant_automap_overrides) · [method_bucket_target_links](#method_bucket_target_links) · [method_category_links](#method_category_links) · [method_mapping_rules](#method_mapping_rules) · [mfa_recovery_codes](#mfa_recovery_codes) · [net_worth_snapshots](#net_worth_snapshots) · [notification_log](#notification_log) · [notification_preferences](#notification_preferences) · [onboarding_answers](#onboarding_answers) · [pay_schedules](#pay_schedules) · [plaid_items](#plaid_items) · [plaid_orphaned_items](#plaid_orphaned_items) · [planned_cashflow_events](#planned_cashflow_events) · [profiles](#profiles) · [pyf_flagged_transactions](#pyf_flagged_transactions) · [recurring_overrides](#recurring_overrides) · [savings_goal_contributions](#savings_goal_contributions) · [sinking_funds](#sinking_funds) · [sponsored_seats](#sponsored_seats) · [subscriptions](#subscriptions) · [tax_inputs](#tax_inputs) · [transaction_links](#transaction_links) · [transaction_splits](#transaction_splits) · [transactions_sync_queue](#transactions_sync_queue) · [user_hint_dismissals](#user_hint_dismissals) · [weekly_wins](#weekly_wins) · [zero_based_categories](#zero_based_categories) · [zero_based_transaction_mappings](#zero_based_transaction_mappings)</sub>

### `accounts`

_22 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `mask` | TEXT |  |
| `type` | TEXT | NOT NULL; enum: depository,credit,loan,investment,other |
| `subtype` | TEXT | NOT NULL; enum: checking,savings,credit card,auto,mortgage, student,home equity,money market,cd, property,vehicle,other |
| `institution_name` | TEXT |  |
| `institution_id` | TEXT |  |
| `current_balance_cents` | INTEGER | NOT NULL; default 0 |
| `available_balance_cents` | INTEGER |  |
| `is_manual` | INTEGER | NOT NULL; default 0 |
| `plaid_account_id` | TEXT |  |
| `plaid_item_id` | TEXT |  |
| `balance_updated_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `home_value_address_encrypted` | TEXT |  |
| `home_value_provider` | TEXT |  |
| `home_value_provider_ref` | TEXT |  |
| `home_value_auto_sync` | INTEGER | NOT NULL; default 0 |
| `home_value_is_manual_override` | INTEGER | NOT NULL; default 0 |
| `home_value_last_synced_at` | TEXT |  |

### `active_sessions`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `supabase_sid` | TEXT |  |
| `ip` | TEXT |  |
| `user_agent` | TEXT |  |
| `device_label` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `last_active_at` | TEXT | NOT NULL; default now() |
| `revoked_at` | TEXT |  |

### `budget_health_scores`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `score` | INTEGER | NOT NULL; CHECK |
| `score_date` | TEXT | NOT NULL |
| `components` | TEXT | NOT NULL |
| `narrative` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

Table constraints: `UNIQUE (user_id, score_date)`

### `budget_method_history`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `from_method` | TEXT |  |
| `to_method` | TEXT | NOT NULL |
| `changed_by` | TEXT | NOT NULL; enum: user,coach |
| `budget_setup_id` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `budget_setup`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `budget_method` | TEXT | NOT NULL; enum: plan_ahead,zero_based,fifty_thirty_twenty,custom,pay_yourself_first,envelope |
| `setup_version` | INTEGER | NOT NULL; default 1 |
| `monthly_income_cents` | INTEGER |  |
| `method_data` | TEXT | NOT NULL; default '{}' |
| `completed_at` | TEXT |  |
| `archived_reason` | TEXT | enum: method_change,coach_reset,user_request,abandoned,expired |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `budgets`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `category_id` | TEXT | NOT NULL; FK→categories.id (ON DELETE CASCADE) |
| `month` | TEXT | NOT NULL |
| `amount_cents` | INTEGER | NOT NULL |
| `rollover` | INTEGER | NOT NULL; default 0 |
| `rollover_cents` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `household_id` | TEXT |  |

Table constraints: `UNIQUE (user_id, category_id, month)`

### `categories`

_14 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `parent_id` | TEXT | FK→categories.id (ON DELETE SET NULL) |
| `icon` | TEXT |  |
| `color` | TEXT |  |
| `is_income` | INTEGER | NOT NULL; default 0 |
| `is_archived` | INTEGER | NOT NULL; default 0 |
| `sort_order` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `tax_line` | TEXT |  |
| `kind` | TEXT | NOT NULL; default 'expense' |
| `household_id` | TEXT |  |
| `flow_role` | TEXT |  |

### `category_rules`

_11 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `pattern` | TEXT | NOT NULL |
| `match_type` | TEXT | NOT NULL; default 'contains'; enum: contains,startsWith,exact |
| `category_id` | TEXT | NOT NULL; FK→categories.id (ON DELETE CASCADE) |
| `created_at` | TEXT | NOT NULL; default now() |
| `household_id` | TEXT |  |
| `pattern_normalized` | TEXT |  |
| `amount_cents` | INTEGER |  |
| `entity_id` | TEXT |  |
| `counterparty_entity_id` | TEXT |  |

### `category_targets`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `household_id` | TEXT |  |
| `category_id` | TEXT | NOT NULL |
| `target_cents` | INTEGER | NOT NULL |
| `target_date` | TEXT |  |
| `note` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `coach_access_log`

_6 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `customer_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `action` | TEXT | NOT NULL |
| `metadata` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `coach_connections`

_13 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `customer_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `coach_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `status` | TEXT | NOT NULL; default 'active'; enum: pending,active,removed |
| `invited_at` | TEXT | NOT NULL; default now() |
| `accepted_at` | TEXT |  |
| `removed_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `budget_method` | TEXT |  |
| `method_changed_at` | TEXT |  |
| `method_changed_reviewed` | INTEGER | NOT NULL; default 0 |
| `inactive_at` | TEXT |  |

### `coach_onboarding_progress`

_6 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `step_methodology_set` | INTEGER | NOT NULL; default 0 |
| `step_first_client_invited` | INTEGER | NOT NULL; default 0 |
| `step_first_session_note` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `coach_profiles`

_28 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK; FK→profiles.id (ON DELETE CASCADE) |
| `display_name` | TEXT | NOT NULL |
| `bio` | TEXT |  |
| `specialties` | TEXT | NOT NULL; default '[]' |
| `website` | TEXT |  |
| `connection_code` | TEXT | UNIQUE |
| `application_status` | TEXT | NOT NULL; default 'pending'; enum: pending,approved,rejected,withdrawn |
| `application_data` | TEXT |  |
| `approved_at` | TEXT |  |
| `approved_by` | TEXT | FK→profiles.id (ON DELETE SET NULL) |
| `rejected_at` | TEXT |  |
| `rejection_reason` | TEXT |  |
| `is_accepting_clients` | INTEGER | NOT NULL; default 1 |
| `client_limit` | INTEGER | NOT NULL; default 10 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `booking_url` | TEXT |  |
| `avatar_r2_key` | TEXT |  |
| `short_bio` | TEXT |  |
| `public_slug` | TEXT |  |
| `brand_logo_r2_key` | TEXT |  |
| `brand_tagline` | TEXT |  |
| `email` | TEXT |  |
| `admin_review_note` | TEXT |  |
| `submitted_at` | TEXT |  |
| `practice_description` | TEXT |  |
| `preferred_budget_method` | TEXT | enum: plan_ahead,zero_based,fifty_thirty_twenty,custom,pay_yourself_first,envelope |
| `preferred_allow_client_choice` | INTEGER | enum: 0,1 |

### `coach_settings`

_5 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL; UNIQUE; FK→profiles.id (ON DELETE CASCADE) |
| `default_budget_method` | TEXT | NOT NULL; default 'plan_ahead'; enum: plan_ahead,zero_based,fifty_thirty_twenty,custom,pay_yourself_first,envelope |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `coach_subscriptions`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL; UNIQUE; FK→profiles.id (ON DELETE CASCADE) |
| `billing_customer_ref` | TEXT |  |
| `billing_subscription_ref` | TEXT | UNIQUE |
| `plan` | TEXT | NOT NULL; enum: starter,growth,pro |
| `status` | TEXT | NOT NULL; enum: trialing,active,past_due,cancelled,paused |
| `client_limit` | INTEGER | NOT NULL; default 10 |
| `covers_client_subscriptions` | INTEGER | NOT NULL; default 0 |
| `trial_ends_at` | TEXT |  |
| `current_period_ends_at` | TEXT |  |
| `cancelled_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `cancel_at_period_end` | INTEGER | NOT NULL; default 0 |
| `cancel_at` | TEXT |  |

### `custom_method_bucket_targets`

_5 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `target_value_cents` | INTEGER | NOT NULL |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `custom_method_buckets`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `template_id` | TEXT | NOT NULL; FK→custom_method_templates.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `description` | TEXT |  |
| `sort_order` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `custom_method_client_setup`

_5 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `template_id` | TEXT | NOT NULL; FK→custom_method_templates.id |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `custom_method_mappings`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `confidence` | REAL |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `custom_method_templates`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `description` | TEXT |  |
| `is_active` | INTEGER | NOT NULL; default 1 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `data_exports`

_13 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `format` | TEXT | NOT NULL; enum: json,csv |
| `status` | TEXT | NOT NULL; default 'pending'; enum: pending,processing,completed,failed,dead_letter |
| `requested_at` | TEXT | NOT NULL; default now() |
| `started_at` | TEXT |  |
| `completed_at` | TEXT |  |
| `attempts` | INTEGER | NOT NULL; default 0 |
| `last_error` | TEXT |  |
| `row_counts` | TEXT |  |
| `recipient_email` | TEXT |  |
| `file_url` | TEXT |  |
| `file_size_bytes` | INTEGER |  |

### `debt_payments`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `debt_id` | TEXT | NOT NULL; FK→debts.id (ON DELETE CASCADE) |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `household_id` | TEXT |  |
| `amount_cents` | INTEGER | NOT NULL |
| `note` | TEXT |  |
| `paid_at` | TEXT | NOT NULL; default now() |
| `source_transaction_id` | TEXT |  |
| `applied_via` | TEXT |  |

### `debts`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `account_id` | TEXT | FK→accounts.id (ON DELETE SET NULL) |
| `name` | TEXT | NOT NULL |
| `type` | TEXT | NOT NULL; enum: credit_card,student_loan,auto,mortgage, personal,medical,other |
| `balance_cents` | INTEGER | NOT NULL |
| `original_balance_cents` | INTEGER | NOT NULL |
| `apr_basis_points` | INTEGER | NOT NULL; default 0 |
| `min_payment_cents` | INTEGER | NOT NULL; default 0 |
| `payoff_strategy` | TEXT | NOT NULL; default 'avalanche'; enum: avalanche,snowball |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `household_id` | TEXT |  |
| `starting_balance_cents` | INTEGER |  |
| `treatment` | TEXT | enum: auto, payoff, strategic |

### `device_tokens`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `platform` | TEXT | NOT NULL; enum: ios, android |
| `token` | TEXT | NOT NULL |
| `app_version` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `last_seen_at` | TEXT | NOT NULL; default now() |

### `dismissed_default_rules`

_3 columns._

| Column | Type | Notes |
|---|---|---|
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `pattern` | TEXT | NOT NULL |
| `created_at` | TEXT | NOT NULL; default now() |

Table constraints: `PRIMARY KEY (user_id, pattern)`

### `envelope_buckets`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `monthly_funding_cents` | INTEGER | NOT NULL; default 0 |
| `sort_order` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `envelope_ledger`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `envelope_id` | TEXT | NOT NULL; FK→envelope_buckets.id (ON DELETE CASCADE) |
| `created_at` | TEXT | NOT NULL; default now() |

### `envelope_transaction_mappings`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `envelope_id` | TEXT | NOT NULL; FK→envelope_buckets.id (ON DELETE CASCADE) |
| `created_at` | TEXT | NOT NULL; default now() |

### `fifty_thirty_twenty_categories`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `bucket` | TEXT | NOT NULL; enum: needs,wants,savings |
| `name` | TEXT | NOT NULL |
| `sort_order` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `fifty_thirty_twenty_mappings`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `bucket` | TEXT | NOT NULL; enum: needs,wants,savings |
| `created_at` | TEXT | NOT NULL; default now() |

### `fixed_bills`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `merchant_name` | TEXT | NOT NULL |
| `amount_cents` | INTEGER | NOT NULL |
| `due_day` | INTEGER | CHECK |
| `source_account_id` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `goals`

_17 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `account_id` | TEXT | FK→accounts.id (ON DELETE SET NULL) |
| `name` | TEXT | NOT NULL |
| `type` | TEXT | NOT NULL; enum: savings,emergency_fund,sinking_fund,debt_payoff |
| `target_amount_cents` | INTEGER | NOT NULL |
| `current_amount_cents` | INTEGER | NOT NULL; default 0 |
| `target_date` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'active'; enum: active,completed,paused |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `household_id` | TEXT |  |
| `emoji` | TEXT |  |
| `color` | TEXT | NOT NULL; default '#10B981' |
| `is_family_visible` | INTEGER | NOT NULL; default 0 |
| `archived_at` | TEXT |  |
| `starting_balance_cents` | INTEGER |  |

### `home_value_estimates`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `account_id` | TEXT | NOT NULL; FK→accounts.id (ON DELETE CASCADE) |
| `provider` | TEXT | NOT NULL |
| `value_cents` | INTEGER | NOT NULL |
| `range_low_cents` | INTEGER |  |
| `range_high_cents` | INTEGER |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `household_invitations`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `household_id` | TEXT | NOT NULL; FK→households.id (ON DELETE CASCADE) |
| `invited_email` | TEXT | NOT NULL |
| `invited_by` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `token` | TEXT | NOT NULL; UNIQUE |
| `expires_at` | TEXT | NOT NULL |
| `accepted_at` | TEXT |  |
| `accepted_by` | TEXT | FK→profiles.id (ON DELETE SET NULL) |
| `created_at` | TEXT | NOT NULL; default now() |

### `household_share_links`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `label` | TEXT |  |
| `expires_at` | TEXT | NOT NULL |
| `revoked_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `last_viewed_at` | TEXT |  |

### `households`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `name` | TEXT |  |
| `owner_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `created_at` | TEXT | NOT NULL; default now() |

### `invites`

_11 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `email` | TEXT | NOT NULL |
| `token` | TEXT | NOT NULL; UNIQUE |
| `invited_by` | TEXT | FK→profiles.id (ON DELETE SET NULL) |
| `expires_at` | TEXT | NOT NULL |
| `redeemed_at` | TEXT |  |
| `redeemed_by` | TEXT | FK→profiles.id (ON DELETE SET NULL) |
| `first_name` | TEXT |  |
| `last_name` | TEXT |  |
| `household_size` | INTEGER |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `merchant_automap_overrides`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `mode` | TEXT | NOT NULL; enum: abstain,auto |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `method_bucket_target_links`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `method` | TEXT | NOT NULL; enum: envelope,zero_based |
| `target_kind` | TEXT | NOT NULL; enum: debt,goal |
| `fixed_amount_cents` | INTEGER |  |
| `active` | INTEGER | NOT NULL; default 1 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `method_category_links`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `method` | TEXT | NOT NULL; enum: envelope,zero_based,fifty_thirty_twenty,custom |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `method_mapping_rules`

_5 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `method` | TEXT | NOT NULL; enum: envelope,zero_based,fifty_thirty_twenty,custom |
| `counterparty_entity_id` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `mfa_recovery_codes`

_5 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `code_hash` | TEXT | NOT NULL |
| `consumed_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default (datetime('now') |

### `net_worth_snapshots`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `month` | TEXT | NOT NULL |
| `net_worth_cents` | INTEGER | NOT NULL |
| `assets_cents` | INTEGER | NOT NULL |
| `debts_cents` | INTEGER | NOT NULL |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

Table constraints: `UNIQUE (user_id, month)`

### `notification_log`

_6 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `notification_type` | TEXT | NOT NULL; enum: mid_month_nudge,win_of_week,monthly_report,reengagement |
| `sent_at` | TEXT | NOT NULL |
| `email_subject` | TEXT |  |
| `resend_message_id` | TEXT |  |

### `notification_preferences`

_20 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; UNIQUE; FK→profiles.id (ON DELETE CASCADE) |
| `nudges_enabled` | INTEGER | NOT NULL; default 1 |
| `nudge_frequency` | TEXT | NOT NULL; default 'weekly'; enum: weekly,biweekly,off |
| `preferred_day` | TEXT | NOT NULL; default 'wednesday' |
| `email_wins_enabled` | INTEGER | NOT NULL; default 1 |
| `email_monthly_report_enabled` | INTEGER | NOT NULL; default 1 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `inapp_monthly_report_enabled` | INTEGER | NOT NULL; default 1 |
| `inapp_plaid_enabled` | INTEGER | NOT NULL; default 1 |
| `inapp_anomaly_enabled` | INTEGER | NOT NULL; default 1 |
| `email_anomaly_enabled` | INTEGER | NOT NULL; default 1 |
| `email_reauth_enabled` | INTEGER | NOT NULL; default 1 |
| `email_bill_reminders_enabled` | INTEGER | NOT NULL; default 1 |
| `newsletter_enabled` | INTEGER | NOT NULL; default 1 |
| `product_updates_enabled` | INTEGER | NOT NULL; default 1 |
| `inapp_budget_alerts_enabled` | INTEGER | NOT NULL; default 1 |
| `budget_alert_threshold_pct` | INTEGER | NOT NULL; default 90; CHECK |
| `weekly_digest_enabled` | INTEGER | NOT NULL; default 1 |

### `onboarding_answers`

_6 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; UNIQUE; FK→profiles.id (ON DELETE CASCADE) |
| `monthly_take_home` | INTEGER | NOT NULL |
| `biggest_stress` | TEXT | NOT NULL; enum: not_enough_month,credit_card_debt,no_emergency_fund, partner_conflict,just_curious |
| `emergency_fund_status` | TEXT | NOT NULL; enum: none,some,one_to_three,three_plus |
| `created_at` | TEXT | NOT NULL; default now() |

### `pay_schedules`

_5 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; UNIQUE; FK→profiles.id (ON DELETE CASCADE) |
| `frequency` | TEXT | NOT NULL; enum: weekly,biweekly,semimonthly,monthly |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `plaid_items`

_14 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `item_id` | TEXT | NOT NULL; UNIQUE |
| `access_token_encrypted` | TEXT | NOT NULL |
| `institution_id` | TEXT |  |
| `institution_name` | TEXT |  |
| `cursor` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'active'; enum: active,needs_reauth,disconnected |
| `last_synced_at` | TEXT |  |
| `last_error` | TEXT |  |
| `last_error_at` | TEXT |  |
| `requires_reauth_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `plaid_orphaned_items`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `plaid_item_id` | TEXT | NOT NULL |
| `user_id` | TEXT | NOT NULL |
| `detected_at` | TEXT | NOT NULL; default now() |
| `subscription_status` | TEXT |  |
| `resolved_at` | TEXT |  |
| `resolution` | TEXT |  |

Table constraints: `UNIQUE (plaid_item_id, detected_at)`

### `planned_cashflow_events`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `household_id` | TEXT |  |
| `kind` | TEXT | NOT NULL; enum: expense,income |
| `label` | TEXT | NOT NULL |
| `amount_cents` | INTEGER | NOT NULL; CHECK |
| `occurs_on` | TEXT | NOT NULL |
| `recurrence` | TEXT | NOT NULL; default 'none'; enum: none,monthly |
| `note` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `profiles`

_51 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `full_name` | TEXT |  |
| `role` | TEXT | NOT NULL; default 'customer'; enum: user,client,customer,coach,admin |
| `status` | TEXT | NOT NULL; default 'active'; enum: invited,active,paused |
| `household_size` | INTEGER |  |
| `monthly_income_cents` | INTEGER |  |
| `coaching_notes` | TEXT |  |
| `invited_by` | TEXT |  |
| `last_active_at` | TEXT |  |
| `onboarding_step` | INTEGER | NOT NULL; default 0 |
| `onboarding_completed_at` | TEXT |  |
| `deletion_requested_at` | TEXT |  |
| `deletion_scheduled_at` | TEXT |  |
| `coach_connection_code` | TEXT | UNIQUE |
| `unsubscribe_token` | TEXT | UNIQUE |
| `notification_prefs` | TEXT | NOT NULL; default '{}' |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `household_id` | TEXT |  |
| `household_role` | TEXT | NOT NULL; default 'member'; enum: owner,member |
| `avatar_r2_key` | TEXT |  |
| `getting_started_dismissed` | INTEGER | NOT NULL; default 0 |
| `terms_accepted_at` | TEXT |  |
| `terms_version` | TEXT |  |
| `privacy_accepted_at` | TEXT |  |
| `privacy_version` | TEXT |  |
| `coach_agreement_accepted_at` | TEXT |  |
| `coach_agreement_version` | TEXT |  |
| `preferred_timezone` | TEXT |  |
| `pretax_401k_cents` | INTEGER |  |
| `pretax_match_cents` | INTEGER |  |
| `pretax_hsa_cents` | INTEGER |  |
| `gross_income_cents` | INTEGER |  |
| `pretax_source` | TEXT |  |
| `terms_accepted_ip` | TEXT |  |
| `privacy_accepted_ip` | TEXT |  |
| `coach_agreement_accepted_ip` | TEXT |  |
| `terms_accepted_ua` | TEXT |  |
| `terms_content_hash` | TEXT |  |
| `privacy_accepted_ua` | TEXT |  |
| `privacy_content_hash` | TEXT |  |
| `coach_agreement_accepted_ua` | TEXT |  |
| `coach_agreement_content_hash` | TEXT |  |
| `email` | TEXT |  |
| `setup_prompted_at` | TEXT |  |
| `setup_completed_migration` | INTEGER | NOT NULL; default 0 |
| `ai_opt_out` | INTEGER | NOT NULL; default 0 |
| `last_active_method` | TEXT |  |
| `reactivated_at` | TEXT |  |
| `reactivation_count` | INTEGER | NOT NULL; default 0 |
| `billing_customer_ref` | TEXT |  |

### `pyf_flagged_transactions`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `flagged_at` | TEXT | NOT NULL; default now() |
| `reviewed_by` | TEXT |  |

### `recurring_overrides`

_11 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `household_id` | TEXT |  |
| `merchant_key` | TEXT | NOT NULL |
| `kind` | TEXT | NOT NULL; enum: exclude, force_include |
| `created_at` | TEXT | NOT NULL; default now() |
| `frequency_months` | INTEGER |  |
| `frequency_days` | INTEGER |  |
| `expected_amount_cents` | INTEGER |  |
| `amount_tolerance_pct` | INTEGER |  |
| `stale_snoozed_until` | TEXT |  |

### `savings_goal_contributions`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `goal_id` | TEXT | NOT NULL; FK→goals.id (ON DELETE CASCADE) |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `amount_cents` | INTEGER | NOT NULL |
| `note` | TEXT |  |
| `contributed_at` | TEXT | NOT NULL; default now() |
| `household_id` | TEXT |  |
| `source_transaction_id` | TEXT |  |
| `applied_via` | TEXT |  |

### `sinking_funds`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `monthly_contribution_cents` | INTEGER | NOT NULL |
| `annual_target_cents` | INTEGER | NOT NULL |
| `saved_to_date_cents` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `sponsored_seats`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `client_user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `status` | TEXT | NOT NULL; default 'active'; enum: active,revoked,lapsed |
| `started_at` | TEXT | NOT NULL; default now() |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `subscriptions`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; UNIQUE; FK→profiles.id (ON DELETE CASCADE) |
| `billing_customer_ref` | TEXT |  |
| `billing_subscription_ref` | TEXT | UNIQUE |
| `plan` | TEXT | NOT NULL; enum: legacy_free,free_trial,monthly,annual |
| `status` | TEXT | NOT NULL; enum: trialing,active,past_due,cancelled,paused |
| `trial_ends_at` | TEXT |  |
| `current_period_ends_at` | TEXT |  |
| `cancelled_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `cancel_at_period_end` | INTEGER | NOT NULL; default 0 |
| `cancel_at` | TEXT |  |
| `entitlement_lost_at` | TEXT |  |
| `plan_tier` | TEXT | NOT NULL; default 'base'; enum: base,plus |

### `tax_inputs`

_11 columns._

| Column | Type | Notes |
|---|---|---|
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `tax_year` | INTEGER | NOT NULL |
| `filing_status` | TEXT | enum: single,mfj,mfs,hoh,qss |
| `agi_cents` | INTEGER |  |
| `mortgage_interest_1098_cents` | INTEGER |  |
| `student_loan_interest_1098e_cents` | INTEGER |  |
| `schedule_c_gross_cents` | INTEGER |  |
| `quarterly_paid_cents` | INTEGER |  |
| `charitable_extra_cents` | INTEGER |  |
| `notes` | TEXT |  |
| `updated_at` | TEXT | NOT NULL; default now() |

Table constraints: `PRIMARY KEY (user_id, tax_year)`

### `transaction_links`

_11 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `household_id` | TEXT |  |
| `pattern_normalized` | TEXT | NOT NULL |
| `entity_id` | TEXT |  |
| `target_kind` | TEXT | NOT NULL; enum: debt,goal,account |
| `target_id` | TEXT | NOT NULL |
| `apply_mode` | TEXT | NOT NULL; default 'full'; enum: full,fixed,principal |
| `fixed_amount_cents` | INTEGER |  |
| `active` | INTEGER | NOT NULL; default 1 |
| `created_at` | TEXT | NOT NULL; default now() |

### `transaction_splits`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `transaction_id` | TEXT | NOT NULL |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `category_id` | TEXT | FK→categories.id (ON DELETE SET NULL) |
| `amount_cents` | INTEGER | NOT NULL |
| `note` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `transactions_sync_queue`

_16 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `plaid_item_id` | TEXT | NOT NULL |
| `user_id` | TEXT |  |
| `trigger` | TEXT | NOT NULL; enum: webhook,reconciliation,manual,initial |
| `webhook_event_id` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'pending'; enum: pending,processing,completed,failed,dead_letter |
| `scheduled_at` | TEXT | NOT NULL; default now() |
| `started_at` | TEXT |  |
| `completed_at` | TEXT |  |
| `attempts` | INTEGER | NOT NULL; default 0 |
| `last_error` | TEXT |  |
| `cursor_before` | TEXT |  |
| `cursor_after` | TEXT |  |
| `stats` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `user_hint_dismissals`

_3 columns._

| Column | Type | Notes |
|---|---|---|
| `user_id` | TEXT | NOT NULL |
| `hint_key` | TEXT | NOT NULL |
| `dismissed_at` | TEXT | NOT NULL; default now() |

Table constraints: `PRIMARY KEY (user_id, hint_key)`

### `weekly_wins`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `win_type` | TEXT | NOT NULL; enum: category,savings,streak,debt,emergency_fund,no_spend,budget_setup |
| `win_title` | TEXT | NOT NULL |
| `win_narrative` | TEXT | NOT NULL |
| `week_start` | TEXT | NOT NULL |
| `email_sent_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

Table constraints: `UNIQUE (user_id, week_start)`

### `zero_based_categories`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `name` | TEXT | NOT NULL |
| `category_group` | TEXT | NOT NULL |
| `monthly_budget_cents` | INTEGER | NOT NULL |
| `sort_order` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `deleted_at` | TEXT |  |

### `zero_based_transaction_mappings`

_4 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL; FK→profiles.id (ON DELETE CASCADE) |
| `category_id` | TEXT | NOT NULL; FK→zero_based_categories.id (ON DELETE CASCADE) |
| `created_at` | TEXT | NOT NULL; default now() |


## `compound-ledger` (`DB_LEDGER`) — 6 tables

<sub>Tables: [account_holdings](#account_holdings) · [recurring_streams](#recurring_streams) · [transaction_monthly_summary](#transaction_monthly_summary) · [transactions](#transactions) · [transactions_fts](#transactions_fts) · [transfer_pairs](#transfer_pairs)</sub>

### `account_holdings`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `household_id` | TEXT |  |
| `account_id` | TEXT | NOT NULL |
| `symbol` | TEXT | NOT NULL |
| `shares` | REAL | NOT NULL; CHECK |
| `cost_basis_cents` | INTEGER |  |
| `notes` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `source` | TEXT |  |
| `plaid_security_id` | TEXT |  |
| `last_synced_at` | TEXT |  |
| `institution_price_cents` | INTEGER |  |
| `institution_value_cents` | INTEGER |  |

### `recurring_streams`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK; default (lower(hex(randomblob(16) |
| `user_id` | TEXT | NOT NULL |
| `account_id` | TEXT | NOT NULL |
| `plaid_stream_id` | TEXT | NOT NULL |
| `stream_type` | TEXT | NOT NULL; enum: outflow, inflow |
| `description` | TEXT | NOT NULL |
| `status` | TEXT | NOT NULL |
| `frequency` | TEXT | NOT NULL |
| `last_amount_cents` | INTEGER | NOT NULL; default 0 |
| `pfc_detailed` | TEXT |  |
| `last_date` | TEXT |  |
| `next_date` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `merchant_entity_id` | TEXT |  |

### `transaction_monthly_summary`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `user_id` | TEXT | NOT NULL |
| `month` | TEXT | NOT NULL |
| `category_key` | TEXT | NOT NULL |
| `txn_count` | INTEGER | NOT NULL |
| `total_cents` | INTEGER | NOT NULL |
| `spend_cents` | INTEGER | NOT NULL |
| `income_cents` | INTEGER | NOT NULL |
| `archived_at` | TEXT | NOT NULL; default now() |

Table constraints: `PRIMARY KEY (user_id, month, category_key)`

### `transactions`

_21 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `account_id` | TEXT | NOT NULL |
| `category_id` | TEXT |  |
| `date` | TEXT | NOT NULL |
| `amount_cents` | INTEGER | NOT NULL |
| `merchant_name` | TEXT |  |
| `merchant_name_normalized` | TEXT |  |
| `ai_confidence` | TEXT | enum: high,medium,low |
| `name` | TEXT | NOT NULL |
| `pending` | INTEGER | NOT NULL; default 0 |
| `notes` | TEXT |  |
| `plaid_transaction_id` | TEXT | UNIQUE |
| `is_manual` | INTEGER | NOT NULL; default 0 |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |
| `merchant_logo_url` | TEXT |  |
| `merchant_entity_id` | TEXT |  |
| `counterparty_entity_id` | TEXT |  |
| `category_source` | TEXT | enum: system,rule,pfc,ai,user |
| `excluded_from_rate` | INTEGER | NOT NULL; default 0 |

### `transactions_fts`

SQLite **FTS5 virtual table** (full-text search index over transactions). Backed by shadow tables (`transactions_fts_config/_content/_data/_docsize/_idx`); not queried directly.

### `transfer_pairs`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `outflow_txn_id` | TEXT |  |
| `inflow_txn_id` | TEXT |  |
| `amount_cents` | INTEGER | NOT NULL |
| `detected_via` | TEXT | NOT NULL; enum: plaid,heuristic,manual |
| `confidence` | TEXT | NOT NULL; enum: high,medium,low |
| `status` | TEXT | NOT NULL; enum: confirmed,suggested,rejected |
| `created_at` | TEXT | NOT NULL; default now() |
| `confirmed_at` | TEXT |  |


## `compound-audit` (`DB_AUDIT`) — 8 tables

<sub>Tables: [audit_log](#audit_log) · [budget_reallocations](#budget_reallocations) · [cost_alert_history](#cost_alert_history) · [email_events](#email_events) · [email_send_counters](#email_send_counters) · [failed_webhooks](#failed_webhooks) · [plaid_item_errors](#plaid_item_errors) · [webhook_events](#webhook_events)</sub>

### `audit_log`

_12 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT |  |
| `action` | TEXT | NOT NULL |
| `target_user_id` | TEXT |  |
| `metadata` | TEXT | NOT NULL; default '{}' |
| `resource_type` | TEXT |  |
| `resource_id` | TEXT |  |
| `ip_address` | TEXT |  |
| `user_agent` | TEXT |  |
| `success` | INTEGER | NOT NULL; default 1 |
| `created_at` | TEXT | NOT NULL; default now() |
| `row_hash` | TEXT |  |

### `budget_reallocations`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `household_id` | TEXT |  |
| `month` | TEXT | NOT NULL |
| `from_category_id` | TEXT | NOT NULL |
| `to_category_id` | TEXT | NOT NULL |
| `amount_cents` | INTEGER | NOT NULL; CHECK |
| `note` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `cost_alert_history`

_6 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `metric` | TEXT | NOT NULL |
| `threshold` | REAL | NOT NULL |
| `observed` | REAL | NOT NULL |
| `period_month` | TEXT | NOT NULL |
| `fired_at` | TEXT | NOT NULL; default now() |

Table constraints: `UNIQUE (metric, threshold, period_month)`

### `email_events`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `resend_id` | TEXT |  |
| `event_type` | TEXT | NOT NULL |
| `recipient` | TEXT | NOT NULL |
| `subject` | TEXT |  |
| `payload` | TEXT |  |
| `occurred_at` | TEXT | NOT NULL |
| `received_at` | TEXT | NOT NULL; default now() |

### `email_send_counters`

_3 columns._

| Column | Type | Notes |
|---|---|---|
| `period_month` | TEXT | PK |
| `count` | INTEGER | NOT NULL; default 0 |
| `updated_at` | TEXT | NOT NULL; default now() |

### `failed_webhooks`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `webhook_event_id` | TEXT |  |
| `source` | TEXT | NOT NULL |
| `payload_hash` | TEXT |  |
| `raw_payload` | TEXT | NOT NULL |
| `attempts` | INTEGER | NOT NULL; default 0 |
| `last_error` | TEXT |  |
| `failed_at` | TEXT | NOT NULL; default now() |
| `admin_notified` | INTEGER | NOT NULL; default 0 |
| `admin_notified_at` | TEXT |  |

### `plaid_item_errors`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `item_id` | TEXT | NOT NULL |
| `user_id` | TEXT | NOT NULL |
| `error_code` | TEXT | NOT NULL |
| `error_message` | TEXT |  |
| `retry_decision` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `webhook_events`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `source` | TEXT | NOT NULL |
| `payload_hash` | TEXT | NOT NULL |
| `webhook_type` | TEXT |  |
| `webhook_code` | TEXT |  |
| `item_id` | TEXT |  |
| `raw_payload` | TEXT | NOT NULL |
| `signature_header` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'received'; enum: received,processing,processed,failed,dead_letter |
| `attempts` | INTEGER | NOT NULL; default 0 |
| `last_attempt_at` | TEXT |  |
| `last_error` | TEXT |  |
| `received_at` | TEXT | NOT NULL; default now() |
| `processed_at` | TEXT |  |
| `flagged_for_review_at` | TEXT |  |

Table constraints: `UNIQUE (source, payload_hash)`


## `compound-sessions` (`DB_SESSIONS`) — 7 tables

<sub>Tables: [client_invitations](#client_invitations) · [coach_action_items](#coach_action_items) · [coach_assignments](#coach_assignments) · [coach_goal_proposals](#coach_goal_proposals) · [coach_meeting_cadences](#coach_meeting_cadences) · [coach_messages](#coach_messages) · [session_notes](#session_notes)</sub>

### `client_invitations`

_12 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `invited_email` | TEXT | NOT NULL |
| `personal_message` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'pending'; enum: pending,accepted,expired,revoked |
| `token` | TEXT | NOT NULL; UNIQUE |
| `expires_at` | TEXT | NOT NULL |
| `accepted_at` | TEXT |  |
| `accepted_by_user_id` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `budget_method` | TEXT |  |
| `allow_client_choice` | INTEGER | NOT NULL; default 0 |

### `coach_action_items`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `client_id` | TEXT | NOT NULL |
| `title` | TEXT | NOT NULL |
| `detail` | TEXT |  |
| `due_date` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'open'; enum: open,done,dismissed |
| `completed_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `coach_assignments`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `client_id` | TEXT | NOT NULL |
| `title` | TEXT | NOT NULL |
| `due_date` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'open'; enum: open,done,dismissed |
| `completed_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `coach_goal_proposals`

_12 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `client_id` | TEXT | NOT NULL |
| `title` | TEXT | NOT NULL |
| `rationale` | TEXT |  |
| `target_cents` | INTEGER | NOT NULL |
| `target_date` | TEXT |  |
| `emoji` | TEXT |  |
| `status` | TEXT | NOT NULL; default 'proposed'; enum: proposed,accepted,declined,withdrawn |
| `accepted_goal_id` | TEXT |  |
| `decided_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `coach_meeting_cadences`

_8 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `client_id` | TEXT | NOT NULL |
| `cadence` | TEXT | NOT NULL; enum: weekly,biweekly,monthly,quarterly,off |
| `next_session_at` | TEXT |  |
| `last_brief_sent_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |

### `coach_messages`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `client_id` | TEXT | NOT NULL |
| `sender_role` | TEXT | NOT NULL; enum: coach,client |
| `body` | TEXT | NOT NULL |
| `read_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `session_notes`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `coach_id` | TEXT | NOT NULL |
| `client_id` | TEXT | NOT NULL |
| `note` | TEXT | NOT NULL |
| `session_date` | TEXT | NOT NULL |
| `created_at` | TEXT | NOT NULL; default now() |
| `updated_at` | TEXT | NOT NULL; default now() |


## `compound-cache` (`DB_CACHE`) — 4 tables

<sub>Tables: [fund_metrics](#fund_metrics) · [fund_metrics_audit](#fund_metrics_audit) · [merchant_intelligence](#merchant_intelligence) · [merchant_intelligence_audit](#merchant_intelligence_audit)</sub>

### `fund_metrics`

_15 columns._

| Column | Type | Notes |
|---|---|---|
| `symbol` | TEXT | PK |
| `name` | TEXT |  |
| `asset_type` | TEXT |  |
| `exchange` | TEXT |  |
| `latest_price_cents` | INTEGER |  |
| `cagr_10y_bps` | INTEGER |  |
| `stdev_10y_bps` | INTEGER |  |
| `expense_ratio_bps` | INTEGER |  |
| `fetch_status` | TEXT | NOT NULL; default 'pending'; enum: pending, ok, failed, disabled |
| `fetch_error` | TEXT |  |
| `hit_count` | INTEGER | NOT NULL; default 0 |
| `priority` | INTEGER | NOT NULL; default 5 |
| `first_seen_at` | TEXT | NOT NULL; default now() |
| `last_refreshed_at` | TEXT |  |
| `updated_at` | TEXT | NOT NULL; default now() |

### `fund_metrics_audit`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `symbol` | TEXT | NOT NULL |
| `endpoint` | TEXT | NOT NULL |
| `outcome` | TEXT | NOT NULL; enum: ok, failed, rate_limited |
| `error` | TEXT |  |
| `latency_ms` | INTEGER |  |
| `called_at` | TEXT | NOT NULL; default now() |

### `merchant_intelligence`

_21 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `raw_description` | TEXT | NOT NULL |
| `normalized_key` | TEXT | NOT NULL |
| `clean_merchant_name` | TEXT |  |
| `logo_url` | TEXT |  |
| `website` | TEXT |  |
| `category_hint` | TEXT |  |
| `category_hint_detail` | TEXT |  |
| `mcc` | TEXT |  |
| `counterparty_name` | TEXT |  |
| `counterparty_type` | TEXT |  |
| `brand_logo_url` | TEXT |  |
| `provider` | TEXT | NOT NULL; default 'plaid_enrich' |
| `enrich_status` | TEXT | NOT NULL; default 'pending'; enum: pending, ok, failed, disabled |
| `enrich_error` | TEXT |  |
| `hit_count` | INTEGER | NOT NULL; default 0 |
| `first_seen_at` | TEXT | NOT NULL; default now() |
| `enriched_at` | TEXT |  |
| `updated_at` | TEXT | NOT NULL; default now() |
| `entity_id` | TEXT |  |
| `counterparty_entity_id` | TEXT |  |

### `merchant_intelligence_audit`

_7 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `merchant_id` | TEXT | NOT NULL; FK→merchant_intelligence.id (ON DELETE CASCADE) |
| `outcome` | TEXT | NOT NULL; enum: ok, failed |
| `error` | TEXT |  |
| `latency_ms` | INTEGER |  |
| `cost_cents` | INTEGER |  |
| `called_at` | TEXT | NOT NULL; default now() |


## `compound-notifs` (`DB_NOTIFS`) — 2 tables

<sub>Tables: [notifications](#notifications) · [push_subscriptions](#push_subscriptions)</sub>

### `notifications`

_10 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `type` | TEXT | NOT NULL; enum: plaid_reauth_required,plaid_sync_failed,plaid_connected, unusual_activity,data_export_ready, account_deletion_scheduled,account_deletion_cancelled, coach_connected,coach_disconnected, subscription_payment_failed,subscription_trial_ending, spending_anomaly,monthly_report,recurring_detected, budget_threshold_warning,budget_threshold_over,system |
| `title` | TEXT | NOT NULL |
| `body` | TEXT |  |
| `action_url` | TEXT |  |
| `metadata` | TEXT |  |
| `read_at` | TEXT |  |
| `dismissed_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

### `push_subscriptions`

_9 columns._

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT | PK |
| `user_id` | TEXT | NOT NULL |
| `endpoint` | TEXT | NOT NULL; UNIQUE |
| `p256dh` | TEXT | NOT NULL |
| `auth` | TEXT | NOT NULL |
| `user_agent` | TEXT |  |
| `failure_count` | INTEGER | NOT NULL; default 0 |
| `last_success_at` | TEXT |  |
| `created_at` | TEXT | NOT NULL; default now() |

