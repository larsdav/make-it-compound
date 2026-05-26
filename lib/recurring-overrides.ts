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
import { normalizeMerchant } from "@/lib/merchants/normalize";

export type OverrideKind = "exclude" | "force_include";

export interface RecurringOverrides {
  excludeSet:      Set<string>;
  forceIncludeSet: Set<string>;
  /**
   * Months-based billing cadence override (1 = monthly, 3 = quarterly,
   * 12 = annual). Subscriptions/forecast code divides the average charge
   * by this to get the monthly-equivalent cost.
   */
  frequencyByMerchant: Map<string, number>;
  /**
   * Days-based billing cadence override (7 = weekly, 14 = biweekly).
   * Mutually exclusive with frequencyByMerchant — when a merchant has
   * both (shouldn't happen post-migration 0018, but possible if a row
   * was written before the lib enforced the rule), days wins.
   */
  frequencyDaysByMerchant: Map<string, number>;
}

interface OverrideRow {
  merchant_key:     string;
  kind:             OverrideKind;
  frequency_months: number | null;
  frequency_days:   number | null;
}

/**
 * Cap chosen so the dropdown's "Every N weeks/months" stays sane and
 * the lib catches obvious garbage. ~3 years feels like the realistic
 * outer bound for any genuine recurring charge.
 */
