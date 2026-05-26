-- compound-cache D1 schema.
--
-- This database holds GLOBAL shared cache rows — values that don't
-- belong to any one user, are derived/recomputable, and benefit from
-- cross-user reuse. Wiping this DB is non-destructive to user data;
-- the worst case is re-enriching every merchant from scratch.
--
-- Bindings: DB_CACHE on both the main and consumer workers.
--
-- ── merchant_intelligence ───────────────────────────────────────────────
-- Cached output of a third-party enrich call (Plaid Enrich primarily;
-- structure also accommodates other providers later). Keyed by a stable
-- hash of the normalized raw transaction description.
--
-- Why hash, not raw description: descriptions can be long and contain
-- punctuation/whitespace variation that breaks indexed equality lookup.
-- A SHA-256 prefix gives us a small, fixed-width primary key with no
-- collision risk at our merchant scale (~10k–100k uniques).
--
-- Lookup pattern in lib/merchants/intelligence.ts:
--   1. normalize description → SHA-256 → 16-char hex prefix
--   2. SELECT * FROM merchant_intelligence WHERE id = ?
--   3. hit  → bump hit_count via UPDATE … SET hit_count = hit_count + 1
--             (fire-and-forget; doesn't block the sync write)
--   4. miss → INSERT placeholder row, queue async enrich job
--
-- enrich_status:
--   'pending'  — placeholder row queued, no enrich data yet
--   'ok'       — enrich returned data; fields below populated
--   'failed'   — enrich call returned an error (404, rate-limited, etc).
--                Stored so we don't infinitely retry; cron resets
--                'failed' rows older than 7 days to 'pending' for a fresh
--                attempt.
--   'disabled' — enrich is not licensed in this environment. The row was
--                created on demand; when enrich is enabled the cron flips
--                these to 'pending' and re-fetches.
CREATE TABLE IF NOT EXISTS merchant_intelligence (
  id                 TEXT PRIMARY KEY,             -- 16-char SHA-256 hex prefix of normalized description
  raw_description    TEXT NOT NULL,                -- original (for debug + first-seen examples)
  normalized_key     TEXT NOT NULL,                -- normalizeMerchant() output, for fallback matching
  clean_merchant_name TEXT,                        -- e.g. "Starbucks"
  logo_url           TEXT,                         -- Plaid Enrich CDN URL (or other provider)
  website            TEXT,
  category_hint      TEXT,                         -- Plaid PFC primary
  category_hint_detail TEXT,                       -- Plaid PFC detailed (3-level)
  mcc                TEXT,                         -- 4-digit MCC code when known
  counterparty_name  TEXT,                         -- e.g. "Daycare LLC" for a Venmo payment
  counterparty_type  TEXT,                         -- merchant | financial_institution | payment_app | marketplace
  brand_logo_url     TEXT,                         -- parent brand logo when different from merchant_logo
  provider           TEXT NOT NULL DEFAULT 'plaid_enrich',
  enrich_status      TEXT NOT NULL DEFAULT 'pending'
    CHECK (enrich_status IN ('pending', 'ok', 'failed', 'disabled')),
  enrich_error       TEXT,                         -- last failure message (for ops triage)
  hit_count          INTEGER NOT NULL DEFAULT 0,   -- bumped on each cache hit
  first_seen_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  enriched_at        TEXT,                         -- timestamp of the enrich call that populated this row
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Status index drives the enrich queue worker (find 'pending' / 'disabled'
-- to fetch next), plus the cron sweep that resets stale 'failed' rows.
CREATE INDEX IF NOT EXISTS idx_merchant_intelligence_status
  ON merchant_intelligence(enrich_status);

-- Fallback fuzzy match by normalized key for cases where the same
-- merchant has multiple raw-description variants (Plaid jitter). Lets
-- the cache layer answer "I've never seen THIS description, but I've
-- seen the SAME merchant with a different description." Idempotent
-- across hash IDs, so a single merchant accumulates one row.
CREATE INDEX IF NOT EXISTS idx_merchant_intelligence_normalized
  ON merchant_intelligence(normalized_key);

-- Hit-count index for the prune cron: drop rows with hit_count = 0 + age
-- > 90 days as low-value, no-one-actually-used-this entries.
CREATE INDEX IF NOT EXISTS idx_merchant_intelligence_hit_count
  ON merchant_intelligence(hit_count, first_seen_at);

-- ── merchant_intelligence_audit ────────────────────────────────────────
-- Compact audit trail for enrich operations. Lets ops + the admin
-- dashboard see how many enrich calls were made, what the cost looks
-- like, and which merchants failed enrich (so we can correct them).
--
-- One row per enrich call (not per cache hit — hits are silent and only
-- bump hit_count). 30-day retention via daily cron.
CREATE TABLE IF NOT EXISTS merchant_intelligence_audit (
  id            TEXT PRIMARY KEY,
  merchant_id   TEXT NOT NULL REFERENCES merchant_intelligence(id) ON DELETE CASCADE,
  outcome       TEXT NOT NULL CHECK (outcome IN ('ok', 'failed')),
  error         TEXT,
  latency_ms    INTEGER,
  cost_cents    INTEGER,                           -- 0 if we forgo billing tracking; ~0.2 cents/call at $2/k
  called_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_merchant_intelligence_audit_called_at
  ON merchant_intelligence_audit(called_at DESC);
