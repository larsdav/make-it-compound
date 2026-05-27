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
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";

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

/**
 * Sum of all positive (outflow) transactions over the last 56 days,
 * bucketed by 7-day window from today, returning the average + sample
 * standard deviation. Excludes transfers (account_id self-pairs are not
 * in transactions anyway; categorized "Transfer" rows are kept because
 * they DO reduce checking balance — what matters for the forecast is
 * what leaves the liquid pool, not where it goes).
 *
 * Performance: single GROUP BY on the (user_id, date DESC) index.
 * Bounded to 8 weeks of rows even for power users; ~500 rows max.
 */
export async function computeDiscretionary(
  userId: string,
  env:    CompoundEnv,
  scope?: HouseholdReadScope,
): Promise<DiscretionaryBurn> {
  const useScope = scope ?? (await getHouseholdReadScope(userId, env));
  const txSc = householdScopeSql(useScope, "user_id");
  const cutoff = new Date(Date.now() - DISCRETIONARY_WINDOW_DAYS * 86_400_000)
    .toISOString().slice(0, 10);

  // Group by floor((today - date) / 7) so buckets align with rolling weeks.
  // SQLite julianday gives us a stable day count we can integer-divide.
  const rows = await env.DB_LEDGER.prepare(
    `SELECT CAST((julianday('now') - julianday(date)) / 7 AS INTEGER) AS week_idx,
            COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
      WHERE ${txSc.whereClause}
        AND date >= ?
        AND amount_cents > 0
        AND pending = 0
      GROUP BY week_idx`,
  ).bind(...txSc.binds, cutoff).all<{ week_idx: number; total: number }>();

  const buckets = new Map<number, number>();
  for (let i = 0; i < DISCRETIONARY_WEEKS; i++) buckets.set(i, 0);
  for (const r of rows.results ?? []) {
    if (r.week_idx >= 0 && r.week_idx < DISCRETIONARY_WEEKS) {
      buckets.set(r.week_idx, r.total);
    }
  }

  const values = Array.from(buckets.values());
  const nonZero = values.filter((v) => v > 0).length;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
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
