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
  household_size          INTEGER,
  monthly_income_cents    INTEGER,
  -- Pre-tax paycheck breakdown (migration 0066) — folded into savings rate +
  -- FI contribution since take-home income excludes pre-paycheck deferrals.
  pretax_401k_cents       INTEGER,
  pretax_match_cents      INTEGER,
  pretax_hsa_cents        INTEGER,
  gross_income_cents      INTEGER,
  pretax_source           TEXT,
  -- Birth YEAR only (migration 0145) — target-age math + catch-up limits on
  -- /app/plan. Deliberately not a full DOB. Not a KV-profile-cache column.
  birth_year              INTEGER
                            CHECK (birth_year IS NULL OR (birth_year >= 1900 AND birth_year <= 2100)),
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
  -- Preferred IANA timezone (migration 0044) — TimezoneSync persists the
  -- browser zone; month/day boundaries compute in local time downstream.
  preferred_timezone      TEXT,
  -- Existing-user budget-method migration (migration 0089): when the
  -- /app/welcome-back interstitial was first shown (NULL = never), plus a 1
  -- flag marking a setup completed via the migration path (analytics only).
  setup_prompted_at         TEXT,
  setup_completed_migration INTEGER NOT NULL DEFAULT 0,
  -- Cancellation/reactivation bookkeeping (migration 0092). last_active_method
  -- is the method snapshot taken at cancellation so /app/reactivate can render
  -- "your X setup is saved" without scanning budget_setup rows.
  last_active_method      TEXT,
  reactivated_at          TEXT,
  reactivation_count      INTEGER NOT NULL DEFAULT 0,
  -- Paddle customer ref stamped at checkout (migration 0108) so the
  -- subscription.created webhook can correlate the first checkout back to a
  -- user before any subscriptions row exists.
  billing_customer_ref    TEXT,
  created_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at              TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_profiles_role         ON profiles(role);
CREATE INDEX IF NOT EXISTS idx_profiles_email        ON profiles(email);
CREATE INDEX IF NOT EXISTS idx_profiles_invited_by   ON profiles(invited_by);
CREATE INDEX IF NOT EXISTS idx_profiles_deletion     ON profiles(deletion_scheduled_at)
  WHERE deletion_scheduled_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_profiles_household    ON profiles(household_id)
  WHERE household_id IS NOT NULL;
-- Correlation anchor for the Paddle trial flow (migration 0108).
CREATE INDEX IF NOT EXISTS idx_profiles_billing_customer_ref
  ON profiles (billing_customer_ref)
  WHERE billing_customer_ref IS NOT NULL;
-- Case-insensitive email lookup (migration 0123) — auth/coach lookups query
-- LOWER(email) = ?; this expression index makes that a seek, not a scan.
CREATE INDEX IF NOT EXISTS idx_profiles_email_lower
  ON profiles(LOWER(email));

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
  -- Which provider bills this row (migration 0149): 'paddle' | 'apple' |
  -- 'google' (pre-declared). Load-bearing ONLY for single-writer-per-provider
  -- guards, management-surface branching, and the web `store_billed` billing-
  -- route guards — gates/tier/crons/reaper stay provider-blind. For 'apple',
  -- billing_subscription_ref holds the originalTransactionId and
  -- billing_customer_ref the appAccountToken (= our user id).
  billing_provider         TEXT NOT NULL DEFAULT 'paddle'
                             CHECK (billing_provider IN ('paddle', 'apple', 'google')),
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
  -- Entitlement-loss stamp (migration 0103): set once on the transition into a
  -- non-app-granting state (cancelled/past_due/paused), cleared on recovery.
  -- The entitlement reaper reads this to time Plaid revocation after grace.
  entitlement_lost_at    TEXT,
  -- Comp (complimentary) grant, migration 0148. NON-NULL `comp_reason` is the
  -- canonical "this row is a comp, not a customer" flag — the row is
  -- otherwise a normal active/legacy_free/plus row, so every gate, tier and
  -- reaper path treats it like any other granting subscription. Written ONLY
  -- by lib/billing/comp.ts (grant/revoke) and cleared by the Paddle webhook
  -- when a real subscription lands on the row. Comp is always Plus — there is
  -- no comp_tier column; plan_tier carries it.
  comp_reason            TEXT,
  comp_granted_by        TEXT,
  comp_granted_at        TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status    ON subscriptions(status);
CREATE INDEX IF NOT EXISTS idx_subscriptions_billing_c ON subscriptions(billing_customer_ref);
-- Partial index: the entitlement reaper scans only non-granting rows that
-- carry a stamp (migration 0103).
CREATE INDEX IF NOT EXISTS idx_subscriptions_entitlement_lost_at
  ON subscriptions (entitlement_lost_at)
  WHERE entitlement_lost_at IS NOT NULL;
