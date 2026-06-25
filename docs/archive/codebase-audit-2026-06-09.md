# Codebase & Database Audit — 2026-06-09

> **ARCHIVED — point-in-time audit (2026-06-09).** Kept for provenance. Facts here may be stale: this predates the Paddle migration (Stripe removed 2026-06-16), the 6-DB split (cache + notifs), and ~30 later migrations. For current state see the code, `specs/`, and `docs/architecture/`. The §1.4 apiError-exemption rationale (webhooks/beacons stay bespoke) is still directionally valid but the route counts are frozen at this date.

Point-in-time audit. Four parts: (1) convention-violation report, (2) complete
ERD across all six D1 databases, (3) migration safety report, (4) missing-index
report, (5) data-consistency (app-enforced FK) report. **No code was changed as
part of this audit** — only specs/CLAUDE.md were lined up with code where they
had drifted (see §1.3).

Conventions audited against: `CLAUDE.md` (active contracts, env rules, dev
guidelines) and `specs/database-and-migrations.md` (query rules, migration
discipline), `specs/security.md`.

---

## 1. Convention-Violation Report

### 1.1 Verified CLEAN (no violations found)

| Convention | Result |
|---|---|
| Never `SELECT *` | 0 hits in `lib/`, `app/`, `src/` (excl. tests). |
| Cursor pagination, not OFFSET | 0 SQL `OFFSET` usages. |
| No `console.log` in production code | 0 hits (only doc comments in `lib/log.ts`, `lib/observability.ts`, `lib/legal/content.ts`). |
| No `any` / undocumented `@ts-ignore` | Every `as any` (5 sites: `app/api/coach/avatar/route.ts:80`, `app/api/coach/brand-logo/route.ts:89`, `app/api/profile/avatar/route.ts:65`, `app/api/dev/seed/route.ts:178,206`) carries an explicit `eslint-disable-next-line @typescript-eslint/no-explicit-any` — documented, compliant. |
| Migration `-- Apply to:` comment | All 85 files carry it within the first 5 lines (the range `scripts/migrate.mjs` scans). |
| Txn-write paths bust `invalidateRecurringCaches` | All transaction-write surfaces call it: web actions (`app/(app)/_actions/transactions.ts`), REST mirrors (`app/api/transactions/route.ts`, `[id]/route.ts`, `bulk/route.ts`), Plaid sync (`lib/plaid/sync.ts`). Export routes are read-only — correctly exempt. |
| ADD COLUMN … NOT NULL always has DEFAULT | All 85 migrations comply. |

### 1.2 Violations — schema reference files lag the live schema

