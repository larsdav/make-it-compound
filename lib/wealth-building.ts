/**
 * Wealth-building rollup — "how much did you move toward your future?"
 *
 * The INVERSE view of the transfer exclusion. Where savings-rate and the
 * cash-flow aggregates *exclude* `kind='transfer'` categories so saving money
 * doesn't read as spending, this helper *sums* the subset of those transfers a
 * user has tagged as wealth-building via `categories.flow_role`:
 *
 *   - 'saving'    → cash set aside (emergency / sinking funds)
 *   - 'investing' → brokerage / retirement contributions
 *
 * It reads `flow_role` (a pure reporting tag), NOT `kind`, so it can never
 * perturb a cash-flow calculation — the two axes are independent by design
 * (migration 0061). `debt_paydown` is intentionally NOT counted: paying down
 * debt grows net worth, but this card is specifically about money set aside.
 *
 * Household-scoped so a couple sees one combined number.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";
import { WEALTH_BUILDING_ROLES } from "@/lib/categories/flow-role";
import { CacheService } from "@/lib/db/cache-service";

// 1h KV backstop. The result is a rolling `monthsBack×30`-day window, so it
// drifts slowly day-to-day; the short TTL bounds that drift, and explicit busts
// (invalidateWealthBuildingCaches, folded into invalidateRecurringCaches) give
// immediacy after a recategorization into a saving/investing category.
const CACHE_TTL_SECONDS = 60 * 60;
const CACHE_PREFIX = "wealth:";

function scopeDiscriminator(scope: HouseholdReadScope): string {
  return scope.householdId ? `hh:${scope.householdId}` : scope.userIds[0]!;
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function wealthCacheKey(scope: HouseholdReadScope, monthsBack: number): string {
  return `${CACHE_PREFIX}${scopeDiscriminator(scope)}:${monthsBack}:${todayUtc()}`;
}

export interface WealthBuildingTotals {
  savingCents:    number;
  investingCents: number;
  /** savingCents + investingCents — the headline number. */
  totalCents:     number;
}

const EMPTY: WealthBuildingTotals = { savingCents: 0, investingCents: 0, totalCents: 0 };

/**
 * Sum the funding outflow into saving + investing categories over the last
 * `monthsBack` whole-ish months (a rolling `monthsBack × 30`-day window from
 * today), counting only the outflow leg (positive `amount_cents`) so a
 * fully-connected transfer whose both legs carry the category doesn't cancel
 * itself to 0 — the same definition as [[lib/savings/rate]].resolveGrossSavings,
 * so the two surfaces can't drift.
 *
 * Performance: one indexed scan. The category IDs are resolved first from the
 * `idx_categories_flow_role` partial index (≤ a handful of rows per household),
 * then the transactions sum filters on `category_id IN (...)` over the
 * `(user_id, date)` index. Returns zeros (not null) when the user has tagged
 * no wealth-building categories, so the caller can cleanly auto-hide the card.
 */
export async function getWealthBuildingTotals(
  userId:     string,
  monthsBack: number,
  env:        CompoundEnv,
  scope?:     HouseholdReadScope,
): Promise<WealthBuildingTotals> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));

  // Read-through KV cache — both the dashboard render (months=1, household-
  // scoped) and the /api/wealth-building mirror hit this, so the two saving +
  // investing scans collapse to one KV read on the warm path. Keyed by scope +
  // monthsBack + UTC day so the rolling window rolls daily; 1h TTL + explicit
  // bust on transaction writes. Cache failures fall through to a live compute.
  const cacheKey = wealthCacheKey(useScope, monthsBack);
  const cached = await env.KV_CACHE.get(cacheKey).catch(() => null);
  if (cached) {
    try { return JSON.parse(cached) as WealthBuildingTotals; } catch { /* recompute */ }
  }

  // 1. Resolve the household's saving/investing category IDs, keeping which
  //    role each belongs to so the sum can split the headline.
  const catSc = householdScopeSql(useScope, "user_id");
  const rolePh = WEALTH_BUILDING_ROLES.map(() => "?").join(",");
  const { results: cats } = await env.DB_CORE.prepare(
    `SELECT id, flow_role FROM categories
      WHERE ${catSc.whereClause} AND flow_role IN (${rolePh}) LIMIT 100`,
  ).bind(...catSc.binds, ...WEALTH_BUILDING_ROLES).all<{ id: string; flow_role: string }>();

  const roleById = new Map((cats ?? []).map((c) => [c.id, c.flow_role]));
  if (roleById.size === 0) {
    // Cache the empty result too — a user with no wealth-building categories
    // would otherwise re-run the categories query on every dashboard load.
    await env.KV_CACHE.put(cacheKey, JSON.stringify(EMPTY), { expirationTtl: CACHE_TTL_SECONDS }).catch(() => undefined);
    return EMPTY;
  }

  // 2. Sum the funding OUTFLOW leg (positive amount_cents = money leaving an
  //    account, Plaid convention) into those categories over the window, bucketed
  //    by category so we can split saving vs investing. Counting only the outflow
  //    leg means a fully-connected transfer whose BOTH legs carry the category
  //    doesn't cancel itself to 0 (the destination INFLOW leg is negative and
  //    excluded), and we never depend on classifying the destination account —
  //    a saving funded FROM a savings-subtype account still counts. Matches
  //    [[lib/savings/rate]].resolveGrossSavings so the two surfaces can't drift.
  const cutoff = new Date(Date.now() - monthsBack * 30 * 86_400_000)
    .toISOString().slice(0, 10);
  const txSc = householdScopeSql(useScope, "user_id");
  const idPh = [...roleById.keys()].map(() => "?").join(",");
  // Ledger seam — household-scoped read via the primary user's store (one shard today).
  const { results: sums } = await ledgerForUser(userId, env).prepare(
    `SELECT category_id, SUM(amount_cents) AS cents
       FROM transactions
      WHERE ${txSc.whereClause}
        AND date >= ?
        AND amount_cents > 0
        AND pending = 0
        AND category_id IN (${idPh})
      GROUP BY category_id`,
  ).bind(...txSc.binds, cutoff, ...roleById.keys()).all<{ category_id: string; cents: number }>();

  let savingCents = 0;
  let investingCents = 0;
  for (const row of sums ?? []) {
    const role = roleById.get(row.category_id);
    if (role === "investing") investingCents += row.cents;
    else if (role === "saving") savingCents += row.cents;
  }
  const totals: WealthBuildingTotals = { savingCents, investingCents, totalCents: savingCents + investingCents };
  await env.KV_CACHE.put(cacheKey, JSON.stringify(totals), { expirationTtl: CACHE_TTL_SECONDS }).catch(() => undefined);
  return totals;
}

/**
 * Drop every cached wealth-building total for the user's scope (all monthsBack
 * windows + days). Called from invalidateRecurringCaches() so transaction
 * writes refresh the card, and from the category flow_role update path so
 * tagging a category as saving/investing reflects immediately. Cheap —
 * bounded by KV list page size; at most a handful of keys per scope.
 */
export async function invalidateWealthBuildingCaches(
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
): Promise<void> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));
  await new CacheService(env.KV_CACHE)
    .deletePrefix(`${CACHE_PREFIX}${scopeDiscriminator(useScope)}:`)
    .catch(() => undefined);
}
