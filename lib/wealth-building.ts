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

export interface WealthBuildingTotals {
  savingCents:    number;
  investingCents: number;
  /** savingCents + investingCents — the headline number. */
  totalCents:     number;
}

const EMPTY: WealthBuildingTotals = { savingCents: 0, investingCents: 0, totalCents: 0 };

/**
 * Sum outflow into saving + investing categories over the last `monthsBack`
 * whole-ish months (a rolling `monthsBack × 30`-day window from today).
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

  // 1. Resolve the household's saving/investing category IDs, keeping which
  //    role each belongs to so the sum can split the headline.
  const catSc = householdScopeSql(useScope, "user_id");
  const rolePh = WEALTH_BUILDING_ROLES.map(() => "?").join(",");
  const { results: cats } = await env.DB_CORE.prepare(
    `SELECT id, flow_role FROM categories
      WHERE ${catSc.whereClause} AND flow_role IN (${rolePh}) LIMIT 100`,
  ).bind(...catSc.binds, ...WEALTH_BUILDING_ROLES).all<{ id: string; flow_role: string }>();

  const roleById = new Map((cats ?? []).map((c) => [c.id, c.flow_role]));
  if (roleById.size === 0) return EMPTY;

  // 2. Sum outflow (positive amount_cents) into those categories over the
  //    window, bucketed by category so we can split saving vs investing.
  const cutoff = new Date(Date.now() - monthsBack * 30 * 86_400_000)
    .toISOString().slice(0, 10);
  const txSc = householdScopeSql(useScope, "user_id");
  const idPh = [...roleById.keys()].map(() => "?").join(",");
  const { results: sums } = await env.DB_LEDGER.prepare(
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
  return { savingCents, investingCents, totalCents: savingCents + investingCents };
}
