/**
 * Forecast page support: discretionary burn rate, variance bands, goal
 * contribution averaging, and planned one-off cashflow events.
 *
 * The recurring-bill detector handles the predictable side (rent, Netflix,
 * paycheck). This module handles the messy side users actually live in:
 *   - The $2k/mo of groceries + gas + restaurants that don't repeat by
 *     merchant but absolutely show up on the statement.
 *   - The "I have a vet bill on June 12" user-entered events.
 *   - Goals the user is funding regularly out of checking.
 *
 * Together with lib/recurring this gives the forecast a full picture of
 * what's leaving (and entering) the user's liquid accounts.
 *
 * All queries are household-scoped so a couple shares one forecast.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { normalizeMerchant } from "@/lib/merchants/normalize";

const DISCRETIONARY_WINDOW_DAYS = 56; // 8 weeks
const DISCRETIONARY_WEEKS = 8;

export interface DiscretionaryBurn {
  /** Average weekly discretionary outflow (cents), gross of recurring bills.
   *  The forecast subtracts the recurring weekly average separately, so this
   *  is the *total* observed weekly spend — not "discretionary minus bills".
   *  Naming kept for callers; the math is: per-week running balance gets
   *  `weeklyAvgCents` subtracted, then recurring bills are added back as
   *  their own line items so users can see them. */
  weeklyAvgCents:    number;
  /** Standard deviation of weekly totals over the same 8-week window.
   *  Used to draw a confidence band ±1σ around the projected balance. */
  weeklyStddevCents: number;
  /** Number of weeks that actually had any transactions — used to suppress
   *  the discretionary line on brand-new accounts (<2 weeks of data). */
  weeksObserved:     number;
}

export interface PlannedEvent {
  id:           string;
  kind:         "expense" | "income";
  label:        string;
  amountCents:  number;
  occursOn:     string; // YYYY-MM-DD
  recurrence:   "none" | "monthly";
  note:         string | null;
}

export interface GoalContribution {
  goalId:           string;
  goalName:         string;
  monthlyAvgCents:  number; // avg of last 90 days, projected forward
}

export interface WealthContributions {
  /** Monthly avg (last 90d) flowing into 'saving' flow_role categories. */
  savingMonthlyCents:    number;
  /** Monthly avg (last 90d) flowing into 'investing' flow_role categories. */
  investingMonthlyCents: number;
  /** savingMonthlyCents + investingMonthlyCents — combined monthly set-aside. */
  totalMonthlyCents:     number;
}

/**
 * Average weekly *discretionary* outflow over the last 56 days, bucketed by
 * 7-day window from today, returning the average + sample standard deviation.
 *
 * "Discretionary" here means everyday variable spend — NOT transfers and NOT
 * recurring bills:
 *   - **Transfers** (credit-card payments, account-to-account moves; any
 *     `kind='transfer'` category) are excluded. Counting them as spending
 *     both double-counts card purchases (already categorized on the card)
 *     and drains the projection when money merely moves between the user's
 *     own liquid accounts — whose matching inflow is excluded on the income
 *     side, so it never comes back.
 *   - **Recurring-bill merchants** (`excludeMerchantKeys`, normalized) are
 *     excluded because the forecast surfaces those bills as their own dated
 *     line items; leaving them in the weekly average would double-count them.
 *
 * Performance: single indexed scan on (user_id, date DESC), bounded to 8
 * weeks of rows even for power users (~500 rows max). Bucketing + bill-key
 * filtering happen in JS so we can reuse the shared merchant normalizer.
 */
