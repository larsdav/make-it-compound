-- 0075: tombstone deleted default category rules (compound-core)
-- Apply to: compound-core
--
-- seedDefaultCategoryRules (lib/onboarding/default-category-rules.ts) runs on
-- EVERY login, not just first sign-in, and its only idempotency guard is
-- "skip patterns that already have a category_rules row". So when a user
-- DELETES a seeded default rule, the row is gone and the next login happily
-- re-inserts it — the rule keeps coming back.
--
-- This table records which default patterns a user has dismissed. deleteCategoryRule
-- writes a tombstone when the deleted rule's pattern is one of the defaults, and
-- the seed skips any pattern tombstoned for that user. User-authored rules are
-- unaffected — only patterns present in DEFAULT_CATEGORY_RULES are ever tombstoned.
CREATE TABLE IF NOT EXISTS dismissed_default_rules (
  user_id    TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  pattern    TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, pattern)
);
