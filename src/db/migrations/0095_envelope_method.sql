-- Migration 0095 — Envelope budget method (Sprint 7).
-- Apply to: compound-core
--
-- Envelope = "zero-based plus carry": fund named envelopes each month, spend
-- them down, and the unspent (or overdrawn — NEGATIVE carries forward, strict
-- semantics) balance rolls into next month.
--
-- Three tables:
--   • envelope_buckets — the definition (name, funding, color). Soft-delete
--     only (deleted_at): historical ledger rows + mappings must stay valid.
--   • envelope_ledger — ONE row per envelope per month, the carry snapshot.
--     carry_in_cents MAY BE NEGATIVE. carry_out is NEVER stored — it is
--     always derived: funded_cents + carry_in_cents − netSpend(month).
--     Rows are inserted lazily by ensureEnvelopeMonth on first read of a
--     month (no cron) — see lib/budget-methods/envelope/setup.ts.
--   • envelope_transaction_mappings — txn→envelope assignment, same cross-DB
--     shape as zero_based_transaction_mappings (transactions live in the
--     ledger DBs, so transaction_id is application-enforced).
--
-- ALSO fixes a latent Sprint-6 gap: the budget_method CHECK constraints on
-- budget_setup / coach_settings / coach_profiles still listed only the
-- original four methods — 'pay_yourself_first' was never added (migration
-- 0093 created only pyf_flagged_transactions), so a PYF setup INSERT
-- violates the CHECK at the database level. SQLite can't alter a CHECK in
-- place, so all three tables are rebuilt here with the full six-method list
-- (same pattern as migrations 0088/0092). NOTE for future methods: adding a
-- value to BUDGET_METHODS requires repeating this rebuild.
--
-- Behavioral contract: specs/budget-methods.md §Envelope (Sprint 7).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0095_envelope_method.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0095_envelope_method.sql

PRAGMA defer_foreign_keys = true;

-- ── budget_setup rebuild: widen budget_method CHECK to all six methods ──────