export async function computeDiscretionary(
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
  excludeMerchantKeys?: Set<string>,
): Promise<DiscretionaryBurn> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));
  const txSc = householdScopeSql(useScope, "user_id");
  const cutoff = new Date(Date.now() - DISCRETIONARY_WINDOW_DAYS * 86_400_000)
    .toISOString().slice(0, 10);

  // Household transfer+reward exclusion (canonical helper) — matches the
  // household-scoped spend sum below.
  const excl = await cashflowExclusionClauseForUsers(useScope.userIds, env);

  // Ledger seam — household-scoped read via the primary user's store (one shard today).
  const rows = await ledgerForUser(userId, env).prepare(
    `SELECT date, name, merchant_name, amount_cents
       FROM transactions
      WHERE ${txSc.whereClause}
        AND date >= ?
        AND amount_cents > 0
        AND pending = 0${excl.sql}`,
  ).bind(...txSc.binds, cutoff, ...excl.binds).all<{
    date: string; name: string; merchant_name: string | null; amount_cents: number;
  }>();

  // Bucket by floor((today - date) / 7) so buckets align with rolling weeks,
  // skipping any recurring-bill merchant (surfaced separately as a line item).
  const buckets = new Map<number, number>();
  for (let i = 0; i < DISCRETIONARY_WEEKS; i++) buckets.set(i, 0);
  const hasExclusions = !!excludeMerchantKeys && excludeMerchantKeys.size > 0;
  const nowMs = Date.now();
  // Furthest-back week index that actually has data. Used to bound the
  // averaging window to weeks the account could plausibly have history for,
  // so a brand-new account isn't averaged against empty older buckets.
  let maxWeekIdxWithData = -1;
  for (const r of rows.results ?? []) {
    if (hasExclusions) {
      const key = normalizeMerchant(r.merchant_name || r.name);
      if (key && excludeMerchantKeys!.has(key)) continue;
    }
    const weekIdx = Math.floor((nowMs - Date.parse(`${r.date}T00:00:00Z`)) / (7 * 86_400_000));
    if (weekIdx >= 0 && weekIdx < DISCRETIONARY_WEEKS) {
      buckets.set(weekIdx, (buckets.get(weekIdx) ?? 0) + r.amount_cents);
      if (weekIdx > maxWeekIdxWithData) maxWeekIdxWithData = weekIdx;
    }
  }

  // Average over the span of weeks we actually have history for (oldest
  // observed week + 1), NOT a fixed 8. Dividing by 8 when the account only
  // has 3 weeks of data drags the weekly average — and its ±1σ band — toward
  // zero, making the forecast look rosier than reality. Interior zero-spend
  // weeks inside the span are still counted as real $0 weeks.
  const weeksSpan = maxWeekIdxWithData >= 0 ? maxWeekIdxWithData + 1 : 0;
  const values = Array.from(buckets.values()).slice(0, weeksSpan);
  const nonZero = values.filter((v) => v > 0).length;
  const mean = values.length > 0 ? values.reduce((s, v) => s + v, 0) / values.length : 0;
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / Math.max(values.length - 1, 1);
  const stddev = Math.sqrt(variance);

  return {
    weeklyAvgCents:    Math.round(mean),
    weeklyStddevCents: Math.round(stddev),
    weeksObserved:     nonZero,
  };
}

/**
 * Planned one-off events the user explicitly told us about. Expanded into
 * concrete dated occurrences inside the window — a monthly-recurring event
 * with occurs_on=2026-06-12 + windowEnd=2026-08-31 returns 3 rows for
 * Jun 12, Jul 12, Aug 12.
 */
export async function getPlannedEvents(
  userId:    string,
  env:       CompoundEnv,
  scope?:    HouseholdReadScope,
  windowEnd?: string,
): Promise<PlannedEvent[]> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));
  const sc = householdScopeSql(useScope, "user_id");

  const rows = await env.DB_CORE.prepare(
    `SELECT id, kind, label, amount_cents AS amountCents, occurs_on AS occursOn,
            recurrence, note
       FROM planned_cashflow_events
      WHERE ${sc.whereClause}
      ORDER BY occurs_on ASC`,
  ).bind(...sc.binds).all<PlannedEvent>();

  const base = (rows.results ?? []) as PlannedEvent[];
  if (!windowEnd) return base;

  // Expand monthly recurrences inside the window. One-shot rows pass through.
  const out: PlannedEvent[] = [];
  for (const ev of base) {
    if (ev.recurrence === "none") {
      out.push(ev);
      continue;
    }
    // Preserve the user's original day-of-month preference across all
    // iterations so a Jan-31 monthly event lands on Feb-28 → Mar-31 →
    // Apr-30, not Feb-28 → Mar-28 → Apr-28.
    const [y0, m0, d0] = ev.occursOn.split("-").map(Number) as [number, number, number];
    const originalDay = d0;
    let curY = y0;
    let curM = m0;
    let i = 0;
    while (i < 24) {
      const lastDay = new Date(Date.UTC(curY, curM, 0)).getUTCDate();
      const day = Math.min(originalDay, lastDay);
      const dateStr = `${curY}-${String(curM).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (dateStr > windowEnd) break;
      out.push({ ...ev, id: i === 0 ? ev.id : `${ev.id}#${i}`, occursOn: dateStr });
      curM++;
      if (curM === 13) { curM = 1; curY++; }
      i++;
    }
  }
  return out;
}

/**
 * Goals with regular cash contributions in the last 90 days, returning
 * the monthly average. Only goals with ≥2 contributions are included —
 * a single one-shot deposit shouldn't be projected forward as recurring.
 */
