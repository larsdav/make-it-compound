-- compound-core D1 schema
-- Holds: users/profiles, auth-adjacent records, subscriptions, coach data,
--        budgets, accounts, plaid items, feature flags, notifications.
-- Source of truth: supabase/types.ts. RLS is replaced by application-layer
-- auth middleware (lib/db/*-db.ts) — every query filters by user_id explicitly.
--
-- SQLite conventions for this project:
--   UUID         -> TEXT (generated via crypto.randomUUID() in app layer)
--   TIMESTAMPTZ  -> TEXT (ISO 8601, always UTC, e.g. "2026-05-19T13:00:00Z")
--   BOOLEAN      -> INTEGER 0/1
--   JSONB        -> TEXT (JSON serialized — use json_extract for queries)
--   ENUM         -> TEXT + CHECK constraint
--   ARRAY        -> TEXT (JSON array, e.g. '["foo","bar"]')

PRAGMA foreign_keys = ON;

-- ── profiles ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS profiles (
  id                      TEXT PRIMARY KEY,
  full_name               TEXT,
  -- Denormalized from Supabase auth.users (migration 0073) so D1 rows are
  -- human-identifiable without a Supabase round-trip. Convenience mirror, not
  -- source of truth — populated on login + coach signup, backfilled in bulk.
  email                   TEXT,
  role                    TEXT NOT NULL DEFAULT 'customer'
                            CHECK (role IN ('user','client','customer','coach','admin')),
  status                  TEXT NOT NULL DEFAULT 'active'
                            CHECK (status IN ('invited','active','paused')),
  household_size          INTEGER,
  monthly_income_cents    INTEGER,
  -- Pre-tax paycheck breakdown (migration 0066) — folded into savings rate +
  -- FI contribution since take-home income excludes pre-paycheck deferrals.
  pretax_401k_cents       INTEGER,
  pretax_match_cents      INTEGER,
  pretax_hsa_cents        INTEGER,
  gross_income_cents      INTEGER,
  pretax_source           TEXT,
  coaching_notes          TEXT,
  invited_by              TEXT,
  last_active_at          TEXT,
  onboarding_step         INTEGER NOT NULL DEFAULT 0,
  onboarding_completed_at TEXT,
  deletion_requested_at   TEXT,
  deletion_scheduled_at   TEXT,
  coach_connection_code   TEXT UNIQUE,
  unsubscribe_token       TEXT UNIQUE,
  notification_prefs      TEXT NOT NULL DEFAULT '{}',
  -- Household membership (migration 0001). FK validated in app layer to
  -- avoid an ON DELETE chain when a household is deleted but its members
  -- should remain (their household_id just nulls out).
  household_id            TEXT,
  household_role          TEXT NOT NULL DEFAULT 'member'
                            CHECK (household_role IN ('owner','member')),
  -- Avatar (migration 0004). R2 object key under `avatars/`; the full
  -- URL is derived at render time as `/api/r2/<key>`.
  avatar_r2_key           TEXT,
  -- Dashboard "Get the most out of Compound" checklist dismissal
  -- (migration 0025). 0 = visible (default), 1 = user hit "Hide".
  -- Checklist also auto-hides once every step is done, regardless.
  getting_started_dismissed INTEGER NOT NULL DEFAULT 0,
  -- Legal acceptance (migration 0037; IP columns added in 0068). Recorded at
  -- the moment of consent. The audit_log entry written alongside is the
  -- tamper-evident proof, but audit_log is purged after 90 days — these
  -- columns (incl. the acceptance IP) are the permanent, always-queryable
  -- record. Versions are short strings (e.g. "2026-05-26") sourced from
  -- lib/legal/versions.ts so we can re-prompt on material changes.
  -- _accepted_ua + _content_hash (migration 0071) round out the durable
  -- proof: the accepting User-Agent, and the SHA-256 of the exact document
  -- source the user accepted (from lib/legal/content.ts) so the precise text
  -- is reproducible, not just the version label.
  terms_accepted_at           TEXT,
  terms_version               TEXT,
  terms_accepted_ip           TEXT,
  terms_accepted_ua           TEXT,
  terms_content_hash          TEXT,
  privacy_accepted_at         TEXT,
  privacy_version             TEXT,
  privacy_accepted_ip         TEXT,
  privacy_accepted_ua         TEXT,
  privacy_content_hash        TEXT,
  coach_agreement_accepted_at TEXT,
  coach_agreement_version     TEXT,
  coach_agreement_accepted_ip TEXT,
  coach_agreement_accepted_ua  TEXT,
  coach_agreement_content_hash TEXT,
  -- AI processing opt-out (migration 0090; Privacy Policy §9). When 1, every
  -- AI surface serves its deterministic fallback (lib/ai/opt-out.ts).
  ai_opt_out              INTEGER NOT NULL DEFAULT 0,
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_profiles_role         ON profiles(role);
CREATE INDEX IF NOT EXISTS idx_profiles_status       ON profiles(status);
CREATE INDEX IF NOT EXISTS idx_profiles_email        ON profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_invited_by   ON profiles(invited_by);
CREATE INDEX IF NOT EXISTS idx_profiles_deletion     ON profiles(deletion_scheduled_at)
  WHERE deletion_scheduled_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_household    ON profiles(household_id)
  WHERE household_id IS NOT NULL;

-- ── user_hint_dismissals ────────────────────────────────────────────────────
-- One-time "Got it" dismissals for the <ProactiveHint> component
-- (migration 0026). Each hint has a stable string key; once dismissed,
-- never shown to that user again. Composite PK is the only index needed
-- because all reads are "every dismissed key for user_id = ?".
CREATE TABLE IF NOT EXISTS user_hint_dismissals (
  user_id      TEXT NOT NULL,
  hint_key     TEXT NOT NULL,
  dismissed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, hint_key)
);

-- ── invites ─────────────────────────────────────────────────────────────────
-- `token` stores the SHA-256 hex hash of the raw invite token, NOT the raw
-- value. The raw token only ever appears in the email URL; redeem hashes the
-- URL token before comparing. Same convention used for household_invitations
-- and client_invitations.
CREATE TABLE IF NOT EXISTS invites (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL,
  token          TEXT NOT NULL UNIQUE,  -- SHA-256 hex of the raw token
  invited_by     TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  expires_at     TEXT NOT NULL,
  redeemed_at    TEXT,
  redeemed_by    TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  first_name     TEXT,
  last_name      TEXT,
  household_size INTEGER,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_invites_email      ON invites(email);
CREATE INDEX IF NOT EXISTS idx_invites_invited_by ON invites(invited_by);
CREATE INDEX IF NOT EXISTS idx_invites_redeemed   ON invites(redeemed_at)
  WHERE redeemed_at IS NULL;

-- ── subscriptions (consumer) ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS subscriptions (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  -- Opaque billing-provider refs (Paddle today; renamed from stripe_* in
  -- migration 0104). The BillingProvider abstraction owns provider specifics.
  billing_customer_ref     TEXT,
  billing_subscription_ref TEXT UNIQUE,
  plan                   TEXT NOT NULL
                           CHECK (plan IN ('legacy_free','free_trial','monthly','annual')),
  -- Feature tier, orthogonal to `plan` (billing cycle). 'plus' = Compound Plus
  -- upper tier. Written by the Paddle webhook from the checkout's price id
  -- (migration 0107). Read by lib/billing/tier.ts to gate Plus-only features;
  -- NOT part of the app-access gate (gateForApp stays boolean).
  plan_tier              TEXT NOT NULL DEFAULT 'base'
                           CHECK (plan_tier IN ('base','plus')),
  status                 TEXT NOT NULL
                           CHECK (status IN ('trialing','active','past_due','cancelled','paused')),
  trial_ends_at          TEXT,
  current_period_ends_at TEXT,
  cancelled_at           TEXT,
  -- Pending cancel-at-period-end (migration 0072). Paddle keeps status
  -- `active` until the period actually ends; these flag the scheduled churn
  -- so the UI shows "Cancels on <date>" instead of "Renews <date>".
  cancel_at_period_end   INTEGER NOT NULL DEFAULT 0,
  cancel_at              TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status    ON subscriptions(status);
CREATE INDEX IF NOT EXISTS idx_subscriptions_billing_c ON subscriptions(billing_customer_ref);

-- ── coach_profiles ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS coach_profiles (
  id                    TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  display_name          TEXT NOT NULL,
  bio                   TEXT,
  specialties           TEXT NOT NULL DEFAULT '[]', -- JSON array
  website               TEXT,
  email                 TEXT,                        -- denormalized from Supabase auth (see migration 0048)
  connection_code       TEXT UNIQUE,
  application_status    TEXT NOT NULL DEFAULT 'pending'
                          CHECK (application_status IN ('pending','approved','rejected','withdrawn')),
  application_data      TEXT,
  approved_at           TEXT,
  approved_by           TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  rejected_at           TEXT,
  rejection_reason      TEXT,
  is_accepting_clients  INTEGER NOT NULL DEFAULT 1,
  -- DEPRECATED: denormalized copy of coach_subscriptions.client_limit.
  -- No enforcement code reads this column anymore (see lib/coach/limits.ts).
  -- The Paddle webhook still writes it for back-compat. Safe to drop in a
  -- future migration once any external readers (analytics dumps, exports)
  -- are updated to read from coach_subscriptions instead.
  client_limit          INTEGER NOT NULL DEFAULT 10,
  -- Application review infrastructure (migration 0079 + 0080).
  -- 0079 added credential columns; 0080 dropped them and replaced with
  -- practice_description — "financial coach" is an unregulated title so no
  -- credential is legally required. Accountability comes from identity, the
  -- Coach Agreement, and admin review.
  practice_description        TEXT,  -- "How do you currently help people with money?" ≥20 chars
  admin_review_note           TEXT,  -- note written by admin on approve/reject
  submitted_at                TEXT,  -- when application was submitted (≠ created_at)
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coach_profiles_status   ON coach_profiles(application_status);
CREATE INDEX IF NOT EXISTS idx_coach_profiles_accepting ON coach_profiles(is_accepting_clients)
  WHERE application_status = 'approved';
CREATE INDEX IF NOT EXISTS idx_coach_profiles_pending_submitted
  ON coach_profiles(submitted_at)
  WHERE application_status = 'pending';

-- ── coach_subscriptions ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS coach_subscriptions (
  id                          TEXT PRIMARY KEY,
  coach_id                    TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  -- Opaque billing-provider refs (renamed from stripe_* in migration 0104).
  billing_customer_ref        TEXT,
  billing_subscription_ref    TEXT UNIQUE,
  plan                        TEXT NOT NULL
                                CHECK (plan IN ('starter','growth','pro')),
  status                      TEXT NOT NULL
                                CHECK (status IN ('trialing','active','past_due','cancelled','paused')),
  client_limit                INTEGER NOT NULL DEFAULT 10,
  covers_client_subscriptions INTEGER NOT NULL DEFAULT 0,
  trial_ends_at               TEXT,
  current_period_ends_at      TEXT,
  cancelled_at                TEXT,
  -- Pending cancel-at-period-end (migration 0072) — see subscriptions table.
  cancel_at_period_end        INTEGER NOT NULL DEFAULT 0,
  cancel_at                   TEXT,
  created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coach_subs_status ON coach_subscriptions(status);

-- ── sponsored_seats (migration 0100) ────────────────────────────────────────
-- Coach-sponsored client seats: while a row is 'active' and the sponsoring
-- coach's subscription is live, the client passes the /app/* gate without
-- their own consumer subscription (third coverage source in gateForApp).
-- 'revoked' = coach turned it off; 'lapsed' = coach sub ended. Clients keep
-- access for a 14-day grace after ended_at. Historical rows are retained.
CREATE TABLE IF NOT EXISTS sponsored_seats (
  id              TEXT PRIMARY KEY,
  coach_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  client_user_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','revoked','lapsed')),
  started_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at        TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sponsored_seats_client_active
  ON sponsored_seats(client_user_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_sponsored_seats_coach_active
  ON sponsored_seats(coach_id)
  WHERE status = 'active';

-- ── coach_connections ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS coach_connections (
  id          TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  coach_id    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  status      TEXT NOT NULL DEFAULT 'active'
                CHECK (status IN ('pending','active','removed')),
  invited_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  accepted_at TEXT,
  removed_at  TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- One active coach per customer (partial unique)
CREATE UNIQUE INDEX IF NOT EXISTS uq_coach_conn_active_customer
  ON coach_connections(customer_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_coach_conn_coach    ON coach_connections(coach_id, status);
CREATE INDEX IF NOT EXISTS idx_coach_conn_customer ON coach_connections(customer_id, status);

-- ── coach_access_log (append-only) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS coach_access_log (
  id          TEXT PRIMARY KEY,
  coach_id    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  metadata    TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coach_access_coach    ON coach_access_log(coach_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_coach_access_customer ON coach_access_log(customer_id, created_at DESC);

-- ── accounts ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS accounts (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                     TEXT NOT NULL,
  mask                     TEXT,
  type                     TEXT NOT NULL
                             CHECK (type IN ('depository','credit','loan','investment','other')),
  subtype                  TEXT NOT NULL
                             -- 'property'/'vehicle' (migration 0082) are manual illiquid assets
                             -- under type='other' — see isAssetAccount in schemas/domain/account.ts.
                             CHECK (subtype IN ('checking','savings','credit card','auto','mortgage',
                                                'student','home equity','money market','cd',
                                                'property','vehicle','other')),
  institution_name         TEXT,
  institution_id           TEXT,
  current_balance_cents    INTEGER NOT NULL DEFAULT 0,
  available_balance_cents  INTEGER,
  is_manual                INTEGER NOT NULL DEFAULT 0,
  plaid_account_id         TEXT,
  plaid_item_id            TEXT,
  balance_updated_at       TEXT,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_accounts_user_id           ON accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_accounts_plaid_account_id  ON accounts(plaid_account_id)
  WHERE plaid_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_accounts_plaid_item_id     ON accounts(plaid_item_id)
  WHERE plaid_item_id IS NOT NULL;

-- ── categories ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS categories (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  parent_id   TEXT REFERENCES categories(id) ON DELETE SET NULL,
  icon        TEXT,
  color       TEXT,
  is_income   INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  -- Tax-line tagging (migration 0002). Drives the year-end deduction
  -- report. Examples: 'mortgage_interest', 'charitable', 'medical',
  -- 'state_taxes', 'business_expense', 'education', 'child_care'.
  -- NULL = not deductible.
  tax_line    TEXT,
  -- Spend-classification (migration 0003). Used by analytics to exclude
  -- transfers + isolate interest from regular spending. Valid values:
  -- expense, income, transfer, interest (enforced in app layer).
  kind        TEXT NOT NULL DEFAULT 'expense',
  -- Wealth-building reporting tag (migration 0061), ORTHOGONAL to `kind`.
  -- NO aggregate reads this — it only drives the wealth-building rollup,
  -- budget grouping, and forecast investing-projection routing. Valid values:
  -- NULL | 'saving' | 'investing' | 'debt_paydown' (enforced in app layer).
  -- CONTRACT: a row with flow_role IN ('saving','investing','debt_paydown')
  -- that is an internal move MUST also be kind='transfer' (see migration 0060).
  flow_role   TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_categories_user_id   ON categories(user_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_categories_parent_id ON categories(parent_id)
  WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_categories_tax_line
  ON categories(user_id, tax_line) WHERE tax_line IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_categories_kind
  ON categories(user_id, kind) WHERE kind != 'expense';
CREATE INDEX IF NOT EXISTS idx_categories_flow_role
  ON categories(user_id, flow_role) WHERE flow_role IS NOT NULL;

-- ── budgets ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS budgets (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  category_id     TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  month           TEXT NOT NULL, -- YYYY-MM-01
  amount_cents    INTEGER NOT NULL,
  rollover        INTEGER NOT NULL DEFAULT 0,
  rollover_cents  INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, category_id, month)
);
CREATE INDEX IF NOT EXISTS idx_budgets_user_month ON budgets(user_id, month DESC);

-- ── goals ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS goals (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  account_id           TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  name                 TEXT NOT NULL,
  type                 TEXT NOT NULL
                         CHECK (type IN ('savings','emergency_fund','sinking_fund','debt_payoff')),
  target_amount_cents  INTEGER NOT NULL,
  current_amount_cents INTEGER NOT NULL DEFAULT 0,
  target_date          TEXT,
  status               TEXT NOT NULL DEFAULT 'active'
                         CHECK (status IN ('active','completed','paused')),
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_goals_user_status ON goals(user_id, status);

-- ── budget_reallocations ────────────────────────────────────────────────────
-- Audit log of inter-category fund moves ("cover from another category").
-- See migration 0014. The actual budgets table reflects the post-move
-- amounts; this table records the move itself for history + auditability.
CREATE TABLE IF NOT EXISTS budget_reallocations (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id      TEXT,
  month             TEXT NOT NULL,
  from_category_id  TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  to_category_id    TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  note              TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_scope_month
  ON budget_reallocations(COALESCE(household_id, user_id), month);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_to_category
  ON budget_reallocations(to_category_id, month);
CREATE INDEX IF NOT EXISTS idx_budget_reallocations_from_category
  ON budget_reallocations(from_category_id, month);

-- ── debts ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS debts (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  account_id             TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  name                   TEXT NOT NULL,
  type                   TEXT NOT NULL
                           CHECK (type IN ('credit_card','student_loan','auto','mortgage',
                                           'personal','medical','other')),
  balance_cents          INTEGER NOT NULL,
  original_balance_cents INTEGER NOT NULL,
  apr_basis_points       INTEGER NOT NULL DEFAULT 0,
  min_payment_cents      INTEGER NOT NULL DEFAULT 0,
  payoff_strategy        TEXT NOT NULL DEFAULT 'avalanche'
                           CHECK (payoff_strategy IN ('avalanche','snowball')),
  starting_balance_cents INTEGER,                    -- migration 0053; snapshot of linked account balance at link time (NULL = not linked)
  treatment              TEXT                         -- migration 0074; user/coach override for Freedom classification (NULL/'auto' = type+APR, 'payoff' = force toxic, 'strategic' = force productive)
                           CHECK (treatment IN ('auto','payoff','strategic')),
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_debts_user_id ON debts(user_id);

-- ── debt_payments ─────────────────────────────────────────────────────────
-- Manual payment ledger for debts NOT linked to an account (migration 0053).
-- Mirror of savings_goal_contributions. Positive = payment, negative =
-- charge/correction. The /api/debts/[id]/pay endpoint writes a row here and
-- updates debts.balance_cents atomically.
CREATE TABLE IF NOT EXISTS debt_payments (
  id              TEXT PRIMARY KEY,
  debt_id         TEXT NOT NULL REFERENCES debts(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id    TEXT,
  amount_cents    INTEGER NOT NULL,
  note            TEXT,
  source_transaction_id TEXT,   -- migration 0057; plaid_transaction_id of the auto-applied source txn (idempotency)
  applied_via     TEXT,         -- migration 0099; NULL = manual/merchant-link row, 'bucket_link' = bucket→target auto-apply (only these are reversible)
  paid_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_debt_payments_debt
  ON debt_payments(debt_id, paid_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_debt_payments_source
  ON debt_payments (source_transaction_id) WHERE source_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_debt_payments_user
  ON debt_payments(user_id, paid_at DESC);

-- ── net_worth_snapshots ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS net_worth_snapshots (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  month           TEXT NOT NULL, -- YYYY-MM-01
  net_worth_cents INTEGER NOT NULL,
  assets_cents    INTEGER NOT NULL,
  debts_cents     INTEGER NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, month)
);
CREATE INDEX IF NOT EXISTS idx_net_worth_user_month ON net_worth_snapshots(user_id, month DESC);

-- ── category_rules ──────────────────────────────────────────────────────────
-- household_id NULL = solo user (user_id is the scope). Set =
-- households.id when the rule was written by a household member —
-- every member sees and matches against the shared rule. See
-- migration 0013 for the rationale and backfill.
--
-- pattern_normalized is the deterministic key derived from `pattern`
-- via lib/merchants/normalize.normalizeMerchant() — strips trailing
-- order IDs / digit runs so the rule still matches when Plaid jitters
-- the merchant name. `pattern` is kept verbatim for the UI to display
-- back to the user.
CREATE TABLE IF NOT EXISTS category_rules (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id           TEXT,
  pattern                TEXT NOT NULL,
  pattern_normalized     TEXT,
  match_type             TEXT NOT NULL DEFAULT 'contains'
                           CHECK (match_type IN ('contains','startsWith','exact')),
  category_id            TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount_cents           INTEGER,                              -- migration 0019; null = "any amount"
  entity_id              TEXT,                                 -- migration 0024; Plaid Enrich entity (preferred key)
  counterparty_entity_id TEXT,                                 -- migration 0024; pairs with entity_id for pass-throughs
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_category_rules_user_id ON category_rules(user_id);
CREATE INDEX IF NOT EXISTS idx_category_rules_household
  ON category_rules(household_id) WHERE household_id IS NOT NULL;
-- Unique per (scope, pattern, amount). amount_cents in the key (migration
-- 0019) lets a payment-network merchant carry several amount-bound rules
-- ($325 → Daycare, $42 → Gifts) alongside at most one any-amount rule.
-- NOTE: createCategoryRule's ON CONFLICT target must list all three columns
-- exactly, or the insert raises "ON CONFLICT clause does not match any
-- ... UNIQUE constraint".
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_rules_scope_pattern_amount
  ON category_rules (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1));
CREATE INDEX IF NOT EXISTS idx_category_rules_scope_pattern_amount_lookup
  ON category_rules (COALESCE(household_id, user_id), pattern_normalized, amount_cents);
-- Entity-keyed lookup (migration 0024). The unique partial index serves
-- both the read path (entity-id rule match in lib/plaid/sync.ts) and the
-- upsert path. A previously-paired non-unique index was dropped in
-- migration 0049 — it duplicated this one's coverage exactly.
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_rules_scope_entity_unique
  ON category_rules (COALESCE(household_id, user_id), entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;

-- ── transaction_links ────────────────────────────────────────────────────────
-- Migration 0057. Links a recurring transaction to a manual debt/goal so each
-- posted occurrence auto-applies (goal contribution / debt principal payment).
-- Matching mirrors category_rules: entity_id preferred, then pattern_normalized,
-- household-scoped. 'account' kind reserved for a later pass.
CREATE TABLE IF NOT EXISTS transaction_links (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id        TEXT,
  pattern_normalized  TEXT NOT NULL,
  entity_id           TEXT,
  target_kind         TEXT NOT NULL CHECK (target_kind IN ('debt','goal','account')),
  target_id           TEXT NOT NULL,
  apply_mode          TEXT NOT NULL DEFAULT 'full'
                        CHECK (apply_mode IN ('full','fixed','principal')),
  fixed_amount_cents  INTEGER,
  active              INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_links_scope_pattern_target
  ON transaction_links (COALESCE(household_id, user_id), pattern_normalized, target_kind, target_id)
  WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_txn_links_scope_lookup
  ON transaction_links (COALESCE(household_id, user_id)) WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_txn_links_entity
  ON transaction_links (COALESCE(household_id, user_id), entity_id)
  WHERE entity_id IS NOT NULL AND active = 1;

-- ── transaction_splits ──────────────────────────────────────────────────────
-- Note: transaction_id references transactions in compound-ledger (cross-DB).
-- D1 cannot enforce cross-DB FKs — app layer maintains integrity.
CREATE TABLE IF NOT EXISTS transaction_splits (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  category_id    TEXT REFERENCES categories(id) ON DELETE SET NULL,
  amount_cents   INTEGER NOT NULL,
  note           TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tx_splits_tx_id   ON transaction_splits(transaction_id);
CREATE INDEX IF NOT EXISTS idx_tx_splits_user_id ON transaction_splits(user_id);

-- ── plaid_items ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS plaid_items (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  item_id                TEXT NOT NULL UNIQUE,
  access_token_encrypted TEXT NOT NULL,
  institution_id         TEXT,
  institution_name       TEXT,
  cursor                 TEXT,
  status                 TEXT NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active','needs_reauth','disconnected')),
  last_synced_at         TEXT,
  last_error             TEXT,
  last_error_at          TEXT,
  requires_reauth_at     TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_plaid_items_user_status ON plaid_items(user_id, status);
CREATE INDEX IF NOT EXISTS idx_plaid_items_needs_reauth ON plaid_items(user_id)
  WHERE status = 'needs_reauth';

-- ── plaid_orphaned_items ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS plaid_orphaned_items (
  id                   TEXT PRIMARY KEY,
  plaid_item_id        TEXT NOT NULL,
  user_id              TEXT NOT NULL,
  detected_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  subscription_status  TEXT,
  resolved_at          TEXT,
  resolution           TEXT,
  UNIQUE (plaid_item_id, detected_at)
);
CREATE INDEX IF NOT EXISTS idx_plaid_orphans_unresolved
  ON plaid_orphaned_items(detected_at DESC) WHERE resolved_at IS NULL;

-- ── notifications (in-app) ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS notifications (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  type         TEXT NOT NULL
                 CHECK (type IN (
                   'plaid_reauth_required','plaid_sync_failed','plaid_connected',
                   'unusual_activity','data_export_ready',
                   'account_deletion_scheduled','account_deletion_cancelled',
                   'coach_connected','coach_disconnected',
                   'subscription_payment_failed','subscription_trial_ending','system')),
  title        TEXT NOT NULL,
  body         TEXT,
  action_url   TEXT,
  metadata     TEXT,
  read_at      TEXT,
  dismissed_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON notifications(user_id, created_at DESC) WHERE read_at IS NULL;

-- ── data_exports ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS data_exports (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  format          TEXT NOT NULL CHECK (format IN ('json','csv')),
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','processing','completed','failed','dead_letter')),
  requested_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at      TEXT,
  completed_at    TEXT,
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT,
  row_counts      TEXT,
  recipient_email TEXT,
  file_url        TEXT,
  file_size_bytes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_data_exports_user   ON data_exports(user_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_data_exports_status ON data_exports(status, requested_at);

-- ── transactions_sync_queue ────────────────────────────────────────────────
-- Bridge table that keeps the existing Plaid webhook flow alive during the
-- migration window. Phase 5 replaces this with Cloudflare Queues
-- (compound-plaid-queue) and DROPs the table.
CREATE TABLE IF NOT EXISTS transactions_sync_queue (
  id                TEXT PRIMARY KEY,
  plaid_item_id     TEXT NOT NULL,
  user_id           TEXT,
  trigger           TEXT NOT NULL
                      CHECK (trigger IN ('webhook','reconciliation','manual','initial')),
  webhook_event_id  TEXT,
  status            TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','processing','completed','failed','dead_letter')),
  scheduled_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at        TEXT,
  completed_at      TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  last_error        TEXT,
  cursor_before     TEXT,
  cursor_after      TEXT,
  stats             TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_tsq_status_scheduled ON transactions_sync_queue(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_tsq_plaid_item       ON transactions_sync_queue(plaid_item_id, status);

-- failed_webhooks moved to compound-audit (migrations 0050 + 0050b, 2026-05-28).
-- Webhook concerns belong with webhook_events / email_events to preserve core's 10 GB budget.

-- ─────────────────────────────────────────────────────────────────────────────
-- Retention & Engagement features (Prompt 1 of 3 — 2026-05-20)
-- ─────────────────────────────────────────────────────────────────────────────

-- ── onboarding_answers ─────────────────────────────────────────────────────
-- Captures the three onboarding-survey questions. One row per user; if the
-- user re-runs onboarding we UPSERT in place.
CREATE TABLE IF NOT EXISTS onboarding_answers (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  monthly_take_home     INTEGER NOT NULL,  -- cents
  biggest_stress        TEXT NOT NULL
                          CHECK (biggest_stress IN (
                            'not_enough_month','credit_card_debt','no_emergency_fund',
                            'partner_conflict','just_curious'
                          )),
  emergency_fund_status TEXT NOT NULL
                          CHECK (emergency_fund_status IN (
                            'none','some','one_to_three','three_plus'
                          )),
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_onboarding_answers_user_id ON onboarding_answers(user_id);

-- ── households ───────────────────────────────────────────────────────────
-- A household groups 2-6 users under a shared financial view.
-- The owner invited all members and controls membership.
-- Each profile has at most one household (household_id + household_role).
-- Note: SQLite ALTER TABLE cannot add FK columns; household_id on profiles
-- is enforced at the application layer (no cascade FK declared here).
CREATE TABLE IF NOT EXISTS households (
  id         TEXT PRIMARY KEY,
  name       TEXT,           -- e.g. "Smith Family"
  owner_id   TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_households_owner ON households(owner_id);

-- ── household_invitations ─────────────────────────────────────────────────
-- Token-based email invites sent by the household owner to a partner.
-- Redeemed at /auth/callback when the ?household_invite= query param is set.
-- `token` stores the SHA-256 hex hash, NOT the raw token (see invites table).
CREATE TABLE IF NOT EXISTS household_invitations (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  invited_email TEXT NOT NULL,
  invited_by    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  token         TEXT NOT NULL UNIQUE,  -- SHA-256 hex of the raw token
  expires_at    TEXT NOT NULL,
  accepted_at   TEXT,
  accepted_by   TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_household_inv_household ON household_invitations(household_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_household_inv_email     ON household_invitations(invited_email);
CREATE INDEX IF NOT EXISTS idx_household_inv_pending   ON household_invitations(expires_at) WHERE accepted_at IS NULL;

-- ── household_share_links ─────────────────────────────────────────────────
-- Read-only public share tokens for the partner/household view.
CREATE TABLE IF NOT EXISTS household_share_links (
  id              TEXT PRIMARY KEY,           -- UUID, also the share token
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  label           TEXT,                       -- optional, max 50 chars enforced in app layer
  expires_at      TEXT NOT NULL,              -- ISO 8601
  revoked_at      TEXT,                       -- nullable
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_viewed_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_household_share_user
  ON household_share_links(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_household_share_active
  ON household_share_links(user_id) WHERE revoked_at IS NULL;

-- ── budget_health_scores ──────────────────────────────────────────────────
-- One row per (user, week). Computed Monday 06:00 UTC by weekly cron.
CREATE TABLE IF NOT EXISTS budget_health_scores (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  score       INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  score_date  TEXT NOT NULL,    -- YYYY-MM-DD (Monday of score week, UTC)
  components  TEXT NOT NULL,    -- JSON: { spendingVsBudget, savingsRate, categoryConsistency, engagement }
  narrative   TEXT,             -- AI-generated single sentence
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, score_date)
);
CREATE INDEX IF NOT EXISTS idx_health_scores_user_date
  ON budget_health_scores(user_id, score_date DESC);

-- ── notification_preferences ──────────────────────────────────────────────
-- Single source of truth for every notification channel — email cadence,
-- unsubscribe state, in-app bell categories, and Resend marketing-topic flags.
-- (Channel columns folded in by migration 0054; previously split across
-- profiles.notification_prefs JSON, which is now deprecated.)
CREATE TABLE IF NOT EXISTS notification_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  nudges_enabled INTEGER NOT NULL DEFAULT 1,
  nudge_frequency TEXT NOT NULL DEFAULT 'weekly'
    CHECK (nudge_frequency IN ('weekly','biweekly','off')),
  preferred_day TEXT NOT NULL DEFAULT 'wednesday',
  email_wins_enabled INTEGER NOT NULL DEFAULT 1,
  email_monthly_report_enabled INTEGER NOT NULL DEFAULT 1,
  -- Added by migration 0054 (opt-out model: 1 = subscribed).
  inapp_plaid_enabled INTEGER NOT NULL DEFAULT 1,           -- bell: reauth / sync-fail / connected
  inapp_anomaly_enabled INTEGER NOT NULL DEFAULT 1,         -- bell: spending anomaly
  email_anomaly_enabled INTEGER NOT NULL DEFAULT 1,         -- spending-anomaly summary email
  email_reauth_enabled INTEGER NOT NULL DEFAULT 1,          -- bank-reauth-required email
  email_bill_reminders_enabled INTEGER NOT NULL DEFAULT 1,  -- bill-due reminders
  -- Added by migration 0056 (opt-out model: 1 = subscribed).
  inapp_monthly_report_enabled INTEGER NOT NULL DEFAULT 1,  -- bell: monthly report ready
  newsletter_enabled INTEGER NOT NULL DEFAULT 1,            -- mirrors Resend "Newsletter" topic
  product_updates_enabled INTEGER NOT NULL DEFAULT 1,       -- mirrors Resend "Product Updates" topic
  -- Added by migration 0076 (opt-out model: 1 = subscribed).
  inapp_budget_alerts_enabled INTEGER NOT NULL DEFAULT 1,   -- bell/push: category crossed its budget threshold
  budget_alert_threshold_pct INTEGER NOT NULL DEFAULT 90    -- warning tier %, 50–100 (100 = over-budget only)
    CHECK (budget_alert_threshold_pct BETWEEN 50 AND 100),
  -- Added by migration 0101 (opt-out model: 1 = subscribed).
  weekly_digest_enabled INTEGER NOT NULL DEFAULT 1,         -- bell/push: Sunday money-story digest
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── notification_log ──────────────────────────────────────────────────────
-- Append-only ledger so the nudge cron can dedupe — and so support can see
-- what was actually sent without paging through Resend.
CREATE TABLE IF NOT EXISTS notification_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL
    CHECK (notification_type IN (
      'mid_month_nudge','win_of_week','monthly_report','reengagement',
      'winback','trial_email','stale_items_notice','renewal_reminder'
    )),
  sent_at TEXT NOT NULL,
  email_subject TEXT,
  resend_message_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_notification_log_user_type
  ON notification_log(user_id, notification_type, sent_at DESC);

-- ── weekly_wins ───────────────────────────────────────────────────────────
-- One row per (user, week) when the Friday cron detects a genuine win.
CREATE TABLE IF NOT EXISTS weekly_wins (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  win_type TEXT NOT NULL
    CHECK (win_type IN ('category','savings','streak','debt','emergency_fund','no_spend','budget_setup')),
  win_title TEXT NOT NULL,
  win_narrative TEXT NOT NULL,
  week_start TEXT NOT NULL,
  email_sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, week_start)
);
CREATE INDEX IF NOT EXISTS idx_weekly_wins_user_week
  ON weekly_wins(user_id, week_start DESC);

-- ── pay_schedules ─────────────────────────────────────────────────────────
-- Per-user paycheck cadence (migration 0078) powering the budget page's
-- "this paycheck" overlay. Personal, not household-shared — two earners have
-- different cadences. An overlay only: the monthly budgets model is unchanged.
CREATE TABLE IF NOT EXISTS pay_schedules (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  frequency    TEXT NOT NULL
                 CHECK (frequency IN ('weekly','biweekly','semimonthly','monthly')),
  anchor_date  TEXT NOT NULL,
  amount_cents INTEGER,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── budget methods (migrations 0083 + 0084) ───────────────────────────────
-- One budget_setup row per user records WHICH methodology they budget with;
-- method-specific fields live in the method_data JSON column. Queryable
-- shared concepts (fixed_bills, sinking_funds for Plan Ahead;
-- zero_based_categories for zero-based) get real tables.
-- Behavioral contract: specs/budget-methods.md.
-- Rebuilt by migrations 0088 (archive pattern — method changes stamp
-- archived_at/archived_reason instead of deleting) and 0092 (cancellation —
-- cancelled_at stamps subscription cancellation; 'expired' reason added).
-- A row is ACTIVE only when archived_at IS NULL AND cancelled_at IS NULL.
CREATE TABLE IF NOT EXISTS budget_setup (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  budget_method        TEXT NOT NULL
                         -- Widened by migration 0095 (table rebuild — adding a method
                         -- to BUDGET_METHODS requires repeating that rebuild).
                         CHECK (budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom','pay_yourself_first','envelope')),
  setup_version        INTEGER NOT NULL DEFAULT 1,
  monthly_income_cents INTEGER,
  method_data          TEXT NOT NULL DEFAULT '{}',
  completed_at         TEXT,
  archived_at          TEXT,
  archived_reason      TEXT
                         CHECK (archived_reason IS NULL
                                OR archived_reason IN ('method_change','coach_reset','user_request','abandoned','expired')),
  cancelled_at         TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_budget_setup_method ON budget_setup(budget_method);
CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_setup_active_user
  ON budget_setup(user_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_budget_setup_user ON budget_setup(user_id);

CREATE TABLE IF NOT EXISTS sinking_funds (
  id                          TEXT PRIMARY KEY,
  user_id                     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                        TEXT NOT NULL,
  monthly_contribution_cents  INTEGER NOT NULL,
  annual_target_cents         INTEGER NOT NULL,
  saved_to_date_cents         INTEGER NOT NULL DEFAULT 0,
  created_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sinking_funds_user ON sinking_funds(user_id);

CREATE TABLE IF NOT EXISTS fixed_bills (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  merchant_name      TEXT NOT NULL,
  amount_cents       INTEGER NOT NULL,
  due_day            INTEGER CHECK (due_day IS NULL OR (due_day >= 1 AND due_day <= 31)),
  source_account_id  TEXT,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_fixed_bills_user ON fixed_bills(user_id);

-- Coach methodology settings (migration 0084). One row per coach.
CREATE TABLE IF NOT EXISTS coach_settings (
  id                    TEXT PRIMARY KEY,
  coach_id              TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  default_budget_method TEXT NOT NULL DEFAULT 'plan_ahead'
                          -- Widened by migration 0095 (table rebuild).
                          CHECK (default_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom','pay_yourself_first','envelope')),
  allow_client_choice   INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Zero-based method tables (migration 0084).
CREATE TABLE IF NOT EXISTS zero_based_categories (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  category_group        TEXT NOT NULL,
  monthly_budget_cents  INTEGER NOT NULL,
  sort_order            INTEGER NOT NULL DEFAULT 0,
  -- Soft delete (migration 0094, Gap 13). Mappings keep referencing deleted
  -- categories; spend aggregation treats those transactions as unmapped.
  deleted_at            TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_zero_based_categories_user ON zero_based_categories(user_id);

CREATE TABLE IF NOT EXISTS zero_based_transaction_mappings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,  -- ledger transactions.id; cross-DB, app-enforced
  category_id     TEXT NOT NULL REFERENCES zero_based_categories(id) ON DELETE CASCADE,
  source          TEXT NOT NULL CHECK (source IN ('manual','ai','rule')),
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_zb_mappings_user_txn ON zero_based_transaction_mappings(user_id, transaction_id);

-- Envelope method tables (migration 0095, Sprint 7). Envelope = zero-based
-- plus CARRY: monthly funding per envelope, unspent OR overspent (strict —
-- negative carries forward) balances roll into the next month. carry_out is
-- NEVER stored: always funded + carry_in − netSpend(month), derived live.
-- The roll is lazy/page-first (ensureEnvelopeMonth, no cron).
CREATE TABLE IF NOT EXISTS envelope_buckets (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  color                 TEXT,            -- design-system ramp key, never hex
  monthly_funding_cents INTEGER NOT NULL DEFAULT 0,
  sort_order            INTEGER NOT NULL DEFAULT 0,
  deleted_at            TEXT,            -- soft delete only (Gap-13 style)
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_envelope_buckets_user ON envelope_buckets(user_id, deleted_at);

CREATE TABLE IF NOT EXISTS envelope_ledger (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  envelope_id     TEXT NOT NULL REFERENCES envelope_buckets(id) ON DELETE CASCADE,
  month           TEXT NOT NULL,           -- YYYY-MM-01
  funded_cents    INTEGER NOT NULL,        -- funding snapshot, frozen at roll time
  carry_in_cents  INTEGER NOT NULL DEFAULT 0, -- MAY BE NEGATIVE; never recomputed after roll
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_envelope_ledger_user_env_month
  ON envelope_ledger(user_id, envelope_id, month);
CREATE INDEX IF NOT EXISTS idx_envelope_ledger_user_month ON envelope_ledger(user_id, month);

CREATE TABLE IF NOT EXISTS envelope_transaction_mappings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,  -- ledger transactions.id; cross-DB, app-enforced
  envelope_id     TEXT NOT NULL REFERENCES envelope_buckets(id) ON DELETE CASCADE,
  source          TEXT NOT NULL DEFAULT 'manual',  -- 'manual' | 'ai'
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_envelope_mappings_user_txn
  ON envelope_transaction_mappings(user_id, transaction_id);
CREATE INDEX IF NOT EXISTS idx_envelope_mappings_user_env
  ON envelope_transaction_mappings(user_id, envelope_id);

-- Merchant→bucket mapping rules (migration 0097). Learned implicitly on every
-- MANUAL mapping assignment (last-write-wins per merchant key); applied
-- BEFORE the lazy AI pass, writing mapping rows with source='rule'. Keyed by
-- the BUDGET OWNER's user_id (Gap 2 — mappings persist under the owner).
-- target_id is the method's own target (envelope_buckets.id /
-- zero_based_categories.id / custom snapshot bucket id / 'needs'|'wants'|
-- 'savings') — cross-table, app-enforced; a dead target is a NON-match at
-- apply time, never auto-deleted.
CREATE TABLE IF NOT EXISTS method_mapping_rules (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  method                 TEXT NOT NULL
                           CHECK (method IN ('envelope','zero_based','fifty_thirty_twenty','custom')),
  pattern                TEXT NOT NULL,   -- raw merchant (display/debug)
  pattern_normalized     TEXT,            -- normalizeMerchant() key
  amount_cents           INTEGER,         -- payment-network exact-amount binding; NULL = any
  entity_id              TEXT,            -- Plaid Enrich entity (preferred match key)
  counterparty_entity_id TEXT,
  target_id              TEXT NOT NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mmr_owner_method_entity
  ON method_mapping_rules (user_id, method, entity_id, COALESCE(counterparty_entity_id, ''))
  WHERE entity_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mmr_owner_method_pattern
  ON method_mapping_rules (user_id, method, pattern_normalized, COALESCE(amount_cents, -1))
  WHERE entity_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_mmr_owner_method
  ON method_mapping_rules (user_id, method);

-- Ledger-category→bucket links (migration 0098). Created EXPLICITLY (the
-- chip's post-assign "Always put <category> in <bucket>" affordance,
-- last-write-wins per category); picking that ledger category on a
-- transaction then also assigns the bucket, and the lazy mapping pass
-- applies links AFTER merchant rules, BEFORE the AI batch (source='rule').
-- Keyed by the BUDGET OWNER's user_id (Gap 2). target_id semantics match
-- method_mapping_rules; a dead target or archived category is a NON-match
-- at apply time, never auto-deleted.
CREATE TABLE IF NOT EXISTS method_category_links (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  method      TEXT NOT NULL
                CHECK (method IN ('envelope','zero_based','fifty_thirty_twenty','custom')),
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  target_id   TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, method, category_id)
);

-- Bucket → goal/debt links (migration 0099). Linking an envelope or
-- zero-based category to a MANUAL goal/debt auto-applies transactions mapped
-- into the bucket (debt_payments / savings_goal_contributions row with
-- applied_via='bucket_link' + balance update, amount math shared with
-- transaction_links) and REVERSES the apply when the transaction is remapped
-- away. One ACTIVE link per (owner, method, bucket); replacing deactivates
-- the prior row. Archiving a linked bucket deactivates its link (restores do
-- NOT reactivate). Account-linked targets are never linkable (derived
-- balance — double-count guard). Keyed by the BUDGET OWNER's user_id (Gap 2).
CREATE TABLE IF NOT EXISTS method_bucket_target_links (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  method             TEXT NOT NULL
                       CHECK (method IN ('envelope','zero_based')),
  -- envelope_buckets.id | zero_based_categories.id — app-enforced.
  bucket_id          TEXT NOT NULL,
  target_kind        TEXT NOT NULL
                       CHECK (target_kind IN ('debt','goal')),
  -- debts.id / goals.id — app-enforced (a deleted target deactivates the
  -- link at apply time, never fails the mapping write).
  target_id          TEXT NOT NULL,
  apply_mode         TEXT NOT NULL DEFAULT 'full'
                       CHECK (apply_mode IN ('full','fixed','principal')),
  fixed_amount_cents INTEGER,
  active             INTEGER NOT NULL DEFAULT 1,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bucket_target_link_active
  ON method_bucket_target_links (user_id, method, bucket_id) WHERE active = 1;
CREATE INDEX IF NOT EXISTS idx_bucket_target_link_target
  ON method_bucket_target_links (target_kind, target_id);

-- ── coach_connections: per-client budget-method override ──────────────────
-- Applied via src/db/migrations/0084_coach_methodology_settings.sql.
-- ALTER TABLE coach_connections ADD COLUMN budget_method TEXT;

-- ── cancellation/reactivation flow (migration 0092) ───────────────────────
-- profiles: method snapshot at cancellation + reactivation bookkeeping.
-- ALTER TABLE profiles ADD COLUMN last_active_method TEXT;
-- ALTER TABLE profiles ADD COLUMN reactivated_at TEXT;
-- ALTER TABLE profiles ADD COLUMN reactivation_count INTEGER NOT NULL DEFAULT 0;
-- coach_connections: client cancellation soft-pauses the connection
-- (cleared on reactivation; coach dashboard shows "Subscription ended").
-- ALTER TABLE coach_connections ADD COLUMN inactive_at TEXT;

-- ── goals: extend with visual + family-share fields ───────────────────────
-- These columns are applied via src/db/migrations/0017_goals_visual_family_coach_extras.sql.
-- Listed here so the file describes the live schema for reference.
-- ALTER TABLE goals ADD COLUMN emoji TEXT;
-- ALTER TABLE goals ADD COLUMN color TEXT NOT NULL DEFAULT '#10B981';
-- ALTER TABLE goals ADD COLUMN is_family_visible INTEGER NOT NULL DEFAULT 0;
-- ALTER TABLE goals ADD COLUMN archived_at TEXT;

-- ── savings_goal_contributions ────────────────────────────────────────────
-- Per-deposit ledger for goals, independent of Plaid transactions so users
-- can log birthday-money / tax-refund / etc. contributions by hand.
CREATE TABLE IF NOT EXISTS savings_goal_contributions (
  id              TEXT PRIMARY KEY,
  goal_id         TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  amount_cents    INTEGER NOT NULL,
  note            TEXT,
  source_transaction_id TEXT,   -- migration 0057; plaid_transaction_id of the auto-applied source txn (idempotency)
  applied_via     TEXT,         -- migration 0099; NULL = manual/merchant-link row, 'bucket_link' = bucket→target auto-apply (only these are reversible)
  contributed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_goal_contributions_goal
  ON savings_goal_contributions(goal_id, contributed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_contrib_source
  ON savings_goal_contributions (source_transaction_id) WHERE source_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_goal_contributions_user
  ON savings_goal_contributions(user_id, contributed_at DESC);

-- ── coach_profiles: directory fields ──────────────────────────────────────
-- Applied via src/db/migrations/0017_goals_visual_family_coach_extras.sql.
-- ALTER TABLE coach_profiles ADD COLUMN booking_url TEXT;
-- ALTER TABLE coach_profiles ADD COLUMN avatar_r2_key TEXT;
-- ALTER TABLE coach_profiles ADD COLUMN short_bio TEXT;

-- ── coach_profiles: public slug for /c/<slug> landing pages ──────────────
-- Applied via src/db/migrations/0029_coach_slug.sql.
-- ALTER TABLE coach_profiles ADD COLUMN public_slug TEXT;
-- CREATE UNIQUE INDEX coach_profiles_public_slug_unique
--   ON coach_profiles (public_slug) WHERE public_slug IS NOT NULL;

-- ── coach_profiles: Pro-tier white-label branding ──────────────────────────
-- Applied via src/db/migrations/0033_coach_branding.sql.
-- ALTER TABLE coach_profiles ADD COLUMN brand_logo_r2_key TEXT;
-- ALTER TABLE coach_profiles ADD COLUMN brand_tagline     TEXT;    -- ≤80 chars
-- brand_color was added in 0033 and dropped in 0081 (it repainted a connected
-- client's whole portal off-brand — too much blast radius). Logo + tagline only.

-- ── coach_profiles: application methodology preference ─────────────────────
-- Applied via src/db/migrations/0091_coach_onboarding.sql. Optional answers on
-- /coaches/apply; NULL = "Not sure yet" / unanswered. On approval they seed
-- coach_settings (fallback plan_ahead / 0; 'custom' also falls back to
-- plan_ahead until the coach publishes a template).
-- ALTER TABLE coach_profiles ADD COLUMN preferred_budget_method TEXT
--   CHECK (preferred_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom'));
-- (CHECK widened to the six-method list by the 0095 table rebuild.)
-- ALTER TABLE coach_profiles ADD COLUMN preferred_allow_client_choice INTEGER
--   CHECK (preferred_allow_client_choice IN (0,1));

-- ── coach_onboarding_progress ───────────────────────────────────────────────
-- Migration 0091. One row per approved coach: the post-approval first-run
-- checklist on /coach. Steps flip to 1 as side effects of the real actions;
-- completed_at non-null = done or dismissed, never shown again. Coaches
-- approved before 0091 get a row backfilled with completed_at = now on first
-- dashboard load so the checklist never appears retroactively.
CREATE TABLE IF NOT EXISTS coach_onboarding_progress (
  id                            TEXT PRIMARY KEY,
  coach_id                      TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  step_methodology_set          INTEGER NOT NULL DEFAULT 0,
  step_custom_template_created  INTEGER NOT NULL DEFAULT 0,  -- only relevant when method is custom
  step_first_client_invited     INTEGER NOT NULL DEFAULT 0,
  step_first_session_note       INTEGER NOT NULL DEFAULT 0,
  completed_at                  TEXT,
  created_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── mfa_recovery_codes ────────────────────────────────────────────────────
-- Added in migration 0007. PBKDF2-hashed one-time-use codes for MFA fallback
-- when a user loses their authenticator device.
CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  code_hash    TEXT NOT NULL,
  consumed_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user_unused
  ON mfa_recovery_codes(user_id)
  WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user_created
  ON mfa_recovery_codes(user_id, created_at DESC);

-- ── active_sessions ───────────────────────────────────────────────────────
-- Added in migration 0008. One row per browser/device per user; populated
-- at /auth/callback, refreshed by middleware (throttled), revoked from
-- /app/settings. See migration 0008 for the rationale on each column.
CREATE TABLE IF NOT EXISTS active_sessions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  supabase_sid   TEXT,
  ip             TEXT,
  user_agent     TEXT,
  device_label   TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_active_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_active_sessions_user
  ON active_sessions(user_id, last_active_at DESC)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_active_sessions_stale
  ON active_sessions(last_active_at)
  WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_active_sessions_sid
  ON active_sessions(supabase_sid)
  WHERE supabase_sid IS NOT NULL;
