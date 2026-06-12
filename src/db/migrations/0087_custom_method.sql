-- Migration 0087 — Custom budget method (Sprint 4): coach-defined buckets.
-- Apply to: compound-core
--
-- 1. custom_method_templates — one ACTIVE template per coach (partial unique
--    index). The coach's own name + description for their framework.
-- 2. custom_method_buckets — the template's buckets. Soft-delete only
--    (is_archived): a bucket that has transactions mapped to it must keep its
--    row so historical mappings stay resolvable ("Archived bucket" label).
-- 3. custom_method_client_setup — one row per client on the custom method.
--    template_snapshot is a JSON copy of template + buckets AT SETUP TIME:
--    coach template edits never cascade onto existing clients (per-client
--    overrides rewrite this snapshot for that user only). The ONE cascading
--    field is color_ramp — purely visual, read live when the bucket id still
--    exists on the template.
-- 4. custom_method_bucket_targets — the client's personalized $ target per
--    bucket. bucket_id is APPLICATION-ENFORCED (no FK): per-client override
--    buckets exist only in that client's snapshot, not in
--    custom_method_buckets.
-- 5. custom_method_mappings — transaction→bucket assignments. transaction_id
--    lives in the ledger DBs (application-enforced, same as the zero-based
--    and 50/30/20 mapping tables); bucket_id is application-enforced for the
--    same snapshot reason as (4). source 'override-recat' marks rows
--    re-assigned by the post-override recategorization job.
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0087_custom_method.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0087_custom_method.sql

CREATE TABLE IF NOT EXISTS custom_method_templates (
  id          TEXT PRIMARY KEY,
  coach_id    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One template per coach for now (Sprint 4 scope); the partial index leaves
-- room for inactive historical templates if multiples ever ship.
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_template_active_per_coach
  ON custom_method_templates(coach_id) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS custom_method_buckets (
  id                   TEXT PRIMARY KEY,
  template_id          TEXT NOT NULL REFERENCES custom_method_templates(id) ON DELETE CASCADE,
  name                 TEXT NOT NULL,
  description          TEXT,
  -- 'fixed_amount' | 'percentage' | 'untargeted'
  target_type          TEXT NOT NULL CHECK (target_type IN ('fixed_amount','percentage','untargeted')),
  -- cents when fixed_amount, integer percentage when percentage, NULL when untargeted
  target_value         INTEGER,
  -- JSON array of example transaction strings — hints for the AI mapper
  example_transactions TEXT,
  -- design-system ramp key ('teal','amber','coral','purple','pink','blue','green','gray')
  color_ramp           TEXT NOT NULL,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  -- Soft delete: buckets with mappings are archived, never removed.
  is_archived          INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_custom_buckets_template
  ON custom_method_buckets(template_id, sort_order);

CREATE TABLE IF NOT EXISTS custom_method_client_setup (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  template_id       TEXT NOT NULL REFERENCES custom_method_templates(id),
  -- JSON copy of template + buckets at setup time (or at the latest
  -- per-client override). The client's bucket structure reads from HERE,
  -- never from the live template (color_ramp excepted — visual only).
  template_snapshot TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_setup_user
  ON custom_method_client_setup(user_id);

CREATE TABLE IF NOT EXISTS custom_method_bucket_targets (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Bucket id from the client's template_snapshot — application-enforced.
  bucket_id          TEXT NOT NULL,
  target_value_cents INTEGER NOT NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_targets_user_bucket
  ON custom_method_bucket_targets(user_id, bucket_id);

CREATE TABLE IF NOT EXISTS custom_method_mappings (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- transactions.id in the user's ledger DB — application-enforced.
  transaction_id TEXT NOT NULL,
  -- Bucket id from the client's template_snapshot — application-enforced.
  bucket_id      TEXT NOT NULL,
  -- 'override-recat' = re-assigned by the post-override recategorization job.
  source         TEXT NOT NULL CHECK (source IN ('manual','ai','rule','override-recat')),
  confidence     REAL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One mapping per transaction per user (manual re-assign replaces the AI row).
CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_mappings_user_txn
  ON custom_method_mappings(user_id, transaction_id);
