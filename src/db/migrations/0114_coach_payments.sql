-- Migration 0114 — coach payments (services + invoices). v1 = TRACK-ONLY.
-- Apply to: compound-core
--
-- Gives independent financial coaches invoicing + payment TRACKING from their
-- clients, inside the platform that already holds the client's financial
-- picture (budget/spend/goals). v1 does NOT process money: Compound tracks
-- invoice status (draft → sent → paid/overdue/void) while the coach collects
-- via their own payment link (PayPal/Venmo/etc.). Real payment collection +
-- payouts are a v2 concern behind a sub-merchant provider (Braintree/PayPal
-- Commerce Platform) — the billing_*_ref columns below are reserved for that
-- upgrade and stay NULL in v1.
--
-- Design decisions (LOCKED 2026-07-01): see docs/coach-payments-v1-design.md.
--
-- RLS boundary (load-bearing): coaches are read-only over CLIENT data. These
-- tables are COACH-OWNED and client-REFERENCED (the sponsored_seats pattern) —
-- keyed by coach_id as the writer, with client_user_id only a reference. A
-- client never gains a write path here; payment status is written by the coach
-- action (mark-paid) or the recurring-invoice generator, never by the client.
--
-- Lives in compound-core alongside coach_connections / sponsored_seats (same
-- access pattern, gating-adjacent, low row volume). Coach↔client INTERACTION
-- tables (messages, action items) stay in compound-sessions; these are billing.
--
-- Behavioral contract (when built): specs/coach-payments.md (this doc is the
-- draft that becomes that spec, change-coupled with the code per governance).
--
-- Apply command:
--   npx wrangler d1 execute compound-core      --remote --file=src/db/migrations/0114_coach_payments.sql
--   npx wrangler d1 execute compound-core-dev  --remote --file=src/db/migrations/0114_coach_payments.sql

-- ── Reusable offerings a coach defines ──────────────────────────────────────
CREATE TABLE IF NOT EXISTS coach_services (
  id                 TEXT PRIMARY KEY,
  coach_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,                 -- "90-day program", "Monthly retainer"
  description        TEXT,
  kind               TEXT NOT NULL
                       CHECK (kind IN ('one_off','package','recurring')),
  amount_cents       INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency           TEXT NOT NULL DEFAULT 'USD',
  -- Set only when kind='recurring'. v1 "recurring" = Compound auto-GENERATES a
  -- fresh invoice each interval + reminds the coach/client to collect via their
  -- link (NOT processor auto-billing — that's v2). A partial CHECK enforces the
  -- pairing: a recurring service must have an interval; a non-recurring must not.
  recurring_interval TEXT
                       CHECK (recurring_interval IN ('month','year')),
  archived_at        TEXT,                          -- soft delete (invoices reference this row; never hard-delete)
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (
    (kind = 'recurring' AND recurring_interval IS NOT NULL) OR
    (kind <> 'recurring' AND recurring_interval IS NULL)
  )
);

-- List/manage a coach's active offerings.
CREATE INDEX IF NOT EXISTS idx_coach_services_coach
  ON coach_services(coach_id, archived_at);

-- ── An issued bill (coach-owned, client-referenced) ─────────────────────────
CREATE TABLE IF NOT EXISTS coach_invoices (
  id                       TEXT PRIMARY KEY,
  coach_id                 TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  client_user_id           TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  -- Nullable: an ad-hoc invoice needn't come from a saved service. When set,
  -- ON DELETE RESTRICT would break soft-delete semantics, so services are
  -- soft-deleted (archived_at) and the FK stays intact for history.
  service_id               TEXT REFERENCES coach_services(id),
  status                   TEXT NOT NULL DEFAULT 'draft'
                             CHECK (status IN ('draft','sent','paid','overdue','void','refunded')),
  -- Amount SNAPSHOT at issue time — the service's price can change later; the
  -- invoice must not. Always the source of truth for what was billed.
  amount_cents             INTEGER NOT NULL CHECK (amount_cents >= 0),
  currency                 TEXT NOT NULL DEFAULT 'USD',
  memo                     TEXT,                    -- client-visible note
  -- v1 track-only: the coach's own collection link shown to the client.
  pay_link_url             TEXT,
  due_at                   TEXT,                    -- ISO date; drives 'overdue' (derived at read time)
  issued_at                TEXT,                    -- set on draft→sent
  paid_at                  TEXT,                    -- set on →paid (coach-marked in v1)
  voided_at                TEXT,
  -- Provider-opaque refs — RESERVED for v2 in-app collection. NEVER a
  -- processor-specific column name (billing-abstraction rule). NULL in v1.
  billing_customer_ref     TEXT,
  billing_payment_ref      TEXT,                    -- v2 webhook idempotency (unique index below)
  billing_subscription_ref TEXT,                    -- v2 recurring only
  created_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Coach dashboard: invoices by status.
CREATE INDEX IF NOT EXISTS idx_coach_invoices_coach
  ON coach_invoices(coach_id, status);

-- Client's read projection: "my invoices" (folds into the subscription screen).
CREATE INDEX IF NOT EXISTS idx_coach_invoices_client
  ON coach_invoices(client_user_id, status);

-- v2 webhook idempotency — a processor payment maps to at most one invoice.
-- Partial (WHERE NOT NULL) so v1's all-NULL refs don't collide.
CREATE UNIQUE INDEX IF NOT EXISTS idx_coach_invoices_payment_ref
  ON coach_invoices(billing_payment_ref)
  WHERE billing_payment_ref IS NOT NULL;
