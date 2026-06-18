/**
 * Shared "make this a rule" learner — create/replace a category_rule from one
 * categorized transaction and back-apply it across the household's history.
 *
 * Extracted from the `updateTransactionCategory` Server Action (2026-06-12
 * parity fix) so the REST mirror (`PATCH /api/transactions/[id]` with
 * `createRule: true`) shares the exact same write path. Two rule shapes,
 * picked by what Plaid Enrich has populated on the row:
 *
 *   1. ENTITY-KEYED (preferred). When merchant_entity_id is set, the rule is
 *      written with entity_id (+ counterparty_entity_id for pass-throughs).
 *      Future syncs match on Plaid's stable entity, not our regex-derived
 *      normalized string — robust across description jitter.
 *
 *   2. PATTERN-KEYED (legacy fallback). When the row hasn't been enriched
 *      yet, fall back to the migration-0019 (pattern_normalized, amount_cents)
 *      shape. The matcher reads both; entity wins per its pass order.
 *
 * Payment-network wires (Venmo, Zelle, Cash App, PayPal, Apple Cash) bind to
 * the exact amount — one merchant string covers rent, daycare, gifts — while
 * ordinary merchants get one merchant-wide rule.
 *
 * EVERYTHING-STORES are the exception (2026-06-18): Amazon/eBay/Etsy/Walmart/
 * Target (isMultiCategoryRetailer) sell across too many categories for any one
 * to be right, so "apply to all" must NEVER learn a blanket rule for them — one
 * "Amazon → Groceries" correction would mislabel every future Amazon order.
 * The single-row change still sticks (the caller wrote it first); this helper
 * just refuses to generalize it. Returns whether a rule was actually learned so
 * the caller can message honestly.
 *
 * Best-effort by contract: callers must NOT fail the user's category change
 * because the rule write hit a hiccup — wrap the call in try/catch (both
 * callers do) or treat a throw as non-fatal.
 */

import type { D1Queryable } from "@/lib/db/server-session";
import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdKey, getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { normalizeMerchant, isUsableRuleKey } from "@/lib/merchants/normalize";
import { isPaymentNetwork, isMultiCategoryRetailer } from "@/lib/merchants/variable-spend";

export interface RuleLearnSource {
  /** The transaction the user just categorized (excluded from back-apply). */
  transactionId:        string;
  categoryId:           string;
  rawMerchant:          string;
  amountCents:          number;
  entityId:             string | null;
  counterpartyEntityId: string | null;
}

/**
 * Returns true when the source row can produce a usable rule at all —
 * callers can skip the (best-effort) write entirely when false.
 */
export function canLearnRule(src: Pick<RuleLearnSource, "rawMerchant" | "entityId">): boolean {
  return src.entityId != null || isUsableRuleKey(normalizeMerchant(src.rawMerchant));
}

