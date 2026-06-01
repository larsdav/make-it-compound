/**
 * System categories — auto-created per user, used by sync-time detectors
 * to bucket transfers and interest charges cleanly.
 *
 *   • "Credit card payment" (kind = 'transfer') — outflow from depository
 *     to a credit card the user owns. Excluded from spending totals so the
 *     original card purchases (already categorized) aren't double-counted.
 *   • "Interest paid"      (kind = 'interest') — bank-issued interest /
 *     finance charge line items. Surfaced on /app/interest as the "you
 *     paid $X this year" rollup; still counts toward spending because it
 *     IS money out of the household.
 *   • "Card reward"        (kind = 'reward')   — credit-card statement
 *     credits / cashback. Shows as a negative-amount row on the card
 *     account; left out of income totals because it's a liability
 *     reduction, not earned income. Net worth math handles it via the
 *     account balance, not the transaction sum.
 *
 * Idempotent: safe to call on every sync. Returns the resolved category IDs
 * so the detector can stamp `transactions.category_id` directly.
 */

import type { CompoundEnv } from "@/lib/db/env";

export const SYSTEM_CATEGORY_NAMES = {
  ccPayment:       "Credit card payment",
  accountTransfer: "Account transfer",
  interest:        "Interest paid",
  reward:          "Card reward",
} as const;

export interface SystemCategoryIds {
  ccPaymentId:       string;
  accountTransferId: string;
  interestId:        string;
  rewardId:          string;
}

async function findOrCreate(
  userId: string,
  name:   string,
  kind:   "transfer" | "interest" | "reward",
  icon:   string,
  color:  string,
  env:    CompoundEnv,
): Promise<string> {
  const existing = await env.DB_CORE
    .prepare("SELECT id FROM categories WHERE user_id = ? AND name = ? LIMIT 1")
    .bind(userId, name)
    .first<{ id: string }>();
  if (existing) {
    // Backfill `kind` if a pre-migration row exists under the same name.
    await env.DB_CORE
      .prepare("UPDATE categories SET kind = ? WHERE id = ? AND kind != ?")
      .bind(kind, existing.id, kind)
      .run();
    return existing.id;
  }
  const id = crypto.randomUUID();
  await env.DB_CORE
    .prepare(
      `INSERT INTO categories (id, user_id, name, icon, color, kind, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, 999)`,
    )
    .bind(id, userId, name, icon, color, kind)
    .run();
  return id;
}

/**
 * IDs of categories that should be excluded from spending aggregations
 * (today: anything kind = 'transfer'). Cached per-request only — call it
 * once at the top of an aggregation path.
 */
export async function getTransferCategoryIds(
  userId: string,
  env:    CompoundEnv,
): Promise<string[]> {
  const { results } = await env.DB_CORE
    .prepare("SELECT id FROM categories WHERE user_id = ? AND kind = 'transfer' LIMIT 50")
    .bind(userId)
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
}

/**
 * Build a `AND category_id NOT IN (...)` snippet plus matching bind values
 * for a transactions query. Returns empty strings + array when there are no
 * transfer categories so the caller's prepared statement is still valid.
 */
export function transferExclusionClause(
  ids: string[],
): { sql: string; binds: string[] } {
  if (ids.length === 0) return { sql: "", binds: [] };
  const ph = ids.map(() => "?").join(",");
  return { sql: ` AND (category_id IS NULL OR category_id NOT IN (${ph}))`, binds: ids };
}

/**
 * Cross-user version for aggregate cash-flow queries (e.g. coach insights),
 * where a single query sums income + expense across many clients. Returns the
 * union of every listed user's `transfer` (exclude from spend) and `reward`
 * (exclude from income) category IDs — both must be removed from a combined
 * income/expense aggregation so transfers don't read as spending and cashback
 * doesn't read as income. IDs are globally unique per category row, so a
 * single `NOT IN (...)` over the union is correct.
 */
export async function getCashflowExcludedCategoryIdsForUsers(
  userIds: string[],
  env:     CompoundEnv,
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const ph = userIds.map(() => "?").join(",");
  const { results } = await env.DB_CORE
    .prepare(`SELECT id FROM categories WHERE user_id IN (${ph}) AND kind IN ('transfer','reward')`)
    .bind(...userIds)
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
}

export async function ensureSystemCategories(
  userId: string,
  env:    CompoundEnv,
): Promise<SystemCategoryIds> {
  const [ccPaymentId, accountTransferId, interestId, rewardId] = await Promise.all([
    findOrCreate(userId, SYSTEM_CATEGORY_NAMES.ccPayment,       "transfer", "💳", "#94A3B8", env),
    findOrCreate(userId, SYSTEM_CATEGORY_NAMES.accountTransfer, "transfer", "🔁", "#64748B", env),
    findOrCreate(userId, SYSTEM_CATEGORY_NAMES.interest,        "interest", "📈", "#F43F5E", env),
    findOrCreate(userId, SYSTEM_CATEGORY_NAMES.reward,          "reward",   "🎁", "#10B981", env),
  ]);
  return { ccPaymentId, accountTransferId, interestId, rewardId };
}

/**
 * IDs of categories that should be excluded from INCOME aggregations
 * (today: kind='reward'). Credit-card cashback / statement credits look
 * like income on the card account but they're a liability reduction, not
 * a household income event — counting them inflates "money in this month".
 */
export async function getRewardCategoryIds(
  userId: string,
  env:    CompoundEnv,
): Promise<string[]> {
  const { results } = await env.DB_CORE
    .prepare("SELECT id FROM categories WHERE user_id = ? AND kind = 'reward' LIMIT 50")
    .bind(userId)
    .all<{ id: string }>();
  return (results ?? []).map((r) => r.id);
}
