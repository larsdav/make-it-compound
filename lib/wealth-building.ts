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
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";
import { WEALTH_BUILDING_ROLES } from "@/lib/categories/flow-role";
import { sumEarmarkedContributions } from "@/lib/savings/earmarked";
import { CacheService } from "@/lib/db/cache-service";

// 1h KV backstop. The window is calendar-month anchored (it only shifts at the
// UTC month roll, baked into the key), so the TTL mainly bounds staleness of
// month-to-date sums between explicit busts (invalidateWealthBuildingCaches,
// folded into invalidateRecurringCaches) after a transaction write or a
// recategorization into a saving/investing category.
const CACHE_TTL_SECONDS = 60 * 60;
const CACHE_PREFIX = "wealth:";

function scopeDiscriminator(scope: HouseholdReadScope): string {
  return scope.householdId ? `hh:${scope.householdId}` : scope.userIds[0]!;
}

function currentUtcMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

/**
 * First day (UTC) of the calendar month `monthsBack - 1` months before the
 * current one — so `monthsBack=1` is the current month-to-date and
 * `monthsBack=3` covers the current month plus the two prior whole months.
 * Matches the calendar-month convention of [[lib/savings/rate]].windowBounds
 * and the budget page's month scoping (the card is labeled "This Month").
 */
function windowStartUtc(monthsBack: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (monthsBack - 1), 1))
    .toISOString().slice(0, 10);
}

function wealthCacheKey(scope: HouseholdReadScope, monthsBack: number): string {
  return `${CACHE_PREFIX}${scopeDiscriminator(scope)}:${monthsBack}:${currentUtcMonth()}`;
}

export interface WealthBuildingTotals {
  savingCents:    number;
  investingCents: number;
  /** savingCents + investingCents — the headline number. */
  totalCents:     number;
}

/**
 * Sum the funding outflow into saving + investing categories over the last
 * `monthsBack` CALENDAR months — the current month-to-date plus the
 * `monthsBack − 1` whole months before it (UTC month boundaries) — counting
 * only the outflow leg (positive `amount_cents`) so a fully-connected transfer
 * whose both legs carry the category doesn't cancel itself to 0 — the same
 * definition as [[lib/savings/rate]].resolveGrossSavings, so the two surfaces
 * can't drift. (Calendar months since 2026-07-13; the old rolling 30-day
 * window let a June transfer show under the card's "This Month" label into
 * mid-July, then vanish mid-month when it aged out.)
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
  // monthsBack + UTC month so the window shifts at the month roll; 1h TTL +
  // explicit bust on transaction writes. Cache failures fall through to a
  // live compute.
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

  // No early return on an empty roleById: since 2026-08-18 a paycheck split
  // deposited straight into a linked savings account counts as saved, and that
  // has no flow_role category to find — a user can be saving without ever
  // having tagged one. The card still auto-hides on an all-zero result below
  // (the contract callers rely on), it just no longer decides that before
  // looking. resolveGrossSavings makes the same call with the same inputs, so
  // the two surfaces can't disagree about what counts.

  // 2. Sum the funding OUTFLOW leg into those categories over the window, plus
  //    paycheck splits deposited straight into a wealth account. DIRECTION-AWARE:
  //    counting only positive legs stops a fully-connected transfer from
  //    cancelling itself to 0, but "positive" alone means "money left SOME
  //    account" — a WITHDRAWAL out of a linked savings account is positive too,
  //    and tagging it with the same saving category used to credit it as saving.
  //    The destination decides; full rule in [[lib/savings/earmarked]], shared
  //    with [[lib/savings/rate]].resolveGrossSavings so the two can't drift.
  const cutoff = windowStartUtc(monthsBack);
  const { savingCents, investingCents } = await sumEarmarkedContributions({
    userId,
    env,
    scope: useScope,
    roleById,
    start: cutoff,
    excludePending: true,
    includeIncomeDeposits: true,
  });
  const totals: WealthBuildingTotals = { savingCents, investingCents, totalCents: savingCents + investingCents };
  await env.KV_CACHE.put(cacheKey, JSON.stringify(totals), { expirationTtl: CACHE_TTL_SECONDS }).catch(() => undefined);
  return totals;
}

/**
 * Drop every cached wealth-building total for the user's scope (all monthsBack
 * windows + months). Called from invalidateRecurringCaches() so transaction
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