CREATE TABLE budget_setup_new (
  id                   TEXT PRIMARY KEY,
  user_id              TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  budget_method        TEXT NOT NULL
                         CHECK (budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom','pay_yourself_first','envelope')),
  setup_version        INTEGER NOT NULL DEFAULT 1,
  monthly_income_cents INTEGER,
  method_data          TEXT NOT NULL DEFAULT '{}',
  completed_at         TEXT,
  -- Archive pattern (migration 0088): a method change stamps these instead
  -- of deleting the row. 'expired' (0092) marks a cancelled setup that aged
  -- past the 12-month restore window at reactivation time.
  archived_at          TEXT,
  archived_reason      TEXT
                         CHECK (archived_reason IS NULL
                                OR archived_reason IN ('method_change','coach_reset','user_request','abandoned','expired')),
  -- Subscription cancellation stamp (0092) — orthogonal to archived_at;
  -- both can be set. Active = archived_at IS NULL AND cancelled_at IS NULL.
  cancelled_at         TEXT,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO budget_setup_new
  (id, user_id, budget_method, setup_version, monthly_income_cents, method_data,
   completed_at, archived_at, archived_reason, cancelled_at, created_at, updated_at)
SELECT
  id, user_id, budget_method, setup_version, monthly_income_cents, method_data,
  completed_at, archived_at, archived_reason, cancelled_at, created_at, updated_at
FROM budget_setup;

DROP TABLE budget_setup;
ALTER TABLE budget_setup_new RENAME TO budget_setup;

CREATE INDEX IF NOT EXISTS idx_budget_setup_method ON budget_setup(budget_method);
CREATE UNIQUE INDEX IF NOT EXISTS idx_budget_setup_active_user
  ON budget_setup(user_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_budget_setup_user ON budget_setup(user_id);

-- ── coach_settings rebuild: widen default_budget_method CHECK ───────────────

CREATE TABLE coach_settings_new (
  id                    TEXT PRIMARY KEY,
  coach_id              TEXT NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  default_budget_method TEXT NOT NULL DEFAULT 'plan_ahead'
                          CHECK (default_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom','pay_yourself_first','envelope')),
  -- 0 = coach's method always wins; 1 = client sees the picker with the
  -- coach's default pre-selected.
  allow_client_choice   INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

INSERT INTO coach_settings_new
  (id, coach_id, default_budget_method, allow_client_choice, created_at, updated_at)
SELECT
  id, coach_id, default_budget_method, allow_client_choice, created_at, updated_at
FROM coach_settings;

DROP TABLE coach_settings;
ALTER TABLE coach_settings_new RENAME TO coach_settings;

-- ── coach_profiles rebuild: widen preferred_budget_method CHECK ─────────────
-- Column order matches the LIVE table exactly (original columns + the
-- ALTER-appended tail) so the INSERT…SELECT column lists can't skew.

CREATE TABLE coach_profiles_new (
  id                    TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  display_name          TEXT NOT NULL,
  bio                   TEXT,
  specialties           TEXT NOT NULL DEFAULT '[]', -- JSON array
  website               TEXT,
  connection_code       TEXT UNIQUE,
  application_status    TEXT NOT NULL DEFAULT 'pending'
                          CHECK (application_status IN ('pending','approved','rejected','withdrawn')),
  application_data      TEXT,
  approved_at           TEXT,
  approved_by           TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  rejected_at           TEXT,
  rejection_reason      TEXT,
  is_accepting_clients  INTEGER NOT NULL DEFAULT 1,
  client_limit          INTEGER NOT NULL DEFAULT 10,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  booking_url           TEXT,
  avatar_r2_key         TEXT,
  short_bio             TEXT,
  public_slug           TEXT,
  brand_logo_r2_key     TEXT,
  brand_tagline         TEXT,
  email                 TEXT,
  admin_review_note     TEXT,
  submitted_at          TEXT,
  practice_description  TEXT,
  preferred_budget_method TEXT
    CHECK (preferred_budget_method IN ('plan_ahead','zero_based','fifty_thirty_twenty','custom','pay_yourself_first','envelope')),
  preferred_allow_client_choice INTEGER
    CHECK (preferred_allow_client_choice IN (0,1))
);

INSERT INTO coach_profiles_new
  (id, display_name, bio, specialties, website, connection_code,
   application_status, application_data, approved_at, approved_by, rejected_at,
   rejection_reason, is_accepting_clients, client_limit, created_at, updated_at,
   booking_url, avatar_r2_key, short_bio, public_slug, brand_logo_r2_key,
   brand_tagline, email, admin_review_note, submitted_at, practice_description,
   preferred_budget_method, preferred_allow_client_choice)
SELECT
  id, display_name, bio, specialties, website, connection_code,
  application_status, application_data, approved_at, approved_by, rejected_at,
  rejection_reason, is_accepting_clients, client_limit, created_at, updated_at,
  booking_url, avatar_r2_key, short_bio, public_slug, brand_logo_r2_key,
  brand_tagline, email, admin_review_note, submitted_at, practice_description,
  preferred_budget_method, preferred_allow_client_choice
FROM coach_profiles;

DROP TABLE coach_profiles;
ALTER TABLE coach_profiles_new RENAME TO coach_profiles;

CREATE INDEX IF NOT EXISTS idx_coach_profiles_status    ON coach_profiles(application_status);
CREATE INDEX IF NOT EXISTS idx_coach_profiles_accepting ON coach_profiles(is_accepting_clients)
  WHERE application_status = 'approved';
CREATE UNIQUE INDEX IF NOT EXISTS coach_profiles_public_slug_unique
  ON coach_profiles (public_slug)
  WHERE public_slug IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_coach_profiles_pending_submitted
  ON coach_profiles(submitted_at)
  WHERE application_status = 'pending';

-- ── Envelope tables ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS envelope_buckets (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name                  TEXT NOT NULL,
  -- Design-system ramp key (teal/amber/coral/…), never a hex value.
  color                 TEXT,
  monthly_funding_cents INTEGER NOT NULL DEFAULT 0,
  sort_order            INTEGER NOT NULL DEFAULT 0,
  -- Soft delete (Gap-13 style) — never hard-delete once mapped or rolled.
  deleted_at            TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_envelope_buckets_user ON envelope_buckets(user_id, deleted_at);

CREATE TABLE IF NOT EXISTS envelope_ledger (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  envelope_id     TEXT NOT NULL REFERENCES envelope_buckets(id) ON DELETE CASCADE,
  -- YYYY-MM-01.
  month           TEXT NOT NULL,
  -- Funding snapshot taken at roll time — frozen; later funding edits affect
  -- FUTURE months only.
  funded_cents    INTEGER NOT NULL,
  -- Prior month's derived carry_out. MAY BE NEGATIVE (strict envelope:
  -- overspend starts the next month in the hole). Snapshot — never
  -- recomputed after roll (back-dated edits to a closed month do not ripple).
  carry_in_cents  INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Idempotent lazy roll: concurrent first-reads INSERT OR IGNORE on this key.
CREATE UNIQUE INDEX IF NOT EXISTS idx_envelope_ledger_user_env_month
  ON envelope_ledger(user_id, envelope_id, month);
CREATE INDEX IF NOT EXISTS idx_envelope_ledger_user_month ON envelope_ledger(user_id, month);

CREATE TABLE IF NOT EXISTS envelope_transaction_mappings (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- transactions.id in the user's ledger DB — application-enforced.
  transaction_id  TEXT NOT NULL,
  envelope_id     TEXT NOT NULL REFERENCES envelope_buckets(id) ON DELETE CASCADE,
  -- 'manual' | 'ai' — manual always wins; AI inserts are INSERT OR IGNORE.
  source          TEXT NOT NULL DEFAULT 'manual',
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_envelope_mappings_user_txn
  ON envelope_transaction_mappings(user_id, transaction_id);
CREATE INDEX IF NOT EXISTS idx_envelope_mappings_user_env
  ON envelope_transaction_mappings(user_id, envelope_id);
