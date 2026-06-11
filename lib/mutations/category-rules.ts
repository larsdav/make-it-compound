/**
 * Shared helpers for category-rule mutations — used by BOTH the Server
 * Actions in app/(app)/_actions/categories.ts and the REST mirrors under
 * /api/category-rules (mobile parity).
 *
 * The validation here is behavior, not just input hygiene: a payment-network
 * wildcard (Venmo with no amount) is silently dead in the matcher, and the
 * ON CONFLICT target below must list all three columns of the unique index
 * idx_category_rules_scope_pattern_amount (migration 0019). Keeping both
 * surfaces on this one implementation prevents them drifting apart.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";
import { isPaymentNetwork } from "@/lib/merchants/variable-spend";

export interface CategoryRuleData {
  /** Verbatim merchant pattern as the user typed it. */
  pattern: string;
  matchType: string;
  categoryId: string;
  /** null = any amount. Required for payment-network merchants. */
  amountCents: number | null;
}

export type PrepareRuleResult =
  | { ok: true; normalized: string }
  | { ok: false; code: "unusable_pattern" | "wire_needs_amount"; message: string };

/**
 * Normalize + validate a rule pattern the same way the matcher will read it.
 * Pure — both surfaces call this before writing.
 */
export function prepareRuleInput(pattern: string, amountCents: number | null): PrepareRuleResult {
  const normalized = normalizeMerchant(pattern);
  if (!isUsableRuleKey(normalized)) {
    return {
      ok: false,
      code: "unusable_pattern",
      message: "Pattern is too short or too long after normalization.",
    };
  }
  // Payment-network merchants (Venmo, Zelle, Cash App, PayPal, Apple Cash)
  // carry many kinds of charges under one name, so the matcher skips
  // any-amount rules for them (match-rule Pass 4). A wildcard rule here would
  // be silently dead — reject it up front with an actionable message.
  if (isPaymentNetwork(normalized) && amountCents == null) {
    return {
      ok: false,
      code: "wire_needs_amount",
      message:
        "Venmo, Zelle, and similar payment apps need an exact amount — an any-amount rule never matches.",
    };
  }
  return { ok: true, normalized };
}

/**
 * Insert (or upsert by scope+pattern+amount) a category rule.
 * `normalized` must come from `prepareRuleInput`.
 */
export async function dbCreateCategoryRule(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  data: CategoryRuleData,
  normalized: string,
): Promise<void> {
  // ON CONFLICT target MUST list all three columns of the unique index
  // idx_category_rules_scope_pattern_amount (migration 0019):
  // (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1)).
  // A two-column target raises "ON CONFLICT clause does not match any
  // PRIMARY KEY or UNIQUE constraint".
  await db
    .prepare(
      `INSERT INTO category_rules
         (id, user_id, household_id, pattern, pattern_normalized, match_type, category_id, amount_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (COALESCE(household_id, user_id), pattern_normalized, COALESCE(amount_cents, -1)) DO UPDATE SET
         pattern     = excluded.pattern,
         match_type  = excluded.match_type,
         category_id = excluded.category_id`,
    )
    .bind(
      crypto.randomUUID(), userId, householdId,
      data.pattern, normalized, data.matchType, data.categoryId, data.amountCents,
    )
    .run();
}

/**
 * Delete a rule the caller may touch (their household's rules OR their own
 * pre-household solo rules), and tombstone seeded defaults so the every-login
 * re-seed (see lib/onboarding/default-category-rules + migration 0075)
 * doesn't resurrect them. Returns true when a row was deleted.
 */
export async function dbDeleteCategoryRule(
  db: D1Queryable,
  userId: string,
  householdId: string | null,
  ruleId: string,
): Promise<boolean> {
  let deletedPattern: string | null = null;
  let changes = 0;
  if (householdId) {
    const row = await db
      .prepare(
        `SELECT pattern FROM category_rules
         WHERE id = ? AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
      )
      .bind(ruleId, householdId, userId)
      .first<{ pattern: string }>();
    deletedPattern = row?.pattern ?? null;
    const res = await db
      .prepare(
        `DELETE FROM category_rules
         WHERE id = ? AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
      )
      .bind(ruleId, householdId, userId)
      .run();
    changes = res.meta?.changes ?? 0;
  } else {
    const row = await db
      .prepare("SELECT pattern FROM category_rules WHERE id = ? AND user_id = ? AND household_id IS NULL")
      .bind(ruleId, userId)
      .first<{ pattern: string }>();
    deletedPattern = row?.pattern ?? null;
    const res = await db
      .prepare("DELETE FROM category_rules WHERE id = ? AND user_id = ? AND household_id IS NULL")
      .bind(ruleId, userId)
      .run();
    changes = res.meta?.changes ?? 0;
  }

  if (deletedPattern) {
    const { DEFAULT_RULE_PATTERNS } = await import("@/lib/onboarding/default-category-rules");
    if (DEFAULT_RULE_PATTERNS.has(deletedPattern)) {
      await db
        .prepare("INSERT OR IGNORE INTO dismissed_default_rules (user_id, pattern) VALUES (?, ?)")
        .bind(userId, deletedPattern)
        .run();
    }
  }
  return changes > 0;
}
