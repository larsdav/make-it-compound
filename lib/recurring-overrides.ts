/**
 * User-controlled overrides for recurring-merchant detection.
 *
 *   - `exclude`        — drop this merchant from the recurring list even
 *                        if the 3-of-6-months heuristic catches it.
 *   - `force_include`  — add this merchant to the recurring list even if
 *                        the heuristic didn't catch it.
 *
 * Overrides are household-shared (see migration 0011) on the same model
 * as goals/budgets/debts. Solo users have household_id IS NULL.
 *
 * Detector consumers should call `getRecurringOverridesForUser` once at
 * the top of the compute path, then:
 *   - skip any merchant whose key is in `excludeSet`
 *   - after the normal filter, add force-include merchants if they have
 *     at least one transaction in the lookback window.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { getHouseholdKey } from "@/lib/household";

export type OverrideKind = "exclude" | "force_include";

export interface RecurringOverrides {
  excludeSet:      Set<string>;
  forceIncludeSet: Set<string>;
  /**
   * Map<merchantKey, frequencyMonths>. Billing cadence override — when
   * present, subscriptions/forecast code divides the average charge by
   * this to get the true monthly cost (e.g. quarterly Costco = 3).
   */
  frequencyByMerchant: Map<string, number>;
}

interface OverrideRow {
  merchant_key:     string;
  kind:             OverrideKind;
  frequency_months: number | null;
}

/**
 * Returns the override sets for the user's scope (household or solo).
 * Cheap: one indexed lookup against a tiny table.
 */
export async function getRecurringOverridesForUser(
  userId: string,
  env:    CompoundEnv,
): Promise<RecurringOverrides> {
  const { householdId } = await getHouseholdKey(userId, env);
  const rows = await env.DB_CORE
    .prepare(
      `SELECT merchant_key, kind, frequency_months FROM recurring_overrides
       WHERE (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
    )
    .bind(householdId, userId)
    .all<OverrideRow>();

  const excludeSet         = new Set<string>();
  const forceIncludeSet    = new Set<string>();
  const frequencyByMerchant = new Map<string, number>();
  for (const r of rows.results ?? []) {
    if (r.kind === "exclude")       excludeSet.add(r.merchant_key);
    if (r.kind === "force_include") forceIncludeSet.add(r.merchant_key);
    if (typeof r.frequency_months === "number" && r.frequency_months >= 1) {
      frequencyByMerchant.set(r.merchant_key, r.frequency_months);
    }
  }
  return { excludeSet, forceIncludeSet, frequencyByMerchant };
}

/**
 * Upsert an override. Flips kind cleanly: marking a merchant as
 * exclude after previously force_include just updates the kind.
 */
export async function setRecurringOverride(
  userId:      string,
  merchantKey: string,
  kind:        OverrideKind,
  env:         CompoundEnv,
): Promise<void> {
  const { householdId } = await getHouseholdKey(userId, env);

  // Find any existing override row in this scope first; UPDATE if so,
  // INSERT otherwise. The UNIQUE INDEX on COALESCE(household_id, user_id)
  // + merchant_key prevents duplicates but doesn't support a clean
  // ON CONFLICT clause across the COALESCE expression.
  const existing = await env.DB_CORE
    .prepare(
      `SELECT id FROM recurring_overrides
       WHERE merchant_key = ?
         AND (household_id = ? OR (household_id IS NULL AND user_id = ?))
       LIMIT 1`,
    )
    .bind(merchantKey, householdId, userId)
    .first<{ id: string }>();

  if (existing) {
    await env.DB_CORE
      .prepare(`UPDATE recurring_overrides SET kind = ? WHERE id = ?`)
      .bind(kind, existing.id)
      .run();
    return;
  }

  await env.DB_CORE
    .prepare(
      `INSERT INTO recurring_overrides (id, user_id, household_id, merchant_key, kind)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, householdId, merchantKey, kind)
    .run();
}

export async function clearRecurringOverride(
  userId:      string,
  merchantKey: string,
  env:         CompoundEnv,
): Promise<void> {
  const { householdId } = await getHouseholdKey(userId, env);
  await env.DB_CORE
    .prepare(
      `DELETE FROM recurring_overrides
       WHERE merchant_key = ?
         AND (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
    )
    .bind(merchantKey, householdId, userId)
    .run();
}

/**
 * Set or clear the billing-frequency override for a merchant. Frequency
 * is months between charges (1 = monthly, 3 = quarterly, 12 = annual).
 * Passing null clears the override.
 *
 * The override is stored on the same row as the exclude/force_include
 * flag. If no override row exists yet, this creates a "neutral" row
 * (kind defaults to 'force_include' since the user is implicitly
 * confirming the merchant is recurring by setting a frequency).
 */
export async function setRecurringFrequency(
  userId:          string,
  merchantKey:     string,
  frequencyMonths: number | null,
  env:             CompoundEnv,
): Promise<void> {
  if (frequencyMonths !== null && (!Number.isInteger(frequencyMonths) || frequencyMonths < 1 || frequencyMonths > 24)) {
    throw new Error("frequency_months must be an integer between 1 and 24");
  }
  const { householdId } = await getHouseholdKey(userId, env);
  const existing = await env.DB_CORE
    .prepare(
      `SELECT id FROM recurring_overrides
       WHERE merchant_key = ?
         AND (household_id = ? OR (household_id IS NULL AND user_id = ?))
       LIMIT 1`,
    )
    .bind(merchantKey, householdId, userId)
    .first<{ id: string }>();

  if (existing) {
    await env.DB_CORE
      .prepare(`UPDATE recurring_overrides SET frequency_months = ? WHERE id = ?`)
      .bind(frequencyMonths, existing.id)
      .run();
    return;
  }

  await env.DB_CORE
    .prepare(
      `INSERT INTO recurring_overrides (id, user_id, household_id, merchant_key, kind, frequency_months)
       VALUES (?, ?, ?, ?, 'force_include', ?)`,
    )
    .bind(crypto.randomUUID(), userId, householdId, merchantKey, frequencyMonths)
    .run();
}

/** All overrides — used by the settings UI to list excluded/force-included merchants. */
export async function listRecurringOverrides(
  userId: string,
  env:    CompoundEnv,
): Promise<{ merchant_key: string; kind: OverrideKind; created_at: string }[]> {
  const { householdId } = await getHouseholdKey(userId, env);
  const rows = await env.DB_CORE
    .prepare(
      `SELECT merchant_key, kind, created_at FROM recurring_overrides
       WHERE (household_id = ? OR (household_id IS NULL AND user_id = ?))
       ORDER BY created_at DESC`,
    )
    .bind(householdId, userId)
    .all<{ merchant_key: string; kind: OverrideKind; created_at: string }>();
  return rows.results ?? [];
}
