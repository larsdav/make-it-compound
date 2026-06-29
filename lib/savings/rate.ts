/**
 * Server-side resolver for the TRUE (gross) savings rate over the canonical
 * trailing window — the single place that assembles every input
 * `grossSavingsBreakdown` ([[lib/savings-rate]]) needs, so the analytics card and
 * the reports FI card can't drift.
 *
 * Both surfaces used to hand-assemble the args themselves. They diverged: the
 * analytics page passed the 6-month blended cash flow + earmarked saving/
 * investing transfers + declared gross + declared take-home, while the reports
 * FI card passed a single synthetic month and NONE of the earmarked/gross
 * inputs — so analytics read ~13% where reports read ~5% for the same household.
 * This helper is now the only path; both pages call it.
 *
 * Window: the last `months` calendar months ending with the current month — the
 * same basis the dashboard health-score savings factor uses. All queries are
 * household-scoped ([[lib/household]]) and transfer-excluded (saving moves must
 * not read as spending — see CLAUDE.md `category.kind` vs `flow_role`).
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { cashflowExclusionClauseForUsers } from "@/lib/categories/system";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
import {
  blendedSavingsRate,
  grossSavingsBreakdown,
  selectRateMonths,
  type SavingsRateMonth,
  type GrossSavingsBreakdown,
} from "@/lib/savings-rate";

/** Month-labeled cash-flow row (YYYY-MM) — carried through so the resolver can
 *  drop the in-progress current month before blending. See selectRateMonths. */
export interface MonthlyCashFlow {
  month:   string;
  income:  number;
  expense: number;
}

export interface GrossSavingsResult {
  /** The full breakdown the RealSavingsRateCard + FI card render. */
  breakdown: GrossSavingsBreakdown;
  /** Per-active-month income/expense rows (for charts that want them). */
  monthly: SavingsRateMonth[];
  /** Naive net cash-flow blended rate, whole percent or null. */
  netRate: number | null;
  /** Active-month count in the window — for an "N-mo avg" label. */
  months: number;
  /** True once any household member has declared a pre-tax bucket. */
  pretaxHasData: boolean;
}

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Window spanning `count` months back from `now`, INCLUDING the current month.
 *  The in-progress current month is dropped later by `selectRateMonths` (with a
 *  brand-new-user fallback), and `prevMonthEnd` is the cutoff used for the
 *  earmarked-transfer query when the current month is excluded. */
function windowBounds(now: Date, count: number): { start: string; end: string; prevMonthEnd: string } {
  const start = new Date(now.getFullYear(), now.getMonth() - (count - 1), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const prevMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0);
  return { start: iso(start), end: iso(end), prevMonthEnd: iso(prevMonthEnd) };
}

/**
 * Resolve the gross savings breakdown for a user over the trailing window.
 *
 * `monthlyRows` lets a caller that has ALREADY queried per-month transfer-excluded
 * income/expense (the analytics page does, for its charts) pass them in so we don't
 * re-run the cash-flow aggregate. Reports omits it and we query here. Either way the
 * window + scope + earmarked + pretax inputs are identical.
 */