export async function dbLearnCategoryRuleAndBackApply(
  core:   D1Queryable,
  ledger: D1Queryable,
  userId: string,
  env:    CompoundEnv,
  src:    RuleLearnSource,
): Promise<boolean> {
  const { transactionId: id, categoryId, rawMerchant, amountCents, entityId, counterpartyEntityId } = src;
  const normalizedKey = normalizeMerchant(rawMerchant);
  const isWire        = isPaymentNetwork(normalizedKey);
  const ruleAmount    = isWire && amountCents !== 0 ? amountCents : null;
  const useEntityKey  = entityId != null;

  if (!useEntityKey && !isUsableRuleKey(normalizedKey)) return false;

  // Everything-stores never get a blanket rule (2026-06-18) — the single-row
  // category the caller already wrote stands, but it must not generalize.
  if (isMultiCategoryRetailer(normalizedKey)) return false;

  const { householdId } = await getHouseholdKey(userId, env);

  if (useEntityKey) {
    // Entity-keyed write. (scope, entity_id, counterparty_entity_id) is the
    // unique tuple — upsert by looking up any conflicting row first. SQLite
    // has no INSERT … ON CONFLICT for partial unique indexes that include
    // COALESCE(), so this is two steps.
    const cpForUnique = counterpartyEntityId ?? "";
    const existing = householdId
      ? await core
          .prepare(`SELECT id FROM category_rules
                    WHERE household_id = ? AND entity_id = ?
                      AND COALESCE(counterparty_entity_id, '') = ?
                    LIMIT 1`)
          .bind(householdId, entityId, cpForUnique)
          .first<{ id: string }>()
      : await core
          .prepare(`SELECT id FROM category_rules
                    WHERE user_id = ? AND (household_id IS NULL)
                      AND entity_id = ?
                      AND COALESCE(counterparty_entity_id, '') = ?
                    LIMIT 1`)
          .bind(userId, entityId, cpForUnique)
          .first<{ id: string }>();

    if (existing) {
      await core
        .prepare(`UPDATE category_rules SET category_id = ?, match_type = 'contains' WHERE id = ?`)
        .bind(categoryId, existing.id)
        .run();
    } else {
      await core
        .prepare(
          `INSERT INTO category_rules
             (id, user_id, household_id, pattern, pattern_normalized,
              match_type, category_id, entity_id, counterparty_entity_id)
           VALUES (?, ?, ?, ?, ?, 'contains', ?, ?, ?)`,
        )
        .bind(
          crypto.randomUUID(), userId, householdId,
          rawMerchant.trim(), normalizedKey || rawMerchant.trim().toUpperCase(),
          categoryId, entityId, counterpartyEntityId,
        )
        .run();
    }
  } else {
    // Legacy pattern-keyed path. Lookup keyed on (scope, pattern, amount)
    // per migration 0019. Pass-through merchants bind to the exact amount;
    // normal merchants use amount=NULL.
    const existing = householdId
      ? await core
          .prepare(`SELECT id FROM category_rules
                    WHERE household_id = ? AND pattern_normalized = ?
                      AND ((? IS NULL AND amount_cents IS NULL) OR amount_cents = ?)
                    LIMIT 1`)
          .bind(householdId, normalizedKey, ruleAmount, ruleAmount)
          .first<{ id: string }>()
      : await core
          .prepare(`SELECT id FROM category_rules
                    WHERE user_id = ? AND (household_id IS NULL)
                      AND pattern_normalized = ?
                      AND ((? IS NULL AND amount_cents IS NULL) OR amount_cents = ?)
                    LIMIT 1`)
          .bind(userId, normalizedKey, ruleAmount, ruleAmount)
          .first<{ id: string }>();

    if (existing) {
      await core
        .prepare(`UPDATE category_rules SET category_id = ?, match_type = 'contains' WHERE id = ?`)
        .bind(categoryId, existing.id)
        .run();
    } else {
      await core
        .prepare(
          `INSERT INTO category_rules
             (id, user_id, household_id, pattern, pattern_normalized,
              match_type, category_id, amount_cents)
           VALUES (?, ?, ?, ?, ?, 'contains', ?, ?)`,
        )
        .bind(crypto.randomUUID(), userId, householdId, rawMerchant.trim(), normalizedKey, categoryId, ruleAmount)
        .run();
    }
  }

  // Back-apply to every other matching transaction in the scope.
  //   • Entity-keyed: indexed match on (user_id, merchant_entity_id) and
  //     (when set) counterparty_entity_id.
  //   • Pattern-keyed: fall back to the legacy LIKE scan.
  const scope = await getHouseholdReadScope(userId, env);
  const sc = householdScopeSql(scope, "user_id");

  if (useEntityKey) {
    if (counterpartyEntityId) {
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?,
             ai_confidence = 'high',
             category_source = 'rule',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE ${sc.whereClause} AND id != ?
             AND merchant_entity_id     = ?
             AND counterparty_entity_id = ?`,
        )
        .bind(categoryId, ...sc.binds, id, entityId, counterpartyEntityId)
        .run();
    } else {
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?,
             ai_confidence = 'high',
             category_source = 'rule',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE ${sc.whereClause} AND id != ?
             AND merchant_entity_id = ?`,
        )
        .bind(categoryId, ...sc.binds, id, entityId)
        .run();
    }
  } else {
    const likePattern = `%${normalizedKey}%`;
    if (isWire && ruleAmount !== null) {
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?,
             ai_confidence = 'high',
             category_source = 'rule',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE ${sc.whereClause} AND id != ?
             AND amount_cents = ?
             AND (UPPER(merchant_name) LIKE ? OR UPPER(name) LIKE ?)`,
        )
        .bind(categoryId, ...sc.binds, id, ruleAmount, likePattern, likePattern)
        .run();
    } else {
      await ledger
        .prepare(
          `UPDATE transactions SET category_id = ?,
             ai_confidence = 'high',
             category_source = 'rule',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE ${sc.whereClause} AND id != ?
             AND (UPPER(merchant_name) LIKE ? OR UPPER(name) LIKE ?)`,
        )
        .bind(categoryId, ...sc.binds, id, likePattern, likePattern)
        .run();
    }
  }
  return true;
}