const MAX_MONTHS = 36;
const MAX_DAYS   = 365;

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
      `SELECT merchant_key, kind, frequency_months, frequency_days FROM recurring_overrides
       WHERE (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
    )
    .bind(householdId, userId)
    .all<OverrideRow>();

  // Sets contain the NORMALIZED form so they match the recurring
  // detector's normalized agg keys. Rows pre-dating the normalize
  // migration get normalized on the fly here — idempotent, so clean
  // keys ("Spotify") stay equivalent ("SPOTIFY") while noisy ones
  // ("AMZN MKTP US*1A2B3" → "AMZN MKTP US") collapse to match the
  // jitter-resistant agg key.
  const excludeSet              = new Set<string>();
  const forceIncludeSet         = new Set<string>();
  const frequencyByMerchant     = new Map<string, number>();
  const frequencyDaysByMerchant = new Map<string, number>();
  for (const r of rows.results ?? []) {
    const key = normalizeMerchant(r.merchant_key);
    if (!key) continue;
    if (r.kind === "exclude")       excludeSet.add(key);
    if (r.kind === "force_include") forceIncludeSet.add(key);
    // Days wins if both happen to be set on a single row (shouldn't, but
    // possible from a write that pre-dates the mutual-exclusion rule).
    if (typeof r.frequency_days === "number" && r.frequency_days >= 1) {
      frequencyDaysByMerchant.set(key, r.frequency_days);
    } else if (typeof r.frequency_months === "number" && r.frequency_months >= 1) {
      frequencyByMerchant.set(key, r.frequency_months);
    }
  }
  return { excludeSet, forceIncludeSet, frequencyByMerchant, frequencyDaysByMerchant };
}

/**
 * Find every row in the user's scope whose stored merchant_key normalizes
 * to the requested key. Handles legacy rows that were stored in their raw
 * form (e.g. "Spotify Usa") *and* the noisy variants that collapse to the
 * same normalized key ("AMZN MKTP US*1A2B3" + "AMZN MKTP US*9X8Y7" both
 * → "AMZN MKTP US"). All write paths operate by id from here so they
 * touch every matching row, not just the one whose raw value happens to
 * equal the normalized form.
 */
async function findOverrideRowIds(
  userId:      string,
  merchantKey: string,
  env:         CompoundEnv,
): Promise<string[]> {
  const target = normalizeMerchant(merchantKey);
  if (!target) return [];
  const { householdId } = await getHouseholdKey(userId, env);
  const rows = await env.DB_CORE
    .prepare(
      `SELECT id, merchant_key FROM recurring_overrides
       WHERE (household_id = ? OR (household_id IS NULL AND user_id = ?))`,
    )
    .bind(householdId, userId)
    .all<{ id: string; merchant_key: string }>();
  return (rows.results ?? [])
    .filter((r) => normalizeMerchant(r.merchant_key) === target)
    .map((r) => r.id);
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
  // Persist the normalized form so override rows match the detector's
  // normalized agg keys without per-read normalization. Read path also
  // normalizes for back-compat with old rows.
  merchantKey = normalizeMerchant(merchantKey);
  if (!merchantKey) return;
  const { householdId } = await getHouseholdKey(userId, env);

  const existingIds = await findOverrideRowIds(userId, merchantKey, env);
  if (existingIds.length > 0) {
    const ph = existingIds.map(() => "?").join(",");
    await env.DB_CORE
      .prepare(`UPDATE recurring_overrides SET kind = ?, merchant_key = ? WHERE id IN (${ph})`)
      .bind(kind, merchantKey, ...existingIds)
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
  const ids = await findOverrideRowIds(userId, merchantKey, env);
  if (ids.length === 0) return;
  const ph = ids.map(() => "?").join(",");
  await env.DB_CORE
    .prepare(`DELETE FROM recurring_overrides WHERE id IN (${ph})`)
    .bind(...ids)
    .run();
}

/**
 * Set or clear the billing-frequency override for a merchant.
 *
 * Cadence can be either `{ months: N }` or `{ days: N }`. The two are
 * mutually exclusive — writing days clears months and vice-versa.
 * Passing `null` clears the override entirely.
 *
 * When a row already exists:
 *   - Updates the frequency columns AND flips kind from `exclude` →
 *     `force_include`. Setting a frequency implies the user considers the
 *     merchant a real subscription; leaving kind='exclude' would silently
 *     drop it from the subscriptions page despite the user's edit. This
 *     was the cause of the "saving but nothing changes" bug.
 *
 * When no row exists:
 *   - Clearing (`null`) → no-op. Avoids creating a phantom force_include
 *     row that falsely marks the merchant as a user-confirmed sub.
 *   - Setting a frequency → INSERT with kind='force_include'.
 */
export type FrequencyValue =
  | { months: number }
  | { days:   number }
  | null;

export async function setRecurringFrequency(
  userId:      string,
  merchantKey: string,
  frequency:   FrequencyValue,
  env:         CompoundEnv,
): Promise<void> {
  let months: number | null = null;
  let days:   number | null = null;
  if (frequency && "months" in frequency) {
    if (!Number.isInteger(frequency.months) || frequency.months < 1 || frequency.months > MAX_MONTHS) {
      throw new Error(`frequency_months must be an integer between 1 and ${MAX_MONTHS}`);
    }
    months = frequency.months;
  } else if (frequency && "days" in frequency) {
    if (!Number.isInteger(frequency.days) || frequency.days < 1 || frequency.days > MAX_DAYS) {
      throw new Error(`frequency_days must be an integer between 1 and ${MAX_DAYS}`);
    }
    days = frequency.days;
  }

  merchantKey = normalizeMerchant(merchantKey);
  if (!merchantKey) return;
  const { householdId } = await getHouseholdKey(userId, env);

  const existingIds = await findOverrideRowIds(userId, merchantKey, env);
  if (existingIds.length > 0) {
    // Consolidate: at one point in history the lib could write a row
    // with a non-normalized merchant_key ("Native Deodorant") AND a
    // separate row with the normalized form ("NATIVE DEODORANT") because
    // findOverrideRowIds didn't yet match across normalization. Result:
    // two rows for the same logical merchant, and getRecurringOverridesForUser
    // would arbitrarily pick whichever the SQL returned first — leaving the
    // user with a "save then refresh" that appears to do nothing.
    //
    // Fix: UPDATE the first row authoritatively, DELETE the rest. The DB
    // converges to one canonical row per (scope, normalized_merchant).
    const [keepId, ...dropIds] = existingIds;
    await env.DB_CORE
      .prepare(
        `UPDATE recurring_overrides SET
           frequency_months = ?,
           frequency_days   = ?,
           merchant_key     = ?,
           kind             = 'force_include'
         WHERE id = ?`,
      )
      .bind(months, days, merchantKey, keepId)
      .run();
    if (dropIds.length > 0) {
      const dropPh = dropIds.map(() => "?").join(",");
      await env.DB_CORE
        .prepare(`DELETE FROM recurring_overrides WHERE id IN (${dropPh})`)
        .bind(...dropIds)
        .run();
      console.log(`[recurring-overrides] consolidated ${dropIds.length} duplicate row(s) for ${merchantKey}`);
    }
    console.log(`[recurring-overrides] UPDATE ok merchant=${merchantKey} months=${months} days=${days} keepId=${keepId}`);
    return;
  }

  // No existing row + user is clearing → no-op. Prevents creating a phantom
  // force_include row when the user just wants default detector behavior.
  if (frequency === null) return;

  await env.DB_CORE
    .prepare(
      `INSERT INTO recurring_overrides
         (id, user_id, household_id, merchant_key, kind, frequency_months, frequency_days)
       VALUES (?, ?, ?, ?, 'force_include', ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, householdId, merchantKey, months, days)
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