`src/db/schema/*.sql` claim to describe the live schema ("Listed here so the
file describes the live schema for reference" — core.sql:801). They have
drifted. Convention violated in each row: **"Documentation & specs must never
lag the code"** (CLAUDE.md, Development Guidelines). These are also the §3.1
fresh-environment provisioning hazard.

| # | File:Line | Drift | Exact fix |
|---|---|---|---|
| 1 | `src/db/schema/core.sql:559-580` | `notifications` table still defined — dropped from core by migration `0020_notifs_split.sql`; lives in compound-notifs now. | Delete the CREATE TABLE + 2 indexes; leave a pointer comment to `notifs.sql`. |
| 2 | `src/db/schema/core.sql:352-372` | `budget_reallocations` still defined — moved to compound-audit by `0021`/`0021b`. | Delete the block; leave a pointer comment to `audit.sql`. |
| 3 | `src/db/schema/core.sql:281-317` | `categories` missing `household_id TEXT` + `idx_categories_household` (migration 0051). | Add column + partial index to the table definition. |
| 4 | `src/db/schema/core.sql` (budgets:320, goals:335, debts:375, savings_goal_contributions:810) | All four missing `household_id TEXT` + the `*_household_id_idx` indexes (migration 0010). | Add column + index to each. |
| 5 | `src/db/schema/core.sql:18-88` | `profiles` missing `preferred_timezone TEXT` (migration 0044). | Add column. |
| 6 | `src/db/schema/core.sql` | Six migration-created tables absent entirely: `recurring_overrides` (0011/0012/0018/0034/0036), `tax_inputs` (0014), `device_tokens` (0018), `planned_cashflow_events` (0035), `category_targets` (0059), `dismissed_default_rules` (0075). | Append the CREATE TABLE + index blocks (final shapes are in §2 ERD). |
| 7 | `src/db/schema/core.sql:1-5` | Header still says "Source of truth: supabase/types.ts" — Supabase is auth-only post-migration. | Update header comment. |
| 8 | `src/db/schema/ledger.sql` | Missing `recurring_streams` (migrations 0062 + 0063 `merchant_entity_id`). | Append table + 4 indexes. |
| 9 | `src/db/schema/audit.sql` | Missing `budget_reallocations` (migration 0021). | Append table + 3 indexes. |
| 10 | `src/db/schema/notifs.sql` | Missing `push_subscriptions` (migration 0058). | Append table + index. |
| 11 | `src/db/schema/sessions.sql:31` | `session_notes.session_summary_encrypted` still listed with "safe to drop in a future migration" — migration 0069 already dropped it. | Remove the column + stale comment. |
| 12 | `src/db/schema/core.sql:826-843` | goals/coach_profiles extras tracked as commented-out ALTERs while other migration-added columns are folded inline — inconsistent convention; also `brand_color` note is correct but `coach_profiles` body at :158-190 lacks `booking_url`, `avatar_r2_key`, `short_bio`, `public_slug`, `brand_logo_r2_key`, `brand_tagline` inline. | Fold all live columns into the CREATE TABLE bodies; delete the comment-ALTER blocks. |

### 1.3 Spec/CLAUDE.md drift — fixed during this audit

| File | Was | Now (matches code) |
|---|---|---|
| `specs/database-and-migrations.md` | "`-- Apply to:` on line 1 or 2" | First 5 lines (`scripts/migrate.mjs:132` scans `slice(0, 5)`). 9 migrations have it on line 3 and were always accepted. |
| `specs/database-and-migrations.md` | Base schema = `{core,ledger,audit,sessions}.sql` | All six incl. `cache.sql`, `notifs.sql`. |
| `CLAUDE.md` deploy rules | "line 1 or 2" | "first 5 lines". |
| `CLAUDE.md` API-error contract | "~22 legacy routes" | 14 routes remain without `apiError()` (see §1.4). |
| (earlier this session) `CLAUDE.md`, `specs/auth-and-sessions.md`, `docs/app-overview.md` | profile KV cache "30s" | 300s (`lib/subscription.ts:165`). |

### 1.4 `apiError()` adoption status (incremental-migration contract)

14 of 115 `app/api/**/route.ts` files do not import `lib/api-error`. Per the
contract this is allowed for legacy routes ("convert as you touch them"), so
these are **not violations** — listed for tracking. Several will likely never
convert because the response shape is dictated by the caller (provider
webhooks, beacons):

- Probably-permanent exemptions: `webhooks/stripe`, `webhooks/resend`,
  `webhooks/sanity`, `plaid/webhook`, `csp-report`, `vitals`, `health`,
  `internal/account-deletion/step`, `dev/seed`, `r2/[...key]` (binary).
- Genuine remaining conversions: `auth/cf-access-signin`, `auth/ping`,
  `auth/sign-out`, `invites/redeem`.

---

## 2. ERD — all six D1 databases

Notes: D1/SQLite types only (TEXT / INTEGER / REAL). UUIDs are TEXT, booleans
INTEGER 0/1, timestamps ISO-8601 TEXT, JSON as TEXT. `FK` marks a real
`REFERENCES` clause enforced by SQLite; relationships that exist only in app
code are in §5 and the cross-DB diagram. Column lists are the **live** shape
(base schema + all migrations through 0081).

### 2.1 compound-core (binding `DB_CORE`)

```mermaid
erDiagram
  profiles {
    TEXT id PK
    TEXT full_name
    TEXT email "denormalized from Supabase auth (0073)"
    TEXT role "user|client|customer|coach|admin"
    TEXT status "invited|active|paused"
    INTEGER household_size
    INTEGER monthly_income_cents
    INTEGER pretax_401k_cents
    INTEGER pretax_match_cents
    INTEGER pretax_hsa_cents
    INTEGER gross_income_cents
    TEXT pretax_source
    TEXT coaching_notes
    TEXT invited_by
    TEXT last_active_at
    INTEGER onboarding_step
    TEXT onboarding_completed_at
    TEXT deletion_requested_at
    TEXT deletion_scheduled_at
    TEXT coach_connection_code UK
    TEXT unsubscribe_token UK
    TEXT notification_prefs "JSON (deprecated by notification_preferences)"
    TEXT household_id "app-enforced ref households.id"
    TEXT household_role "owner|member"
    TEXT avatar_r2_key
    INTEGER getting_started_dismissed
    TEXT preferred_timezone "(0044)"
    TEXT terms_accepted_at
    TEXT terms_version
    TEXT terms_accepted_ip
    TEXT terms_accepted_ua
    TEXT terms_content_hash
    TEXT privacy_accepted_at
    TEXT privacy_version
    TEXT privacy_accepted_ip
    TEXT privacy_accepted_ua
    TEXT privacy_content_hash
    TEXT coach_agreement_accepted_at
    TEXT coach_agreement_version
    TEXT coach_agreement_accepted_ip
    TEXT coach_agreement_accepted_ua
    TEXT coach_agreement_content_hash
    TEXT created_at
    TEXT updated_at
  }
  user_hint_dismissals {
    TEXT user_id PK "composite PK, no FK"
    TEXT hint_key PK
    TEXT dismissed_at
  }
  invites {
    TEXT id PK
    TEXT email
    TEXT token UK "SHA-256 of raw token"
    TEXT invited_by FK
    TEXT expires_at
    TEXT redeemed_at
    TEXT redeemed_by FK
    TEXT first_name
    TEXT last_name
    INTEGER household_size
    TEXT created_at
  }
  subscriptions {
    TEXT id PK
    TEXT user_id FK,UK
    TEXT stripe_customer_id
    TEXT stripe_subscription_id UK
    TEXT plan "legacy_free|free_trial|monthly|annual"
    TEXT status "trialing|active|past_due|cancelled|paused"
    TEXT trial_ends_at
    TEXT current_period_ends_at
    TEXT cancelled_at
    INTEGER cancel_at_period_end "(0072)"
    TEXT cancel_at
    TEXT created_at
    TEXT updated_at
  }
  coach_profiles {
    TEXT id PK,FK "= profiles.id"
    TEXT display_name
    TEXT bio
    TEXT specialties "JSON array"
    TEXT website
    TEXT email "(0048)"
    TEXT connection_code UK "DEAD - nulled by 0070, reads return NULL"
    TEXT application_status "pending|approved|rejected|withdrawn"
    TEXT application_data
    TEXT approved_at
    TEXT approved_by FK
    TEXT rejected_at
    TEXT rejection_reason
    INTEGER is_accepting_clients
    INTEGER client_limit "DEPRECATED - read from coach_subscriptions"
    TEXT booking_url "(0017)"
    TEXT avatar_r2_key "(0017) directory photo"
    TEXT short_bio "(0017)"
    TEXT public_slug UK "(0029) partial unique"
    TEXT brand_logo_r2_key "(0033)"
    TEXT brand_tagline "(0033; brand_color dropped 0081)"
    TEXT practice_description "(0080)"
    TEXT admin_review_note "(0079)"
    TEXT submitted_at "(0079)"
    TEXT created_at
    TEXT updated_at
  }
  coach_subscriptions {
    TEXT id PK
    TEXT coach_id FK,UK
    TEXT stripe_customer_id
    TEXT stripe_subscription_id UK
    TEXT plan "starter|growth|pro"
    TEXT status "trialing|active|past_due|cancelled|paused"
    INTEGER client_limit
    INTEGER covers_client_subscriptions
    TEXT trial_ends_at
    TEXT current_period_ends_at
    TEXT cancelled_at
    INTEGER cancel_at_period_end "(0072)"
    TEXT cancel_at
    TEXT created_at
    TEXT updated_at
  }
  coach_connections {
    TEXT id PK
    TEXT customer_id FK "unique while status=active"
    TEXT coach_id FK
    TEXT status "pending|active|removed"
    TEXT invited_at
    TEXT accepted_at
    TEXT removed_at
    TEXT created_at
    TEXT updated_at
  }
  coach_access_log {
    TEXT id PK
    TEXT coach_id FK
    TEXT customer_id FK
    TEXT action
    TEXT metadata
    TEXT created_at
  }
  accounts {
    TEXT id PK
    TEXT user_id FK
    TEXT name
    TEXT mask "encrypted (account_mask domain)"
    TEXT type "depository|credit|loan|investment|other"
    TEXT subtype "checking|savings|credit card|auto|mortgage|student|home equity|money market|cd|other"
    TEXT institution_name
    TEXT institution_id
    INTEGER current_balance_cents
    INTEGER available_balance_cents
    INTEGER is_manual
    TEXT plaid_account_id
    TEXT plaid_item_id "app-enforced ref plaid_items.item_id"
    TEXT balance_updated_at
    TEXT created_at
    TEXT updated_at
  }
  categories {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id "(0051) app-enforced ref households.id"
    TEXT name
    TEXT parent_id FK "self-ref"
    TEXT icon
    TEXT color
    INTEGER is_income
    INTEGER is_archived
    INTEGER sort_order
    TEXT tax_line "(0002) nullable deduction tag"
    TEXT kind "(0003) expense|income|transfer|reward|interest - app-enforced"
    TEXT flow_role "(0061) saving|investing|debt_paydown|NULL - app-enforced"
    TEXT created_at
  }
  budgets {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id "(0010)"
    TEXT category_id FK
    TEXT month "YYYY-MM-01; UNIQUE(user,category,month)"
    INTEGER amount_cents
    INTEGER rollover
    INTEGER rollover_cents
    TEXT created_at
    TEXT updated_at
  }
  goals {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id "(0010)"
    TEXT account_id FK
    TEXT name
    TEXT type "savings|emergency_fund|sinking_fund|debt_payoff"
    INTEGER target_amount_cents
    INTEGER current_amount_cents
    TEXT target_date
    TEXT status "active|completed|paused"
    TEXT emoji "(0017)"
    TEXT color "(0017) NOT NULL DEFAULT #10B981"
    INTEGER is_family_visible "(0017)"
    TEXT archived_at "(0017)"
    INTEGER starting_balance_cents "(0024)"
    TEXT created_at
    TEXT updated_at
  }
  debts {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id "(0010)"
    TEXT account_id FK
    TEXT name
    TEXT type "credit_card|student_loan|auto|mortgage|personal|medical|other"
    INTEGER balance_cents
    INTEGER original_balance_cents
    INTEGER apr_basis_points
    INTEGER min_payment_cents
    TEXT payoff_strategy "avalanche|snowball"
    INTEGER starting_balance_cents "(0053)"
    TEXT treatment "(0074) auto|payoff|strategic"
    TEXT created_at
    TEXT updated_at
  }
  debt_payments {
    TEXT id PK
    TEXT debt_id FK
    TEXT user_id FK
    TEXT household_id
    INTEGER amount_cents
    TEXT note
    TEXT source_transaction_id "(0057) UK partial; ref ledger plaid_transaction_id"
    TEXT paid_at
  }
  net_worth_snapshots {
    TEXT id PK
    TEXT user_id FK
    TEXT month "UNIQUE(user,month)"
    INTEGER net_worth_cents
    INTEGER assets_cents
    INTEGER debts_cents
    TEXT created_at
    TEXT updated_at
  }
  category_rules {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id "(0013)"
    TEXT pattern
    TEXT pattern_normalized "(0013)"
    TEXT match_type "contains|startsWith|exact"
    TEXT category_id FK
    INTEGER amount_cents "(0019) NULL = any amount"
    TEXT entity_id "(0024/0040) Plaid Enrich entity"
    TEXT counterparty_entity_id "(0024/0040)"
    TEXT created_at
  }
  transaction_links {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id
    TEXT pattern_normalized
    TEXT entity_id
    TEXT target_kind "debt|goal|account"
    TEXT target_id "polymorphic - app-enforced"
    TEXT apply_mode "full|fixed|principal"
    INTEGER fixed_amount_cents
    INTEGER active
    TEXT created_at
  }
  transaction_splits {
    TEXT id PK
    TEXT transaction_id "CROSS-DB ref ledger.transactions"
    TEXT user_id FK
    TEXT category_id FK
    INTEGER amount_cents
    TEXT note
    TEXT created_at
  }
  plaid_items {
    TEXT id PK
    TEXT user_id FK
    TEXT item_id UK
    TEXT access_token_encrypted "AES-256-GCM"
    TEXT institution_id
    TEXT institution_name
    TEXT cursor "encrypted (plaid_cursor domain)"
    TEXT status "active|needs_reauth|disconnected"
    TEXT last_synced_at
    TEXT last_error
    TEXT last_error_at
    TEXT requires_reauth_at
    TEXT created_at
    TEXT updated_at
  }
  plaid_orphaned_items {
    TEXT id PK
    TEXT plaid_item_id "no FK"
    TEXT user_id "no FK"
    TEXT detected_at "UNIQUE(plaid_item_id,detected_at)"
    TEXT subscription_status
    TEXT resolved_at
    TEXT resolution
  }
  data_exports {
    TEXT id PK
    TEXT user_id FK
    TEXT format "json|csv"
    TEXT status "pending|processing|completed|failed|dead_letter"
    TEXT requested_at
    TEXT started_at
    TEXT completed_at
    INTEGER attempts
    TEXT last_error
    TEXT row_counts
    TEXT recipient_email
    TEXT file_url
    INTEGER file_size_bytes
  }
  transactions_sync_queue {
    TEXT id PK
    TEXT plaid_item_id "no FK"
    TEXT user_id "no FK"
    TEXT trigger "webhook|reconciliation|manual|initial"
    TEXT webhook_event_id
    TEXT status "pending|processing|completed|failed|dead_letter"
    TEXT scheduled_at
    TEXT started_at
    TEXT completed_at
    INTEGER attempts
    TEXT last_error
    TEXT cursor_before
    TEXT cursor_after
    TEXT stats
    TEXT created_at
    TEXT updated_at
  }
  onboarding_answers {
    TEXT id PK
    TEXT user_id FK,UK
    INTEGER monthly_take_home
    TEXT biggest_stress "not_enough_month|credit_card_debt|no_emergency_fund|partner_conflict|just_curious"
    TEXT emergency_fund_status "none|some|one_to_three|three_plus"
    TEXT created_at
  }
  households {
    TEXT id PK
    TEXT name
    TEXT owner_id FK
    TEXT created_at
  }
  household_invitations {
    TEXT id PK
    TEXT household_id FK
    TEXT invited_email
    TEXT invited_by FK
    TEXT token UK "SHA-256 of raw"
    TEXT expires_at
    TEXT accepted_at
    TEXT accepted_by FK
    TEXT created_at
  }
  household_share_links {
    TEXT id PK "UUID doubles as share token"
    TEXT user_id FK
    TEXT label
    TEXT expires_at
    TEXT revoked_at
    TEXT created_at
    TEXT last_viewed_at
  }
  budget_health_scores {
    TEXT id PK
    TEXT user_id FK
    INTEGER score "0-100"
    TEXT score_date "UNIQUE(user,score_date)"
    TEXT components "JSON"
    TEXT narrative
    TEXT created_at
  }
  notification_preferences {
    TEXT id PK
    TEXT user_id FK,UK
    INTEGER nudges_enabled
    TEXT nudge_frequency "weekly|biweekly|off"
    TEXT preferred_day
    INTEGER email_wins_enabled
    INTEGER email_monthly_report_enabled
    INTEGER inapp_plaid_enabled "(0054)"
    INTEGER inapp_anomaly_enabled "(0054)"
    INTEGER email_anomaly_enabled "(0054)"
    INTEGER email_reauth_enabled "(0054)"
    INTEGER email_bill_reminders_enabled "(0054)"
    INTEGER inapp_monthly_report_enabled "(0056)"
    INTEGER newsletter_enabled "(0054)"
    INTEGER product_updates_enabled "(0054)"
    INTEGER inapp_budget_alerts_enabled "(0076)"
    INTEGER budget_alert_threshold_pct "(0076) 50-100"
    TEXT created_at
    TEXT updated_at
  }
  notification_log {
    TEXT id PK
    TEXT user_id FK
    TEXT notification_type "mid_month_nudge|win_of_week|monthly_report|reengagement"
    TEXT sent_at
    TEXT email_subject
    TEXT resend_message_id
  }
  weekly_wins {
    TEXT id PK
    TEXT user_id FK
    TEXT win_type "category|savings|streak|debt|emergency_fund|no_spend|budget_setup"
    TEXT win_title
    TEXT win_narrative
    TEXT week_start "UNIQUE(user,week_start)"
    TEXT email_sent_at
    TEXT created_at
  }
  pay_schedules {
    TEXT id PK
    TEXT user_id FK,UK
    TEXT frequency "weekly|biweekly|semimonthly|monthly"
    TEXT anchor_date
    INTEGER amount_cents
    TEXT created_at
    TEXT updated_at
  }
  savings_goal_contributions {
    TEXT id PK
    TEXT goal_id FK
    TEXT user_id FK
    TEXT household_id "(0010)"
    INTEGER amount_cents
    TEXT note
    TEXT source_transaction_id "(0057) UK partial"
    TEXT contributed_at
  }
  mfa_recovery_codes {
    TEXT id PK
    TEXT user_id FK
    TEXT code_hash "PBKDF2"
    TEXT consumed_at
    TEXT created_at
  }
  active_sessions {
    TEXT id PK
    TEXT user_id FK
    TEXT supabase_sid
    TEXT ip
    TEXT user_agent
    TEXT device_label
    TEXT created_at
    TEXT last_active_at
    TEXT revoked_at
  }
  recurring_overrides {
    TEXT id PK
    TEXT user_id "no FK"
    TEXT household_id
    TEXT merchant_key "UNIQUE(scope,merchant_key)"
    TEXT kind "exclude|force_include"
    INTEGER frequency_months "(0012)"
    INTEGER frequency_days "(0018)"
    INTEGER expected_amount_cents "(0034)"
    INTEGER amount_tolerance_pct "(0034)"
    TEXT stale_snoozed_until "(0036)"
    TEXT created_at
  }
  tax_inputs {
    TEXT user_id PK,FK "composite PK(user_id,tax_year)"
    INTEGER tax_year PK
    TEXT filing_status "single|mfj|mfs|hoh|qss"
    INTEGER agi_cents
    INTEGER mortgage_interest_1098_cents
    INTEGER student_loan_interest_1098e_cents
    INTEGER schedule_c_gross_cents
    INTEGER quarterly_paid_cents
    INTEGER charitable_extra_cents
    TEXT notes
    TEXT updated_at
  }
  device_tokens {
    TEXT id PK
    TEXT user_id FK
    TEXT platform "ios|android; UNIQUE(user,platform,token)"
    TEXT token
    TEXT app_version
    TEXT created_at
    TEXT last_seen_at
  }
  planned_cashflow_events {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id
    TEXT kind "expense|income"
    TEXT label
    INTEGER amount_cents "CHECK > 0"
    TEXT occurs_on "YYYY-MM-DD"
    TEXT recurrence "none|monthly"
    TEXT note
    TEXT created_at
  }
  category_targets {
    TEXT id PK
    TEXT user_id FK
    TEXT household_id
    TEXT category_id "no FK; UNIQUE(scope,category_id)"
    INTEGER target_cents
    TEXT target_date
    TEXT note
    TEXT created_at
    TEXT updated_at
  }
  dismissed_default_rules {
    TEXT user_id PK,FK "composite PK(user_id,pattern)"
    TEXT pattern PK
    TEXT created_at
  }

  profiles ||--o| subscriptions : "user_id"
  profiles ||--o| coach_profiles : "id"
  profiles ||--o| coach_subscriptions : "coach_id"
  profiles ||--o{ coach_connections : "customer_id / coach_id"
  profiles ||--o{ coach_access_log : "coach_id / customer_id"
  profiles ||--o{ accounts : "user_id"
  profiles ||--o{ categories : "user_id"
  profiles ||--o{ budgets : "user_id"
  profiles ||--o{ goals : "user_id"
  profiles ||--o{ debts : "user_id"
  profiles ||--o{ debt_payments : "user_id"
  profiles ||--o{ net_worth_snapshots : "user_id"
  profiles ||--o{ category_rules : "user_id"
  profiles ||--o{ transaction_links : "user_id"
  profiles ||--o{ transaction_splits : "user_id"
  profiles ||--o{ plaid_items : "user_id"
  profiles ||--o{ data_exports : "user_id"
  profiles ||--o| onboarding_answers : "user_id"
  profiles ||--o{ households : "owner_id"
  profiles ||--o{ household_invitations : "invited_by / accepted_by"
  profiles ||--o{ household_share_links : "user_id"
  profiles ||--o{ budget_health_scores : "user_id"
  profiles ||--o| notification_preferences : "user_id"
  profiles ||--o{ notification_log : "user_id"
  profiles ||--o{ weekly_wins : "user_id"
  profiles ||--o| pay_schedules : "user_id"
  profiles ||--o{ savings_goal_contributions : "user_id"
  profiles ||--o{ mfa_recovery_codes : "user_id"
  profiles ||--o{ active_sessions : "user_id"
  profiles ||--o{ tax_inputs : "user_id"
  profiles ||--o{ device_tokens : "user_id"
  profiles ||--o{ planned_cashflow_events : "user_id"
  profiles ||--o{ category_targets : "user_id"
  profiles ||--o{ dismissed_default_rules : "user_id"
  profiles ||--o{ invites : "invited_by / redeemed_by"
  households ||--o{ household_invitations : "household_id"
  households }o--o{ profiles : "household_id (app-enforced)"
  categories ||--o{ categories : "parent_id"
  categories ||--o{ budgets : "category_id"
  categories ||--o{ category_rules : "category_id"
  categories ||--o{ transaction_splits : "category_id"
  accounts ||--o{ goals : "account_id"
  accounts ||--o{ debts : "account_id"
  goals ||--o{ savings_goal_contributions : "goal_id"
  debts ||--o{ debt_payments : "debt_id"
  plaid_items }o--o{ accounts : "plaid_item_id (app-enforced)"
```

### 2.2 compound-ledger (binding `DB_LEDGER`, shardable via `lib/db/ledger-router.ts`)

```mermaid
erDiagram
  transactions {
    TEXT id PK
    TEXT user_id "CROSS-DB ref core.profiles"
    TEXT account_id "CROSS-DB ref core.accounts"
    TEXT category_id "CROSS-DB ref core.categories"
    TEXT date "YYYY-MM-DD"
    INTEGER amount_cents "Plaid sign: positive = outflow"
    TEXT merchant_name
    TEXT merchant_name_normalized
    TEXT ai_confidence "high|medium|low"
    TEXT category_source "(0043) system|rule|pfc|ai|user|NULL"
    TEXT merchant_logo_url "(0015)"
    TEXT merchant_entity_id "(0041)"
    TEXT counterparty_entity_id "(0041)"
    TEXT name
    INTEGER pending
    TEXT notes
    TEXT plaid_transaction_id UK
    INTEGER is_manual
    INTEGER excluded_from_rate "(0067)"
    TEXT created_at
    TEXT updated_at
  }
  transactions_fts {
    TEXT name "FTS5 virtual table, sync via 3 triggers"
    TEXT merchant_name
    TEXT user_id "UNINDEXED"
    TEXT transaction_id "UNINDEXED"
  }
  transaction_monthly_summary {
    TEXT user_id PK "composite PK(user_id,month,category_key)"
    TEXT month PK "YYYY-MM"
    TEXT category_key PK "category_id or __uncat__"
    INTEGER txn_count
    INTEGER total_cents
    INTEGER spend_cents
    INTEGER income_cents
    TEXT archived_at
  }
  transfer_pairs {
    TEXT id PK
    TEXT user_id
    TEXT outflow_txn_id "same-DB ref transactions, no FK"
    TEXT inflow_txn_id "same-DB ref transactions, no FK"
    INTEGER amount_cents
    TEXT detected_via "plaid|heuristic|manual"
    TEXT confidence "high|medium|low"
    TEXT status "confirmed|suggested|rejected"
    TEXT created_at
    TEXT confirmed_at
  }
  account_holdings {
    TEXT id PK
    TEXT user_id
    TEXT household_id
    TEXT account_id "CROSS-DB ref core.accounts; UNIQUE(account,symbol)"
    TEXT symbol
    REAL shares "CHECK > 0"
    INTEGER cost_basis_cents
    TEXT notes
    TEXT source "(0042) plaid|NULL"
    TEXT plaid_security_id "(0042)"
    TEXT last_synced_at "(0042)"
    INTEGER institution_price_cents "(0042)"
    INTEGER institution_value_cents "(0042)"
    TEXT created_at
    TEXT updated_at
  }
  recurring_streams {
    TEXT id PK
    TEXT user_id "UNIQUE(user_id,plaid_stream_id)"
    TEXT account_id "CROSS-DB ref core.accounts"
    TEXT plaid_stream_id
    TEXT stream_type "outflow|inflow"
    TEXT merchant_name
    TEXT description
    TEXT status "MATURE|EARLY_DETECTION|UNKNOWN|TOMBSTONED"
    TEXT frequency "WEEKLY|BIWEEKLY|SEMI_MONTHLY|MONTHLY|ANNUALLY|UNKNOWN"
    INTEGER average_amount_cents
    INTEGER last_amount_cents
    TEXT pfc_primary
    TEXT pfc_detailed
    TEXT first_date
    TEXT last_date
    TEXT next_date
    TEXT merchant_entity_id "(0063)"
    TEXT raw_json
    TEXT created_at
    TEXT updated_at
  }
  transactions ||--o| transactions_fts : "trigger-synced"
  transactions ||--o| transfer_pairs : "outflow/inflow_txn_id (app-enforced)"
```

### 2.3 compound-audit (binding `DB_AUDIT`)

```mermaid
erDiagram
  audit_log {
    TEXT id PK
    TEXT user_id "nullable; CROSS-DB ref core.profiles"
    TEXT action
    TEXT target_user_id
    TEXT metadata "JSON"
    TEXT resource_type
    TEXT resource_id
    TEXT ip_address
    TEXT user_agent
    INTEGER success
    TEXT created_at
    TEXT prev_hash "(0006) hash chain"
    TEXT row_hash "(0006)"
  }
  webhook_events {
    TEXT id PK
    TEXT source "plaid|stripe|resend|sanity; UNIQUE(source,payload_hash)"
    TEXT payload_hash
    TEXT webhook_type
    TEXT webhook_code
    TEXT item_id "CROSS-DB ref core.plaid_items.item_id"
    TEXT raw_payload
    TEXT signature_header
    TEXT status "received|processing|processed|failed|dead_letter"
    INTEGER attempts
    TEXT last_attempt_at
    TEXT last_error
    TEXT received_at
    TEXT processed_at
    TEXT flagged_for_review_at "(0005)"
  }
  plaid_item_errors {
    TEXT id PK
    TEXT item_id
    TEXT user_id
    TEXT error_code
    TEXT error_message
    TEXT retry_decision "retried|skipped|user_notified"
    TEXT created_at
  }
  email_events {
    TEXT id PK
    TEXT resend_id
    TEXT event_type "delivered|bounced|complained|opened|clicked"
    TEXT recipient
    TEXT subject
    TEXT payload
    TEXT occurred_at
    TEXT received_at
  }
  email_send_counters {
    TEXT period_month PK "YYYY-MM"
    INTEGER count
    TEXT updated_at
  }
  cost_alert_history {
    TEXT id PK
    TEXT metric "UNIQUE(metric,threshold,period_month)"
    REAL threshold
    REAL observed
    TEXT period_month
    TEXT fired_at
  }
  failed_webhooks {
    TEXT id PK
    TEXT webhook_event_id "ref webhook_events, no FK"
    TEXT source
    TEXT payload_hash
    TEXT raw_payload
    INTEGER attempts
    TEXT last_error
    TEXT failed_at
    INTEGER admin_notified
    TEXT admin_notified_at
  }
  budget_reallocations {
    TEXT id PK "(0021, moved from core)"
    TEXT user_id "CROSS-DB ref core.profiles"
    TEXT household_id
    TEXT month
    TEXT from_category_id "CROSS-DB ref core.categories"
    TEXT to_category_id "CROSS-DB ref core.categories"
    INTEGER amount_cents "CHECK > 0"
    TEXT note
    TEXT created_at
  }
  webhook_events ||--o{ failed_webhooks : "webhook_event_id (app-enforced)"
```

### 2.4 compound-sessions (binding `DB_SESSIONS`)

```mermaid
erDiagram
  session_notes {
    TEXT id PK
    TEXT coach_id "CROSS-DB ref core.profiles"
    TEXT client_id "CROSS-DB ref core.profiles"
    TEXT note "AES-256-GCM ciphertext (coaching_notes domain)"
    TEXT session_date "YYYY-MM-DD"
    TEXT created_at
    TEXT updated_at
  }
  client_invitations {
    TEXT id PK
    TEXT coach_id
    TEXT invited_email
    TEXT personal_message
    TEXT status "pending|accepted|expired|revoked"
    TEXT token UK "SHA-256 of raw"
    TEXT expires_at
    TEXT accepted_at
    TEXT accepted_by_user_id
    TEXT created_at
  }
  coach_action_items {
    TEXT id PK
    TEXT coach_id
    TEXT client_id
    TEXT title
    TEXT detail
    TEXT due_date
    TEXT status "open|done|dismissed"
    TEXT completed_at
    TEXT created_at
    TEXT updated_at
  }
  coach_messages {
    TEXT id PK
    TEXT coach_id
    TEXT client_id
    TEXT sender_role "coach|client"
    TEXT body "plaintext by design (0030)"
    TEXT read_at
    TEXT created_at
  }
  coach_goal_proposals {
    TEXT id PK
    TEXT coach_id
    TEXT client_id
    TEXT title
    TEXT rationale
    INTEGER target_cents
    TEXT target_date
    TEXT emoji
    TEXT status "proposed|accepted|declined|withdrawn"
    TEXT accepted_goal_id "CROSS-DB ref core.goals"
    TEXT decided_at
    TEXT created_at
  }
  coach_meeting_cadences {
    TEXT id PK
    TEXT coach_id "UNIQUE(coach_id,client_id)"
    TEXT client_id
    TEXT cadence "weekly|biweekly|monthly|quarterly|off"
    TEXT next_session_at
    TEXT last_brief_sent_at
    TEXT created_at
    TEXT updated_at
  }
```

### 2.5 compound-cache (binding `DB_CACHE`, global non-user data)

```mermaid
erDiagram
  merchant_intelligence {
    TEXT id PK "16-char SHA-256 prefix of normalized description"
    TEXT raw_description
    TEXT normalized_key
    TEXT clean_merchant_name
    TEXT logo_url
    TEXT website
    TEXT category_hint
    TEXT category_hint_detail
    TEXT mcc
    TEXT counterparty_name
    TEXT counterparty_type
    TEXT brand_logo_url
    TEXT entity_id "(0039)"
    TEXT counterparty_entity_id "(0039)"
    TEXT provider
    TEXT enrich_status "pending|ok|failed|disabled"
    TEXT enrich_error
    INTEGER hit_count
    TEXT first_seen_at
    TEXT enriched_at
    TEXT updated_at
  }
  merchant_intelligence_audit {
    TEXT id PK
    TEXT merchant_id FK "ON DELETE CASCADE"
    TEXT outcome "ok|failed"
    TEXT error
    INTEGER latency_ms
    INTEGER cost_cents
    TEXT called_at
  }
  fund_metrics {
    TEXT symbol PK
    TEXT name
    TEXT asset_type "etf|mutual_fund|stock|index|crypto"
    TEXT exchange
    INTEGER latest_price_cents
    INTEGER cagr_10y_bps
    INTEGER stdev_10y_bps
    INTEGER expense_ratio_bps
    TEXT fetch_status "pending|ok|failed|disabled"
    TEXT fetch_error
    INTEGER hit_count
    INTEGER priority "1 user-requested, 5 backfill, 9 refresh"
    TEXT first_seen_at
    TEXT last_refreshed_at
    TEXT updated_at
  }
  fund_metrics_audit {
    TEXT id PK
    TEXT symbol
    TEXT endpoint "quote|historical|search"
    TEXT outcome "ok|failed|rate_limited"
    TEXT error
    INTEGER latency_ms
    TEXT called_at
  }
  merchant_intelligence ||--o{ merchant_intelligence_audit : "merchant_id"
```

### 2.6 compound-notifs (binding `DB_NOTIFS`)

```mermaid
erDiagram
  notifications {
    TEXT id PK
    TEXT user_id "CROSS-DB ref core.profiles (FK dropped on split)"
    TEXT type "16 values incl plaid_*, spending_anomaly, monthly_report, recurring_detected, budget_threshold_warning, budget_threshold_over, system"
    TEXT title
    TEXT body
    TEXT action_url
    TEXT metadata
    TEXT read_at
    TEXT dismissed_at
    TEXT created_at
  }
  push_subscriptions {
    TEXT id PK "(0058)"
    TEXT user_id "CROSS-DB ref core.profiles"
    TEXT endpoint UK
    TEXT p256dh
    TEXT auth
    TEXT user_agent
    INTEGER failure_count
    TEXT last_success_at
    TEXT created_at
  }
```

### 2.7 Cross-database relationships (app-enforced only — D1 cannot FK across DBs)

```mermaid
flowchart LR
  subgraph core
    profiles; accounts; categories; goals; plaid_items
  end
  subgraph ledger
    transactions; account_holdings; recurring_streams; transfer_pairs
  end
  subgraph sessions
    session_notes; coach_goal_proposals
  end
  subgraph audit
    audit_log; webhook_events; budget_reallocations
  end
  subgraph notifs
    notifications; push_subscriptions
  end
  transactions -- user_id --> profiles
  transactions -- account_id --> accounts
  transactions -- category_id --> categories
  account_holdings -- account_id --> accounts
  recurring_streams -- account_id --> accounts
  core_transaction_splits[core.transaction_splits] -- transaction_id --> transactions
  core_debt_payments[core.debt_payments] -- source_transaction_id --> transactions
  session_notes -- coach_id/client_id --> profiles
  coach_goal_proposals -- accepted_goal_id --> goals
  audit_log -- user_id --> profiles
  webhook_events -- item_id --> plaid_items
  budget_reallocations -- user_id/category ids --> categories
  notifications -- user_id --> profiles
  push_subscriptions -- user_id --> profiles
```

---

## 3. Migration Safety Report

All 85 files in `src/db/migrations/` reviewed. **Good news:** every
`ADD COLUMN … NOT NULL` carries a `DEFAULT`, so no migration fails the SQLite
"NOT NULL without default on non-empty table" rule. Findings:

### 3.1 HIGH — fresh-environment provisioning will fail on duplicate columns

The base schema files already contain columns/tables that numbered migrations
also add. On an **existing** env this is invisible (migrations are recorded in
`schema_migrations`). On a **fresh** env provisioned from `src/db/schema/*.sql`,
`npm run migrate` replays all 85 files against an empty `schema_migrations` and
dies immediately:

- `0001_households.sql:8` — `ALTER TABLE profiles ADD COLUMN household_id` →
  **`duplicate column name: household_id`** (already in `core.sql:51`).
- Same class: 0002 (tax_line), 0003 (kind), 0004 (avatar_r2_key), 0061
  (flow_role), 0072 (cancel_at_period_end), 0073 (email), 0074 (treatment) …
  essentially every ALTER-based migration whose column was folded back into the
  schema file.

`ALTER TABLE ADD COLUMN` has no `IF NOT EXISTS` in SQLite, so this cannot be
made idempotent in SQL. The two coherent provisioning recipes are: (a) schema
files only + pre-seed `schema_migrations` with all 85 filenames, or (b) empty
DB + migrations only (which fails differently — migrations assume base tables
exist). **Neither recipe is currently documented.** Recommend documenting (a)
in `specs/database-and-migrations.md` and keeping schema files current (§1.2).

### 3.2 MEDIUM — `notifications` rebuild migrations are not re-runnable

`0052`, `0055`, `0064`, `0077` each do:
`CREATE TABLE notifications_new` (no `IF NOT EXISTS`) → `INSERT INTO … SELECT *`
→ `DROP TABLE notifications` → `RENAME`. Two hazards on a non-empty DB:

1. If the `INSERT … SELECT *` fails mid-file (e.g. an existing row's `type`
   isn't in the new CHECK list — exactly what these migrations change), the
   file aborts **after** `notifications_new` exists. Old data is intact, but a
   re-run fails on `table notifications_new already exists` and requires a
   manual `DROP TABLE notifications_new` before retry.
2. `SELECT *` couples the copy to exact column order — safe only because the
   rebuild reproduces the column list verbatim. A future rebuild that reorders
   columns would silently shuffle data.

### 3.3 MEDIUM — destructive DROP COLUMNs with no fallback

| Migration | Drops | Risk |
|---|---|---|
| `0080_practice_description.sql` | `coach_profiles.credential_type/_other_description/_attestation/_attested_at/_attested_ip/_attested_ua` | **Permanent loss of attestation evidence** (timestamps/IP/UA collected from real applicants under 0079). No export-before-drop step in the file. If any applicant attested between 0079 and 0080 deploys, that consent evidence is gone. |
| `0027_drop_transactions_category_text.sql` | `transactions.category` | Intentional (denormalized text diverged from FK); documented in-file. |
| `0069_drop_session_summary_encrypted.sql` | `session_notes.session_summary_encrypted` | Documented as never-written scaffolding. Low risk. |
| `0081_drop_coach_brand_color.sql` | `coach_profiles.brand_color` | Cosmetic; rationale documented. Low risk. |

### 3.4 LOW — historical/numbering notes

- Duplicate numbers `0018`, `0019` (two files each) + suffixed `0021b`,
  `0050b`, `0051b` — already documented in the spec as "do not add more".
- `0065` does not exist (numbering gap) — harmless, but worth knowing it's not
  a missing file.
- Unique indexes created over pre-existing data (`0013`, `0019`, `0040`,
  `0057`) relied on dedup passes (`0045`) or partial predicates; all applied
  cleanly in both envs — no action, but the pattern (CREATE UNIQUE INDEX on a
  populated table without an in-file dedup) failed-safe only by luck in 0040.

---

## 4. Missing-Index Report

Method: every `.prepare(` SQL site in `lib/`, `app/`, `src/workers/` was
checked against the index list per table. The schema's own conventions
(composite `(user_id, time)` leading, FK indexes, partial indexes for nullable
lookups) are followed almost everywhere. Findings:

### 4.1 HIGH at scale — cross-user date scans on `transactions` (no date-leading index)

Every index on `transactions` leads with `user_id`, `account_id`, or
`plaid_transaction_id`. Four daily-cron queries filter by `date` alone and
therefore full-scan the ledger (per shard) every day:

| Site | Query shape |
|---|---|
| `src/workers/cron/daily.ts:266` | `SELECT user_id FROM transactions WHERE date >= ? GROUP BY user_id HAVING COUNT(*) >= 2` (transfer-pair fan-out) |
| `src/workers/cron/daily.ts:385` | `… WHERE date >= ?` (same pattern, different consumer) |
| `src/workers/cron/daily.ts:763` | `SELECT user_id, substr(date,1,7) FROM transactions WHERE date < ? GROUP BY …` (archive batch) |
| `src/workers/cron/daily.ts:798` | Same predicate for the backlog count |

At today's volume this is fine; at 10⁶+ rows it's 4 full scans/day inside a
10s-CPU-capped worker. **Exact fix:** one migration on compound-ledger —
`CREATE INDEX idx_transactions_date_user ON transactions(date, user_id);`
serves all four (range on `date`, then `user_id` available for the GROUP BY).

### 4.2 LOW — accepted/benign patterns (no action)

- `fund_metrics` typeahead `LIKE` (`lib/funds/intelligence.ts:169`): documented
  in `cache.sql` as acceptable to ~200k rows.
- `subscriptions.trial_ends_at LIKE 'YYYY-MM-DD%'` (`trial-emails.ts:98`):
  filtered by the indexed `status='trialing'` first; residual scan is tiny.
- `notification_log.email_subject LIKE 'reengage:%'` (`stale-items.ts:208`,
  `trial-emails.ts:58`): residual filter after the
  `(user_id, notification_type, sent_at)` index prefix.
- Stale-user sweep (`stale-items.ts:66`): keyset-paginates on
  `plaid_items.item_id` (unique index) and hits `profiles` by PK; the
  un-indexed `last_active_at` predicate is residual per page. Fine.
- `plaid_items.item_id NOT LIKE 'demo-%'` (`reconciliation.ts`): residual on
  an already-indexed `status` filter.
- `debt_payments.household_id` / `transaction_splits` household reads: no
  household index, but all observed queries go through user-id scoping first.

### 4.3 Index-convention compliance

Spot-checked all six DBs: every owned-data table has its `(user_id, <time>)`
composite, FK columns are indexed, and nullable lookups use partial indexes
(`WHERE … IS NOT NULL`) exactly as `specs/database-and-migrations.md`
prescribes. The only systematic gap is the `date`-leading case in §4.1, which
the convention list doesn't cover (it's a cross-user pattern, not user-scoped).

---

## 5. Data-Consistency Report (relationships enforced only in app code)

D1 cannot enforce FKs across databases, so the six-DB split makes a large
app-enforced surface **by design**. Risk ranking is about what breaks when a
bug or direct `wrangler d1 execute` bypasses the app layer.

### 5.1 Cross-database references (cannot be schema-enforced)

| Child → Parent | Integrity mechanism today | Risk if bypassed |
|---|---|---|
| `ledger.transactions.user_id/account_id/category_id` → core | All writes via `lib/plaid/sync.ts` + `lib/mutations/`; account deletion sweeps ledger in the AccountDeletionWorkflow | Orphaned txns count toward nothing visible (queries are user-scoped), but inflate storage + archive work |
| `core.transaction_splits.transaction_id` → ledger.transactions | Split/un-split helpers keep parent + splits in lockstep | Orphaned splits silently distort category math (splits are attached in `page.tsx` by id) |
| `core.debt_payments.source_transaction_id` / `core.savings_goal_contributions.source_transaction_id` → ledger `plaid_transaction_id` | Partial UNIQUE index gives idempotency; no existence check on read | Dangling pointer is cosmetic (drill-down link 404s) |
| `sessions.*.coach_id/client_id` → core.profiles | `assertCoachAccess` double-scoping on every read/write | Notes/messages for deleted users persist until the deletion workflow's sessions sweep — if that step is skipped, encrypted PII outlives the account |
| `sessions.coach_goal_proposals.accepted_goal_id` → core.goals | Set once on accept | Dangling id if goal deleted; UI tolerates null lookup |
| `audit.webhook_events.item_id` → core.plaid_items.item_id | None (audit is append-only by design) | Acceptable — audit rows intentionally outlive parents |
| `notifs.notifications.user_id`, `notifs.push_subscriptions.user_id` → core.profiles | FK explicitly dropped at the 0020 split ("defensive, not load-bearing"); deletion workflow sweeps notifs | Orphan rows accumulate if the sweep step regresses — no read-path harm |
| `audit.budget_reallocations.*_category_id` → core.categories | None | History rows reference deleted categories; report joins must LEFT JOIN (they do) |

### 5.2 Same-database references that COULD be FKs but are not

These are the genuine schema-hardening candidates — same DB, no `REFERENCES`
clause:

| Table.column | Why no FK today | Assessment |
|---|---|---|
| `core.profiles.household_id` → `households.id` | Documented choice: avoid ON DELETE chain; member rows must survive household deletion with a nulled household_id | Intentional — but the null-out is app code (`lib/household.ts`); a direct household DELETE leaves every member pointing at a ghost household. The `COALESCE(household_id, user_id)` scope indexes then group those users into a phantom scope. **Highest-value place to add either a trigger or a reconcile check.** |
| `core.{budgets,goals,debts,savings_goal_contributions,categories,category_rules,debt_payments,recurring_overrides,transaction_links,planned_cashflow_events,category_targets}.household_id` | SQLite `ALTER TABLE` cannot add an FK column | Same ghost-household exposure as above; all share the COALESCE-scope pattern |
| `core.accounts.plaid_item_id` → `plaid_items.item_id` | Not declared (column predates convention) | **This exact gap already produced a production incident class** — orphaned Plaid Items from failed initial links (`plaid_orphaned_items` table + reconcile cron exist specifically to manage it). An FK with ON DELETE SET NULL would prevent recurrence at the schema layer |
| `core.plaid_orphaned_items.user_id`, `core.transactions_sync_queue.user_id/plaid_item_id`, `core.user_hint_dismissals.user_id`, `core.recurring_overrides.user_id` | Omitted | Low risk (operational/dismissal data), but inconsistent with sibling tables that do declare `REFERENCES profiles(id) ON DELETE CASCADE` |
| `core.transaction_links.target_id` → `debts.id`/`goals.id` | Polymorphic (`target_kind` discriminator) — SQLite can't FK it | App must (and does) validate on create; deleting a debt/goal leaves links `active=1` pointing nowhere — worth a cleanup pass in the debt/goal delete helpers if not present |
| `ledger.transfer_pairs.outflow_txn_id/inflow_txn_id` → `transactions.id` | Same DB, no FK | Deleting a paired transaction leaves a confirmed pair referencing a ghost leg; UI tolerates it, budget exclusion logic should be verified against this case |
| `audit.failed_webhooks.webhook_event_id` → `webhook_events.id` | Append-only zone | Acceptable |

### 5.3 Systemic mitigations already in place (why this mostly works)

- Account deletion runs as a Cloudflare **Workflow** sweeping all six DBs —
  the single most important integrity mechanism for cross-DB refs.
- The `*/30` reconcile cron re-claims stuck sync jobs and detects orphaned
  Plaid items.
- Idempotency keys (partial UNIQUE on `source_transaction_id`,
  `UNIQUE(source, payload_hash)` on webhooks) bound duplicate-write damage.
- Every read is user-scoped, so orphans are invisible rather than corrupting.

The residual risk concentrates in **direct DB access** (the 2026-06-04 manual
`DELETE FROM audit_log` incident is the proof case) and in the
**ghost-household** scenario in §5.2, which has no reconcile job today.