-- Partial index: comp reads are always "list the comp rows" (migration 0148).
CREATE INDEX IF NOT EXISTS idx_subscriptions_comp
  ON subscriptions(comp_granted_at)
  WHERE comp_reason IS NOT NULL;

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
  -- Directory + landing-page fields (migrations 0017 booking_url/avatar_r2_key/
  -- short_bio; 0029 public_slug backs /c/<slug>).
  booking_url                 TEXT,
  avatar_r2_key               TEXT,
  short_bio                   TEXT,
  public_slug                 TEXT,
  -- Pro-tier white-label branding (migration 0033; brand_color added then
  -- dropped in 0081). Logo + tagline only.
  brand_logo_r2_key           TEXT,
  brand_tagline               TEXT,    -- ≤80 chars
  -- Application methodology preference (migration 0091; NULL = unanswered).
  -- CHECK widened to the full six-method list by the 0095 table rebuild.
  preferred_budget_method     TEXT
                                CHECK (preferred_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom','pay_yourself_first','envelope')),
  preferred_allow_client_choice INTEGER
                                CHECK (preferred_allow_client_choice IN (0,1)),
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coach_profiles_status   ON coach_profiles(application_status);
CREATE INDEX IF NOT EXISTS idx_coach_profiles_accepting ON coach_profiles(is_accepting_clients)
  WHERE application_status = 'approved';
CREATE INDEX IF NOT EXISTS idx_coach_profiles_pending_submitted
  ON coach_profiles(submitted_at)
  WHERE application_status = 'pending';
-- Partial unique slug — only enforce uniqueness on non-NULL slugs (migration
-- 0029; index re-created by the 0095 coach_profiles rebuild).
CREATE UNIQUE INDEX IF NOT EXISTS coach_profiles_public_slug_unique
  ON coach_profiles (public_slug)
  WHERE public_slug IS NOT NULL;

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
-- Looked up on every Paddle coach subscription.created webhook (migration 0111).
CREATE INDEX IF NOT EXISTS idx_coach_subs_billing_c
  ON coach_subscriptions(billing_customer_ref)
  WHERE billing_customer_ref IS NOT NULL;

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
-- "Latest row for this client" reads (middleware.ts, lib/billing/entitlement.ts)
-- see every status, not just active — the two partial indexes above can't
-- serve them (migration 0130).
CREATE INDEX IF NOT EXISTS idx_sponsored_seats_client_history
  ON sponsored_seats(client_user_id, started_at DESC);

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
  -- Per-client budget-method override set by the coach / stamped at invite
  -- redemption (migration 0084; NULL = no override — see resolve.ts).
  budget_method TEXT,
  -- "Method changed — review recommended" flag for the coach dashboard
  -- (migration 0088), cleared when the coach dismisses it.
  method_changed_at       TEXT,
  method_changed_reviewed INTEGER NOT NULL DEFAULT 0,
  -- Client cancellation soft-pauses the connection (migration 0092); cleared
  -- on reactivation.
  inactive_at TEXT,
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
-- Nightly archival sweep filters + sorts on created_at alone (migration 0130).
CREATE INDEX IF NOT EXISTS idx_coach_access_log_created ON coach_access_log(created_at);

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
  -- NOTE: migration 0106 adds six home_value_* columns (+ the
  -- idx_accounts_home_value_autosync partial index) to this table. They are
  -- deliberately NOT folded into this CREATE TABLE: migration 0082 rebuilds
  -- accounts with `INSERT INTO accounts_new SELECT * FROM accounts` into a
  -- 16-column table, so a post-0106 (22-column) accounts snapshot here would
  -- break replaying 0082 (the run-migrations DR path AND the migrations-apply
  -- harness). The run-migrations recreate produces the full 22-column accounts
  -- correctly (0082 rebuild → 0106 ALTER); only a mark-applied-without-running
  -- (`migrate:seed`) recreate would lack them. Do not add them until 0082's
  -- SELECT * is made column-explicit.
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
  -- Household sharing (migration 0051). NULL = owned by user_id alone.
  household_id TEXT,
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
CREATE INDEX IF NOT EXISTS idx_categories_household
  ON categories (household_id) WHERE household_id IS NOT NULL;

-- ── budgets ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS budgets (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  category_id     TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  month           TEXT NOT NULL, -- YYYY-MM-01
  amount_cents    INTEGER NOT NULL,
  rollover        INTEGER NOT NULL DEFAULT 0,
  rollover_cents  INTEGER NOT NULL DEFAULT 0,
  -- Household sharing (migration 0010). NULL = owned by user_id alone.
  household_id    TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, category_id, month)
);
CREATE INDEX IF NOT EXISTS idx_budgets_user_month ON budgets(user_id, month DESC);
CREATE INDEX IF NOT EXISTS budgets_household_id_idx ON budgets (household_id);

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
  -- Household sharing (migration 0010). NULL = owned by user_id alone.
  household_id         TEXT,
  -- Visual + family-share fields (migration 0017).
  emoji                TEXT,
  color                TEXT NOT NULL DEFAULT '#10B981',
  is_family_visible    INTEGER NOT NULL DEFAULT 0,
  archived_at          TEXT,
  -- Snapshot of a linked account's balance at link time (migration 0024;
  -- NULL = not account-linked). Progress = max(0, current_balance − this).
  starting_balance_cents INTEGER,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_goals_user_status ON goals(user_id, status);