export async function getGoalContributions(
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
): Promise<GoalContribution[]> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));
  const sc = householdScopeSql(useScope, "c.user_id");
  const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString();

  const rows = await env.DB_CORE.prepare(
    `SELECT c.goal_id AS goalId, g.name AS goalName,
            COUNT(*) AS n,
            COALESCE(SUM(c.amount_cents), 0) AS total
       FROM savings_goal_contributions c
       JOIN goals g ON g.id = c.goal_id
      WHERE ${sc.whereClause}
        AND c.contributed_at >= ?
        AND g.status = 'active'
        AND g.target_date IS NOT NULL
      GROUP BY c.goal_id, g.name
      HAVING COUNT(*) >= 2`,
  ).bind(...sc.binds, cutoff).all<{ goalId: string; goalName: string; n: number; total: number }>();

  return (rows.results ?? []).map((r) => ({
    goalId:          r.goalId,
    goalName:        r.goalName,
    // 90-day window → divide by 3 for monthly average.
    monthlyAvgCents: Math.round(r.total / 3),
  }));
}

/**
 * Recurring wealth-building set-aside — the monthly average a user moves into
 * their `flow_role` saving/investing categories over the last 90 days.
 *
 * Why the forecast needs this: those contributions are `kind='transfer'`, so
 * `computeDiscretionary` correctly EXCLUDES them from everyday spend. But the
 * money does leave the liquid balance — a user auto-investing $500/mo has $500
 * less cash each month than the forecast would otherwise show. Surfacing this
 * as its own outflow line keeps the 12-week cash projection honest AND lets the
 * UI show a positive "on track to set aside $X" framing (the same dollars that
 * read as "not spending" in discretionary read as "building wealth" here —
 * exactly the orthogonality `flow_role` buys, see migration 0061).
 *
 * Distinct from goal contributions (`savings_goal_contributions`, an in-app
 * ledger) — this reads real bank transfers categorised by the user, so the two
 * don't double-count: goals are app-tracked deposits, this is categorised
 * outflow. A user who funds a goal via a categorised transfer would see it in
 * both; callers that surface both should label them so it's clear.
 *
 * NOTE on deferred market-growth projection: this returns CONTRIBUTION flow
 * only — it does NOT project investment GROWTH (CAGR on held symbols). That
 * needs per-account holdings linkage (account_holdings × fund_metrics) which
 * the forecast's cash-balance data flow doesn't carry; left as a follow-up so
 * the cash forecast stays a cash forecast and growth math lives where the
 * holdings do (/app/accounts projection card).
 */
export async function getRecurringWealthContributions(
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
): Promise<WealthContributions> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));

  // Resolve the household's saving/investing category IDs (core), keeping the
  // role per id so the ledger sum can be split.
  const catSc = householdScopeSql(useScope, "user_id");
  const cats = await env.DB_CORE.prepare(
    `SELECT id, flow_role FROM categories
      WHERE ${catSc.whereClause} AND flow_role IN ('saving','investing') LIMIT 100`,
  ).bind(...catSc.binds).all<{ id: string; flow_role: string }>();

  const roleById = new Map((cats.results ?? []).map((c) => [c.id, c.flow_role]));
  if (roleById.size === 0) {
    return { savingMonthlyCents: 0, investingMonthlyCents: 0, totalMonthlyCents: 0 };
  }

  // Sum outflow into those categories over the last 90 days (ledger), grouped
  // by category so we can split saving vs investing.
  const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
  const txSc = householdScopeSql(useScope, "user_id");
  const idPh = [...roleById.keys()].map(() => "?").join(",");
  // Ledger seam — household-scoped read via the primary user's store (one shard today).
  const sums = await ledgerForUser(userId, env).prepare(
    `SELECT category_id, SUM(amount_cents) AS cents
       FROM transactions
      WHERE ${txSc.whereClause}
        AND date >= ?
        AND amount_cents > 0
        AND pending = 0
        AND category_id IN (${idPh})
      GROUP BY category_id`,
  ).bind(...txSc.binds, cutoff, ...roleById.keys()).all<{ category_id: string; cents: number }>();

  let saving = 0;
  let investing = 0;
  for (const row of sums.results ?? []) {
    const role = roleById.get(row.category_id);
    if (role === "investing") investing += row.cents;
    else if (role === "saving") saving += row.cents;
  }
  // 90-day window → divide by 3 for a monthly average.
  const savingMonthlyCents    = Math.round(saving / 3);
  const investingMonthlyCents = Math.round(investing / 3);
  return {
    savingMonthlyCents,
    investingMonthlyCents,
    totalMonthlyCents: savingMonthlyCents + investingMonthlyCents,
  };
}