export async function resolveGrossSavings(
  userId: string,
  env: CompoundEnv,
  opts?: { months?: number; monthlyRows?: MonthlyCashFlow[] },
): Promise<GrossSavingsResult> {
  const now = new Date();
  const monthCount = opts?.months ?? 6;
  const { start, end, prevMonthEnd } = windowBounds(now, monthCount);
  const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

  const scope = await getHouseholdReadScope(userId, env);
  // Household transfer+reward exclusion (canonical helper) — matches the
  // household-scoped cash-flow sum below; also keeps a partner's cashback out of
  // the income leg.
  const xSc = await cashflowExclusionClauseForUsers(scope.userIds, env);
  // Ledger seam — household-scoped reads via the primary user's store (one shard today).
  const ledger = ledgerForUser(userId, env);

  // Per-month, transfer-excluded cash flow over the window (unless supplied).
  // Rows stay month-labeled so we can drop the in-progress current month below.
  let windowRows: MonthlyCashFlow[];
  if (opts?.monthlyRows) {
    windowRows = opts.monthlyRows;
  } else {
    const sc = householdScopeSql(scope, "user_id");
    const rows = await ledger
      .prepare(
        // `excluded_from_rate = 0` drops user-marked one-offs (e.g. an
        // emergency-fund car repair) so a true one-off doesn't drag the
        // trailing window. See migration 0067. Callers that pass `monthlyRows`
        // are responsible for applying the same filter to their own query.
        `SELECT substr(date,1,7) AS month,
                COALESCE(SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END), 0) AS income,
                COALESCE(SUM(CASE WHEN amount_cents > 0 THEN  amount_cents ELSE 0 END), 0) AS expense
         FROM transactions
         WHERE ${sc.whereClause} AND date >= ? AND date <= ? AND excluded_from_rate = 0${xSc.sql}
         GROUP BY substr(date,1,7)`,
      )
      .bind(...sc.binds, start, end, ...xSc.binds)
      .all<MonthlyCashFlow>();
    windowRows = rows.results ?? [];
  }

  // Drop the partial current month (with a brand-new-user fallback). The earmarked
  // query window is capped to match so a current-month transfer isn't credited
  // against a window that excludes the current month's cash flow.
  const { rows: monthly, excludedCurrent } = selectRateMonths(windowRows, currentMonthKey);
  const earmarkedEnd = excludedCurrent ? prevMonthEnd : end;

  const { rate: netRate, months } = blendedSavingsRate(monthly);

  const pretax = await loadHouseholdPretax(userId, env);

  // Earmarked wealth-building transfers (flow_role 'saving'/'investing'), credited
  // explicitly so deliberate savings/investing show even when net cash flow is flat
  // or negative. Net cents per role over the window, monthly-averaged on the same
  // active-month basis as the net flow.
  const scCat = householdScopeSql(scope, "user_id");
  const ewbCatsRes = await env.DB_CORE
    .prepare(
      `SELECT id, flow_role FROM categories
       WHERE ${scCat.whereClause} AND kind = 'transfer' AND flow_role IN ('saving','investing')`,
    )
    .bind(...scCat.binds)
    .all<{ id: string; flow_role: string }>();
  const ewbCats = ewbCatsRes.results ?? [];
  let savingNetCents = 0;
  let investNetCents = 0;
  if (ewbCats.length > 0) {
    const roleById = new Map(ewbCats.map((c) => [c.id, c.flow_role]));
    const scLed = householdScopeSql(scope, "user_id");
    const ph = ewbCats.map(() => "?").join(",");
    const ewbSums = await ledger
      .prepare(
        // Count only the funding OUTFLOW leg (positive cents in Plaid convention =
        // money leaving an account). When both sides of an internal transfer are
        // connected and BOTH legs carry the category, the destination INFLOW leg
        // (negative cents) is excluded by `amount_cents > 0`, so the pair doesn't
        // cancel itself to $0. This deliberately does NOT key off account type: a
        // saving funded FROM a savings-subtype account still counts (an earlier
        // "exclude savings/investment destination accounts" approach wrongly
        // deleted those funding legs). Trade-off: a withdrawal mis-tagged with the
        // same category isn't subtracted — fine for a "money moved toward savings"
        // signal, and it matches [[lib/wealth-building]] so the two can't drift.
        `SELECT category_id, SUM(amount_cents) AS net FROM transactions
         WHERE ${scLed.whereClause} AND date >= ? AND date <= ? AND amount_cents > 0 AND category_id IN (${ph})
         GROUP BY category_id`,
      )
      .bind(...scLed.binds, start, earmarkedEnd, ...ewbCats.map((c) => c.id))
      .all<{ category_id: string; net: number }>();
    for (const r of ewbSums.results ?? []) {
      const net = Math.max(0, r.net); // defensive; the SQL already restricts to > 0
      if (roleById.get(r.category_id) === "saving") savingNetCents += net;
      else investNetCents += net;
    }
  }
  const div = months > 0 ? months : 1;
  const earmarked = {
    savingCents: Math.round(savingNetCents / div),
    investingCents: Math.round(investNetCents / div),
  };

  const breakdown = grossSavingsBreakdown(
    monthly,
    { four01kCents: pretax.four01kCents, matchCents: pretax.matchCents, hsaCents: pretax.hsaCents },
    pretax.grossIncomeCents,
    pretax.declaredTakeHomeCents,
    earmarked,
  );

  return { breakdown, monthly, netRate, months, pretaxHasData: pretax.hasData };
}