CREATE INDEX IF NOT EXISTS goals_household_id_idx ON goals (household_id);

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
  -- Household sharing (migration 0010). NULL = owned by user_id alone.
  household_id           TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_debts_user_id ON debts(user_id);
CREATE INDEX IF NOT EXISTS debts_household_id_idx ON debts (household_id);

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
-- Solo-branch lookup (migration 0130): loadLinksForScope's no-household query
-- is `WHERE active = 1 AND user_id = ?`, which the COALESCE expression
-- indexes above can't serve (and the query can't be rewritten to COALESCE —
-- departed members keep stale household_id values; see lib/transaction-links.ts).
CREATE INDEX IF NOT EXISTS idx_txn_links_user_active
  ON transaction_links(user_id)
  WHERE active = 1;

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

-- ── transaction_attachments (migration 0137) ────────────────────────────────
-- Receipt/photo metadata; bytes in the PRIVATE R2 bucket under
-- receipts/<userId>/<transactionId>/<id>.<ext>. Parent transaction lives in
-- compound-ledger (app-code validated, same pattern as transaction_splits).
CREATE TABLE IF NOT EXISTS transaction_attachments (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  r2_key         TEXT NOT NULL,
  filename       TEXT NOT NULL,
  content_type   TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  -- Receipt intelligence (migration 0138): pending|done|failed|
  -- skipped_opt_out|unsupported; NULL = never attempted (pre-0138).
  extraction_status TEXT,
  extraction_json   TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_txn_attachments_txn  ON transaction_attachments(transaction_id);
CREATE INDEX IF NOT EXISTS idx_txn_attachments_user ON transaction_attachments(user_id);

-- ── receipt_inbox (migration 0139) ──────────────────────────────────────────
-- Capture-first receipts awaiting a transaction match; objects under
-- receipts/<userId>/inbox/. Matched rows point at the transaction_attachments
-- row created from them; dismissed rows are hard-deleted at dismiss time.
CREATE TABLE IF NOT EXISTS receipt_inbox (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  r2_key            TEXT NOT NULL,
  filename          TEXT NOT NULL,
  content_type      TEXT NOT NULL,
  size_bytes        INTEGER NOT NULL,
  extraction_status TEXT,
  extraction_json   TEXT,
  status            TEXT NOT NULL DEFAULT 'unmatched'
                      CHECK (status IN ('unmatched','matched','dismissed')),
  matched_attachment_id TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_receipt_inbox_user_status
  ON receipt_inbox(user_id, status, created_at DESC);

-- ── hsa_reimbursables (migration 0144) ──────────────────────────────────────
-- HSA "shoebox": qualified medical expenses paid out of pocket, each a future
-- tax-free reimbursement claim. transaction_id is cross-DB (compound-ledger,
-- app-validated, nullable for cash entries); attachment_id is the receipt
-- evidence (SET NULL on delete — losing the receipt never erases the claim).
-- amount_cents is the ELIGIBLE portion. One row per transaction. Household
-- reads via sharedResourceWhere. Contract: specs/financial-planning.md.
CREATE TABLE IF NOT EXISTS hsa_reimbursables (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id   TEXT,
  transaction_id TEXT,
  attachment_id  TEXT REFERENCES transaction_attachments(id) ON DELETE SET NULL,
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  service_date   TEXT NOT NULL,
  provider       TEXT,
  status         TEXT NOT NULL DEFAULT 'unreimbursed'
                   CHECK (status IN ('unreimbursed','reimbursed')),
  reimbursed_at  TEXT,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_hsa_reimb_user_status
  ON hsa_reimbursables(user_id, status, service_date DESC);
CREATE INDEX IF NOT EXISTS idx_hsa_reimb_household
  ON hsa_reimbursables(household_id) WHERE household_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_hsa_reimb_txn
  ON hsa_reimbursables(transaction_id) WHERE transaction_id IS NOT NULL;

-- ── planning_settings (migration 0145) ──────────────────────────────────────
-- FIRE plan config, one row per household (goals shared-resource rule: any
-- member reads and edits via sharedResourceWhere). fire_target_cents NULL =
-- derived from spend × 25 (never written back). waterfall_json is versioned
-- display/config JSON (method_data precedent) — the USER's priority order,
-- never a prescribed one. Contract: specs/financial-planning.md §FIRE plan.
CREATE TABLE IF NOT EXISTS planning_settings (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id             TEXT,
  fire_target_cents        INTEGER CHECK (fire_target_cents IS NULL OR fire_target_cents > 0),
  target_age               INTEGER CHECK (target_age IS NULL OR (target_age >= 25 AND target_age <= 100)),
  expected_real_return_bps INTEGER NOT NULL DEFAULT 500
                             CHECK (expected_real_return_bps >= 0 AND expected_real_return_bps <= 1500),
  swr_bps                  INTEGER NOT NULL DEFAULT 400
                             CHECK (swr_bps >= 200 AND swr_bps <= 600),
  waterfall_json           TEXT,
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_planning_settings_user
  ON planning_settings(user_id);
CREATE INDEX IF NOT EXISTS idx_planning_settings_household
  ON planning_settings(household_id) WHERE household_id IS NOT NULL;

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
  -- Plaid's /transactions/sync top-level transactions_update_status
  -- (migration 0142) — 'INITIAL_UPDATE_COMPLETE' while historical backfill
  -- is still in progress, 'HISTORICAL_UPDATE_COMPLETE' once done. NULL for
  -- pre-migration rows or an item mid-first-incremental-page.
  transactions_update_status TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_plaid_items_user_status ON plaid_items(user_id, status);
CREATE INDEX IF NOT EXISTS idx_plaid_items_needs_reauth ON plaid_items(user_id)
  WHERE status = 'needs_reauth';
-- Dormant-connection sweep sorts by how overdue the reauth is (migration 0130).
CREATE INDEX IF NOT EXISTS idx_plaid_items_needs_reauth_at ON plaid_items(requires_reauth_at)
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
  -- One-shot dedup marker for the 48h-before-expiry reminder (migration 0118);
  -- NULL = no reminder sent yet.
  reminder_sent_at TEXT,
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
  -- Added by migration 0110 (opt-out model: 1 = subscribed).
  daily_summary_enabled INTEGER NOT NULL DEFAULT 1,         -- daily "safe to spend" push
  -- Added by migration 0120 (opt-out model: 1 = subscribed).
  milestones_enabled INTEGER NOT NULL DEFAULT 1,            -- goal/debt/net-worth celebration bell + push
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
-- Bucket drilldown by category (migration 0111).
CREATE INDEX IF NOT EXISTS idx_zb_mappings_user_category
  ON zero_based_transaction_mappings(user_id, category_id);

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

-- (The coach_connections method-override / cancellation columns, the profiles
-- reactivation columns, and the goals visual/family-share columns that were
-- previously documented here as commented-out ALTERs are now folded directly
-- into their CREATE TABLE statements above, each with its migration provenance.)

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
  -- Household sharing (migration 0010). NULL = owned by user_id alone.
  household_id    TEXT,
  contributed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS savings_goal_contributions_household_id_idx ON savings_goal_contributions (household_id);
CREATE INDEX IF NOT EXISTS idx_goal_contributions_goal
  ON savings_goal_contributions(goal_id, contributed_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_contrib_source
  ON savings_goal_contributions (source_transaction_id) WHERE source_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_goal_contributions_user
  ON savings_goal_contributions(user_id, contributed_at DESC);

-- (The coach_profiles directory/branding/methodology columns — booking_url,
-- avatar_r2_key, short_bio, public_slug, brand_logo_r2_key, brand_tagline,
-- preferred_budget_method, preferred_allow_client_choice — that were
-- previously documented here as commented-out ALTERs are now folded directly
-- into the coach_profiles CREATE TABLE above, each with its migration
-- provenance. brand_color was added in 0033 and dropped in 0081.)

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

-- ════════════════════════════════════════════════════════════════════════════
-- Tables backfilled from migrations (schema-vs-migrations drift reconciliation).
-- These were created by numbered migrations after the initial base schema and
-- had not been folded back into this file, breaking the DR/bootstrap recreate
-- path (specs/database-and-migrations.md; docs/runbook.md). Each carries its
-- migration provenance. Ordered so FK-referenced tables precede their children.
-- ════════════════════════════════════════════════════════════════════════════

-- ── tax_inputs (migration 0014) ─────────────────────────────────────────────
-- Year-end deduction estimator inputs, one row per (user, tax_year).
CREATE TABLE IF NOT EXISTS tax_inputs (
  user_id                          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  tax_year                         INTEGER NOT NULL,
  filing_status                    TEXT
                                     CHECK (filing_status IN ('single','mfj','mfs','hoh','qss')),
  agi_cents                        INTEGER,
  mortgage_interest_1098_cents     INTEGER,
  student_loan_interest_1098e_cents INTEGER,
  schedule_c_gross_cents           INTEGER,
  quarterly_paid_cents             INTEGER,
  charitable_extra_cents           INTEGER,
  notes                            TEXT,
  updated_at                       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, tax_year)
);

-- ── recurring_overrides (migration 0011; extended by 0012/0018/0034/0036) ────
-- Per-scope include/exclude overrides + frequency/amount hints for the
-- recurring-bill detector (lib/recurring.ts). Household-scoped via
-- COALESCE(household_id, user_id).
CREATE TABLE IF NOT EXISTS recurring_overrides (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  household_id          TEXT,
  merchant_key          TEXT NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('exclude', 'force_include')),
  frequency_months      INTEGER,   -- migration 0012
  frequency_days        INTEGER,   -- migration 0018_recurring_frequency_days
  expected_amount_cents INTEGER,   -- migration 0034
  amount_tolerance_pct  INTEGER,   -- migration 0034
  stale_snoozed_until   TEXT,      -- migration 0036
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS recurring_overrides_scope_merchant_idx
  ON recurring_overrides (COALESCE(household_id, user_id), merchant_key);
CREATE INDEX IF NOT EXISTS recurring_overrides_user_idx
  ON recurring_overrides (user_id);
CREATE INDEX IF NOT EXISTS recurring_overrides_household_idx
  ON recurring_overrides (household_id);

-- ── category_targets (migration 0059) ───────────────────────────────────────
-- A standing savings target attached to a budget CATEGORY (sinking fund).
-- Household-scoped: one target per (scope, category).
CREATE TABLE IF NOT EXISTS category_targets (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id  TEXT,
  category_id   TEXT NOT NULL,
  target_cents  INTEGER NOT NULL,
  target_date   TEXT,                              -- YYYY-MM-DD, NULL = open-ended
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_category_targets_scope_cat
  ON category_targets (COALESCE(household_id, user_id), category_id);

-- ── planned_cashflow_events (migration 0035) ────────────────────────────────
-- One-off / monthly planned expenses + income for the cashflow forecast.
CREATE TABLE IF NOT EXISTS planned_cashflow_events (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  household_id  TEXT,
  kind          TEXT NOT NULL CHECK (kind IN ('expense','income')),
  label         TEXT NOT NULL,
  amount_cents  INTEGER NOT NULL CHECK (amount_cents > 0),
  occurs_on     TEXT NOT NULL,                          -- YYYY-MM-DD
  recurrence    TEXT NOT NULL DEFAULT 'none'
                  CHECK (recurrence IN ('none','monthly')),
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_planned_events_user_date
  ON planned_cashflow_events(user_id, occurs_on);
CREATE INDEX IF NOT EXISTS idx_planned_events_household_date
  ON planned_cashflow_events(household_id, occurs_on)
  WHERE household_id IS NOT NULL;

-- ── device_tokens (migration 0018_device_tokens) ────────────────────────────
-- Native (FCM) push tokens, one row per (user, platform, token).
CREATE TABLE IF NOT EXISTS device_tokens (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  token         TEXT NOT NULL,
  app_version   TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_device_tokens_user
  ON device_tokens(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_device_tokens_unique
  ON device_tokens(user_id, platform, token);

-- ── dismissed_default_rules (migration 0075) ────────────────────────────────
-- Per-user dismissals of suggested default categorization rules.
CREATE TABLE IF NOT EXISTS dismissed_default_rules (
  user_id    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  pattern    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, pattern)
);

-- ── budget_method_history (migration 0088) ──────────────────────────────────
-- Append-only log of budget-method changes (support + analytics + restore).
CREATE TABLE IF NOT EXISTS budget_method_history (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  from_method     TEXT,                -- NULL on first setup and on restores
  to_method       TEXT NOT NULL,
  changed_by      TEXT NOT NULL CHECK (changed_by IN ('user','coach')),
  budget_setup_id TEXT,                -- the setup row archived by this change (NULL if none)
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_method_history_user
  ON budget_method_history(user_id, created_at);

-- ── 50/30/20 method tables (migration 0086) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS fifty_thirty_twenty_categories (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bucket      TEXT NOT NULL CHECK (bucket IN ('needs','wants','savings')),
  name        TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_5320_categories_user   ON fifty_thirty_twenty_categories(user_id);
CREATE INDEX IF NOT EXISTS idx_5320_categories_bucket ON fifty_thirty_twenty_categories(user_id, bucket);

CREATE TABLE IF NOT EXISTS fifty_thirty_twenty_mappings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,   -- transactions.id in the ledger DB (app-enforced)
  bucket          TEXT NOT NULL CHECK (bucket IN ('needs','wants','savings')),
  category_id     TEXT REFERENCES fifty_thirty_twenty_categories(id) ON DELETE SET NULL,
  source          TEXT NOT NULL CHECK (source IN ('manual','ai','rule','pfc')), -- 'pfc' added by migration 0141
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_5320_mappings_user_txn ON fifty_thirty_twenty_mappings(user_id, transaction_id);
-- Bucket drilldown by bucket (migration 0111).
CREATE INDEX IF NOT EXISTS idx_5320_mappings_user_bucket
  ON fifty_thirty_twenty_mappings(user_id, bucket);

-- ── custom method tables (migration 0087) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS custom_method_templates (
  id          TEXT PRIMARY KEY,
  coach_id    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_template_active_per_coach
  ON custom_method_templates(coach_id) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS custom_method_buckets (
  id                   TEXT PRIMARY KEY,
  template_id          TEXT NOT NULL REFERENCES custom_method_templates(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  description          TEXT,
  target_type          TEXT NOT NULL CHECK (target_type IN ('fixed_amount','percentage','untargeted')),
  target_value         INTEGER,       -- cents (fixed), integer % (percentage), NULL (untargeted)
  example_transactions TEXT,          -- JSON array of example strings — AI mapper hints
  color_ramp           TEXT NOT NULL, -- design-system ramp key
  sort_order           INTEGER NOT NULL DEFAULT 0,
  is_archived          INTEGER NOT NULL DEFAULT 0,   -- soft delete (buckets with mappings archive)
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_custom_buckets_template
  ON custom_method_buckets(template_id, sort_order);

CREATE TABLE IF NOT EXISTS custom_method_client_setup (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  template_id       TEXT NOT NULL REFERENCES custom_method_templates(id),
  template_snapshot TEXT NOT NULL,   -- JSON copy of template + buckets at setup time
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_setup_user
  ON custom_method_client_setup(user_id);

CREATE TABLE IF NOT EXISTS custom_method_bucket_targets (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  bucket_id          TEXT NOT NULL,  -- bucket id from the client's template_snapshot (app-enforced)
  target_value_cents INTEGER NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_targets_user_bucket
  ON custom_method_bucket_targets(user_id, bucket_id);

CREATE TABLE IF NOT EXISTS custom_method_mappings (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL,   -- transactions.id in the ledger DB (app-enforced)
  bucket_id      TEXT NOT NULL,   -- bucket id from the client's template_snapshot (app-enforced)
  source         TEXT NOT NULL CHECK (source IN ('manual','ai','rule','override-recat')),
  confidence     REAL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_mappings_user_txn
  ON custom_method_mappings(user_id, transaction_id);
-- Bucket drilldown by bucket (migration 0111).
CREATE INDEX IF NOT EXISTS idx_custom_mappings_user_bucket
  ON custom_method_mappings(user_id, bucket_id);

-- ── pyf_flagged_transactions (migration 0093) ───────────────────────────────
-- Pay-Yourself-First "not yet recorded as a savings transfer" flags.
CREATE TABLE IF NOT EXISTS pyf_flagged_transactions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  transaction_id  TEXT NOT NULL,   -- transactions.id in the ledger DB (app-enforced)
  flagged_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at     TEXT,            -- NULL = open
  reviewed_by     TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pyf_flags_user_txn ON pyf_flagged_transactions(user_id, transaction_id);
CREATE INDEX IF NOT EXISTS idx_pyf_flags_user_open ON pyf_flagged_transactions(user_id, reviewed_at);

-- ── merchant_automap_overrides (migration 0105) ─────────────────────────────
-- Per-owner override of whether an "everything-store" merchant auto-maps.
CREATE TABLE IF NOT EXISTS merchant_automap_overrides (
  id                  TEXT PRIMARY KEY,
  user_id             TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,  -- budget OWNER id
  merchant_normalized TEXT NOT NULL,   -- normalizeMerchant() match key
  merchant_label      TEXT NOT NULL,   -- raw label as seen (display only)
  mode                TEXT NOT NULL CHECK (mode IN ('abstain','auto')),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mao_owner_merchant
  ON merchant_automap_overrides (user_id, merchant_normalized);
CREATE INDEX IF NOT EXISTS idx_mao_owner
  ON merchant_automap_overrides (user_id);

-- ── home_value_estimates (migration 0106) ───────────────────────────────────
-- Append-only AVM valuation trail for property accounts (see accounts.home_value_*).
CREATE TABLE IF NOT EXISTS home_value_estimates (
  id               TEXT PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,   -- denormalized owner for household reads
  provider         TEXT NOT NULL,
  value_cents      INTEGER NOT NULL,
  range_low_cents  INTEGER,
  range_high_cents INTEGER,
  confidence       REAL,            -- 0..1 when the provider supplies one; else NULL
  as_of            TEXT NOT NULL,   -- provider AVM instant (ISO-8601)
  source           TEXT NOT NULL CHECK (source IN ('initial','auto','manual_refresh')),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_home_value_estimates_account
  ON home_value_estimates(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_home_value_estimates_user
  ON home_value_estimates(user_id, created_at DESC);

-- ── coach payments (migration 0114) ─────────────────────────────────────────
-- v1 track-only invoicing: services/retainers + issued invoices. billing_*_ref
-- columns are RESERVED for v2 in-app collection (NULL in v1).
CREATE TABLE IF NOT EXISTS coach_services (
  id                 TEXT PRIMARY KEY,
  coach_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  description        TEXT,
  kind               TEXT NOT NULL
                       CHECK (kind IN ('one_off','package','recurring')),
  amount_cents       INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency           TEXT NOT NULL DEFAULT 'USD',
  recurring_interval TEXT
                       CHECK (recurring_interval IN ('month','year')),
  archived_at        TEXT,          -- soft delete (invoices reference this row)
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (
    (kind = 'recurring' AND recurring_interval IS NOT NULL) OR
    (kind <> 'recurring' AND recurring_interval IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_coach_services_coach
  ON coach_services(coach_id, archived_at);

CREATE TABLE IF NOT EXISTS coach_invoices (
  id                       TEXT PRIMARY KEY,
  coach_id                 TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  client_user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  service_id               TEXT REFERENCES coach_services(id),
  status                   TEXT NOT NULL DEFAULT 'draft'
                             CHECK (status IN ('draft','sent','paid','overdue','void','refunded')),
  amount_cents             INTEGER NOT NULL CHECK (amount_cents >= 0),   -- SNAPSHOT at issue time
  currency                 TEXT NOT NULL DEFAULT 'USD',
  memo                     TEXT,                    -- client-visible note
  pay_link_url             TEXT,                    -- v1 track-only collection link
  due_at                   TEXT,                    -- ISO date; drives 'overdue' at read time
  issued_at                TEXT,                    -- set on draft→sent
  paid_at                  TEXT,                    -- set on →paid (coach-marked in v1)
  voided_at                TEXT,
  billing_customer_ref     TEXT,                    -- v2-reserved, NULL in v1
  billing_payment_ref      TEXT,                    -- v2 webhook idempotency (unique index below)
  billing_subscription_ref TEXT,                    -- v2 recurring only
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_coach_invoices_coach
  ON coach_invoices(coach_id, status);
CREATE INDEX IF NOT EXISTS idx_coach_invoices_client
  ON coach_invoices(client_user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_coach_invoices_payment_ref
  ON coach_invoices(billing_payment_ref)
  WHERE billing_payment_ref IS NOT NULL;
-- Recurring-invoice generator joins/groups on service_id (migration 0130).
CREATE INDEX IF NOT EXISTS idx_coach_invoices_service
  ON coach_invoices(service_id, issued_at)
  WHERE service_id IS NOT NULL;

-- ── signup_attribution (migration 0117) ─────────────────────────────────────
-- First-touch marketing attribution, one row per user.
CREATE TABLE IF NOT EXISTS signup_attribution (
  user_id        TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  utm_source     TEXT,
  utm_medium     TEXT,
  utm_campaign   TEXT,
  referrer_host  TEXT,
  landing_path   TEXT,
  hdyhau         TEXT,
  first_touch_at TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ── testimonials (migration 0121) ───────────────────────────────────────────
-- User-submitted testimonials, admin-moderated before display.
CREATE TABLE IF NOT EXISTS testimonials (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  quote         TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  context_label TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_testimonials_status
  ON testimonials(status, created_at DESC);

-- ── referrals (migration 0122) ──────────────────────────────────────────────
-- Referral codes + redemptions (referrer/referee discount tracking).
CREATE TABLE IF NOT EXISTS referral_codes (
  user_id    TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  code       TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS referrals (
  id                        TEXT PRIMARY KEY,
  referrer_user_id          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  referee_user_id           TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  code                      TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending','rewarded','capped')),
  referee_discount_applied  INTEGER NOT NULL DEFAULT 0,
  referrer_discount_applied INTEGER NOT NULL DEFAULT 0,
  -- 0136: per-side discount outcome (applied|no_paid_sub|existing_discount|
  -- provider_error|deferred_claiming; NULL = pre-0136) — drives the webhook's
  -- deferred referrer-reward re-apply.
  referee_discount_outcome  TEXT,
  referrer_discount_outcome TEXT,
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  rewarded_at               TEXT
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer
  ON referrals(referrer_user_id, status, rewarded_at);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer_deferred
  ON referrals (referrer_user_id, rewarded_at)
  WHERE status = 'rewarded' AND referrer_discount_applied = 0;

-- ── coach_referrals (migration 0127) ────────────────────────────────────────
-- Coach-refers-coach loop — B2B twin of `referrals`, deliberately a PARALLEL
-- table (mirrors subscriptions vs coach_subscriptions) so the two programs'
-- queries stay disjoint and a person consumer-referred in the past can still
-- be coach-referred. `referral_codes` above is shared (one code per user).
CREATE TABLE IF NOT EXISTS coach_referrals (
  id                        TEXT PRIMARY KEY,
  referrer_user_id          TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  referee_user_id           TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  code                      TEXT NOT NULL,
  status                    TEXT NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending','rewarded','capped')),
  referee_discount_applied  INTEGER NOT NULL DEFAULT 0,
  referrer_discount_applied INTEGER NOT NULL DEFAULT 0,
  -- 0136: same per-side outcome columns as `referrals` (deferred rewards).
  referee_discount_outcome  TEXT,
  referrer_discount_outcome TEXT,
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  rewarded_at               TEXT
);
CREATE INDEX IF NOT EXISTS idx_coach_referrals_referrer
  ON coach_referrals(referrer_user_id, status, rewarded_at);
CREATE INDEX IF NOT EXISTS idx_coach_referrals_referrer_deferred
  ON coach_referrals (referrer_user_id, rewarded_at)
  WHERE status = 'rewarded' AND referrer_discount_applied = 0;

-- ── wrapped_shares (migration 0126) ─────────────────────────────────────────
-- Opt-in public share links for Compound Wrapped (/wrapped/share/<token>).
-- id = the unguessable share token (64 hex chars). snapshot = the FROZEN
-- whitelisted JSON captured at share time (counts/percentages/booleans/method
-- label only — never dollar amounts, account/merchant/category names); the
-- public page renders only this stored snapshot. Revoke stamps revoked_at
-- (never deleted); at most one active share per (user, year).
CREATE TABLE IF NOT EXISTS wrapped_shares (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  year        INTEGER NOT NULL,
  snapshot    TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_wrapped_shares_user_year
  ON wrapped_shares(user_id, year);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wrapped_shares_active
  ON wrapped_shares(user_id, year) WHERE revoked_at IS NULL;

-- ── user_activity_days (migration 0128) ─────────────────────────────────────
-- Per-day activity ledger — the DAU/WAU/retention + streak substrate.
-- INSERT OR IGNORE'd from the same throttled path that stamps
-- profiles.last_active_at (lib/sessions.ts refreshSessionActivity: web
-- middleware + /api/mobile/boot), so writes are already capped at 1/min/user
-- and only the first write of a UTC day inserts. platform = which client saw
-- the user first that day. Purged after 730 days by the daily cron; deleted
-- with the account.
CREATE TABLE IF NOT EXISTS user_activity_days (
  user_id       TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  day           TEXT NOT NULL,              -- UTC calendar day, YYYY-MM-DD
  platform      TEXT,                       -- 'web' | 'mobile' | NULL
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, day)
);
CREATE INDEX IF NOT EXISTS idx_user_activity_days_day
  ON user_activity_days(day);

-- ── user_achievements (migration 0129) ──────────────────────────────────────
-- Badge ledger for the Progress surface. Definitions (title/copy/emoji) live
-- in lib/achievements/badges.ts, NOT here — the ledger only records which
-- badge was earned when, plus a frozen `meta` JSON of the numbers that earned
-- it (recomputation drift can never un-earn a badge). Granted claim-first via
-- INSERT OR IGNORE (referrals-ledger idempotency family). Never age-purged;
-- deleted with the account.
CREATE TABLE IF NOT EXISTS user_achievements (
  user_id   TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  badge_key TEXT NOT NULL,
  earned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  meta      TEXT,
  PRIMARY KEY (user_id, badge_key)
);
CREATE INDEX IF NOT EXISTS idx_user_achievements_user
  ON user_achievements(user_id, earned_at DESC);

-- ── ops_counters (migration 0134) ────────────────────────────────────────────
-- D1-backed atomic operational counters (lib/ops-counters.ts) for GLOBAL
-- tripwire/breaker keys that many invocations bump concurrently — the daily
-- AI-call budget (`ai:calls:<date>`, lib/ai/budget.ts) and the Cloudflare
-- email health counters (`email_cf_sent:<month>` / `email_cf_failed:<day>`,
-- queue-consumer). Replaced the racy KV get-then-put counters (KV has no
-- atomic increment; ~1 write/sec/key) — a single-statement UPSERT here is
-- atomic under D1's single-writer semantics, like email_send_counters.
-- Rows are date-keyed; the daily LOG_RETENTION sweep prunes at 60 days.
CREATE TABLE IF NOT EXISTS ops_counters (
  counter_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ops_counters_updated ON ops_counters(updated_at);
