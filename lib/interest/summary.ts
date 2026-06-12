/**
 * Interest-paid aggregation — the single implementation behind the
 * /app/interest page (RSC) and GET /api/interest (mobile mirror, 2026-06-12
 * parity fix). Everything the page derives presentationally (sorting, MoM
 * delta, refi candidates) is computed FROM this summary so the two surfaces
 * can never disagree.
 *
 * Interest charges are the transactions in the system "interest" category
 * (ensureSystemCategories). Account kind is classified from account
 * type/subtype; effective APR is back-calculated (annualized interest ÷
 * balance) only when no explicit debts.apr_basis_points is tracked.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { ledgerForUser } from "@/lib/db/ledger";
import { ensureSystemCategories } from "@/lib/categories/system";
import { getHouseholdReadScope, householdScopeSql } from "@/lib/household";
import { getTaxInputs } from "@/lib/tax/inputs";

export type InterestKind = "mortgage" | "student" | "credit_card" | "auto" | "other";

/** Map account.subtype → tax-deductibility bucket. Mortgage interest is
 *  deductible on Schedule A; student loan interest is an above-the-line
 *  adjustment (up to $2,500). CC + auto + everything else is personal
 *  interest and non-deductible. */
export function classifySubtype(type: string | null, subtype: string | null): InterestKind {
  if (subtype === "mortgage" || subtype === "home equity") return "mortgage";
  if (subtype === "student") return "student";
  if (subtype === "credit card" || type === "credit") return "credit_card";
  if (subtype === "auto") return "auto";
  return "other";
}

/** debts.type uses different vocabulary than account.subtype — translate so
 *  the inline "Set APR" form creates a debt row of the right kind. */
export function kindToDebtType(k: InterestKind): string {
  switch (k) {
    case "mortgage":    return "mortgage";
    case "student":     return "student_loan";
    case "credit_card": return "credit_card";
    case "auto":        return "auto";
    default:            return "other";
  }
}

// Static thresholds (no live rate feed). Refi only pays for itself well above
// the prevailing mortgage rate; balance-transfer cards top out around 22% on
// the back end so anything above that wants a 0% intro card.
export const REFI_THRESHOLD_BPS = 700;   // 7.00% mortgage
export const BT_THRESHOLD_BPS   = 2200;  // 22.00% credit card

export interface InterestAccountSummary {
  accountId:       string | null;
  name:            string;
  institution:     string | null;
  kind:            InterestKind;
  /** YTD interest paid on this account. */
  cents:           number;
  /** YTD pace annualized — drives the effective-APR back-calc. */
  annualizedCents: number;
  balanceCents:    number;
  /** Explicit APR from a tracked debt (null when not set). */
  aprBps:          number | null;
  /** Back-calc (annualized ÷ balance) — only when no explicit APR. */
  effectiveAprBps: number | null;
  debtId:          string | null;
}

export interface InterestMonth {
  ym:         string; // YYYY-MM
  totalCents: number;
  byKind:     Record<InterestKind, number>;
}

export interface InterestCharge {
  date:            string;
  merchant:        string;
  amountCents:     number;
  accountName:     string | null;
  institutionName: string | null;
}

export interface InterestSummary {
  year:                 number;
  ytdCents:             number;
  lastYearCents:        number;
  lifetimeCents:        number;
  /** Earliest profile created_at in the household (ISO) — "since you joined". */
  joinedAt:             string | null;
  monthsElapsed:        number;
  projectedYearCents:   number;
  householdMonthlyIncomeCents: number;
  /** Trailing ~13 months, ascending. */
  monthly:              InterestMonth[];
  accounts:             InterestAccountSummary[];
  byKind:               Record<InterestKind, number>;
  /** Newest-first, max 50. */
  recentCharges:        InterestCharge[];
  taxInputs: {
    mortgageInterest1098Cents:     number | null;
    studentLoanInterest1098ECents: number | null;
  };
}

export async function getInterestSummary(
  userId: string,
  env: CompoundEnv,
  now: Date = new Date(),
): Promise<InterestSummary> {
  const { interestId } = await ensureSystemCategories(userId, env);

  const thisYear = now.getUTCFullYear();
  const yearStart = `${thisYear}-01-01`;
  const yearEnd   = `${thisYear}-12-31`;
  const trailingStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1))
    .toISOString().slice(0, 10);
  const lastYear = thisYear - 1;
  const lastYearStart = `${lastYear}-01-01`;
  const lastYearEnd   = `${lastYear}-12-31`;

  const scope = await getHouseholdReadScope(userId, env);
  const sc1 = householdScopeSql(scope, "user_id");
  const sc2 = householdScopeSql(scope, "user_id");
  const sc3 = householdScopeSql(scope, "user_id");
  const sc4 = householdScopeSql(scope, "user_id");
  const sc5 = householdScopeSql(scope, "user_id");
  const sc6 = householdScopeSql(scope, "user_id");
  const sc7 = householdScopeSql(scope, "user_id");

  // Profile aggregate (household income + earliest join date) and tax inputs
  // are both independent of the ledger queries — fold into the parallel
  // block so they don't extend TTFB.
  const idsPh = scope.userIds.map(() => "?").join(",");

  const [ytdRow, lastYearRow, monthlyRes, txnsRes, perAccountRes, lifetimeRow, perKindMonthlyRes, profileAgg, taxInputs] = await Promise.all([
    ledgerForUser(userId, env).prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc1.whereClause} AND category_id = ? AND date >= ? AND date <= ?`,
    ).bind(...sc1.binds, interestId, yearStart, yearEnd).first<{ total: number }>(),
    ledgerForUser(userId, env).prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc2.whereClause} AND category_id = ? AND date >= ? AND date <= ?`,
    ).bind(...sc2.binds, interestId, lastYearStart, lastYearEnd).first<{ total: number }>(),
    ledgerForUser(userId, env).prepare(
      `SELECT substr(date, 1, 7) AS ym, SUM(amount_cents) AS total
       FROM transactions
       WHERE ${sc3.whereClause} AND category_id = ? AND date >= ?
       GROUP BY ym ORDER BY ym ASC`,
    ).bind(...sc3.binds, interestId, trailingStart).all<{ ym: string; total: number }>(),
    ledgerForUser(userId, env).prepare(
      `SELECT date, merchant_name, name, amount_cents, account_id
       FROM transactions
       WHERE ${sc4.whereClause} AND category_id = ?
       ORDER BY date DESC LIMIT 50`,
    ).bind(...sc4.binds, interestId).all<{
      date: string; merchant_name: string | null; name: string;
      amount_cents: number; account_id: string | null;
    }>(),
    // Per-account YTD totals — drives the breakdown card.
    ledgerForUser(userId, env).prepare(
      `SELECT account_id, SUM(amount_cents) AS total
       FROM transactions
       WHERE ${sc5.whereClause} AND category_id = ? AND date >= ? AND date <= ?
       GROUP BY account_id`,
    ).bind(...sc5.binds, interestId, yearStart, yearEnd).all<{ account_id: string | null; total: number }>(),
    // Lifetime — every interest charge ever recorded. Combined with profile
    // created_at this becomes the "since you joined Compound" number.
    ledgerForUser(userId, env).prepare(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
       FROM transactions
       WHERE ${sc6.whereClause} AND category_id = ?`,
    ).bind(...sc6.binds, interestId).first<{ total: number }>(),
    // Per-(kind, month) totals — drives the stacked monthly bars. We compute
    // kind in app code (cross-DB) so the SQL just groups by month + account.
    ledgerForUser(userId, env).prepare(
      `SELECT substr(date, 1, 7) AS ym, account_id, SUM(amount_cents) AS total
       FROM transactions
       WHERE ${sc7.whereClause} AND category_id = ? AND date >= ?
       GROUP BY ym, account_id`,
    ).bind(...sc7.binds, interestId, trailingStart).all<{ ym: string; account_id: string | null; total: number }>(),
    env.DB_CORE
      .prepare(
        `SELECT COALESCE(SUM(monthly_income_cents), 0) AS income,
                MIN(created_at) AS joined
         FROM profiles WHERE id IN (${idsPh})`,
      )
      .bind(...scope.userIds)
      .first<{ income: number; joined: string | null }>(),
    getTaxInputs(userId, thisYear, env),
  ]);

  const ytdCents       = ytdRow?.total ?? 0;
  const monthly        = monthlyRes.results ?? [];
  const rawTxns        = txnsRes.results ?? [];
  const perAccount     = perAccountRes.results ?? [];
  const perKindMonthly = perKindMonthlyRes.results ?? [];

  const accountIds = Array.from(new Set([
    ...rawTxns.map(t => t.account_id),
    ...perAccount.map(p => p.account_id),
    ...perKindMonthly.map(p => p.account_id),
  ].filter(Boolean) as string[]));

  // Account metadata (cross-DB; can't JOIN) — name, institution, type, subtype.
  // Pull APR + the existing debts.id for any account linked to a tracked debt.
  // current_balance_cents drives the effective-APR back-calc + the payoff
  // slider.
  const accountMap = new Map<string, {
    name: string; institution_name: string | null;
    type: string | null; subtype: string | null;
    balance_cents: number;
    apr_basis_points: number | null;
    debt_id: string | null;
  }>();
  if (accountIds.length > 0) {
    const placeholders = accountIds.map(() => "?").join(", ");
    const acctSc = householdScopeSql(scope, "a.user_id");
    const { results: acctRows } = await env.DB_CORE
      .prepare(
        `SELECT a.id, a.name, a.institution_name, a.type, a.subtype, a.current_balance_cents,
                d.id AS debt_id, d.apr_basis_points
           FROM accounts a
           LEFT JOIN debts d ON d.account_id = a.id
          WHERE a.id IN (${placeholders}) AND ${acctSc.whereClause}`,
      )
      .bind(...accountIds, ...acctSc.binds)
      .all<{
        id: string; name: string; institution_name: string | null;
        type: string | null; subtype: string | null;
        current_balance_cents: number;
        debt_id: string | null;
        apr_basis_points: number | null;
      }>();
    for (const a of acctRows ?? []) {
      accountMap.set(a.id, {
        name: a.name, institution_name: a.institution_name,
        type: a.type, subtype: a.subtype,
        balance_cents: a.current_balance_cents,
        // apr_basis_points has DEFAULT 0 — treat 0 as "not set".
        apr_basis_points: a.apr_basis_points && a.apr_basis_points > 0 ? a.apr_basis_points : null,
        debt_id: a.debt_id ?? null,
      });
    }
  }

  // Per-account totals enriched with metadata + kind. We compute effective
  // APR if the user hasn't set one explicitly: (annualized_interest /
  // current_balance). Imperfect because balance moves through the year — the
  // UI flags it as "est." so users know it's a back-calc.
  const monthsElapsed = now.getUTCMonth() + 1;
  const accounts: InterestAccountSummary[] = perAccount.map((p) => {
    const meta = p.account_id ? accountMap.get(p.account_id) : undefined;
    const kind = classifySubtype(meta?.type ?? null, meta?.subtype ?? null);
    const annualizedCents = monthsElapsed > 0
      ? (p.total / monthsElapsed) * 12 : p.total;
    const balance = Math.abs(meta?.balance_cents ?? 0);
    const explicitBps = meta?.apr_basis_points ?? null;
    const effectiveBps = !explicitBps && balance > 0
      ? Math.round((annualizedCents / balance) * 10000)
      : null;
    return {
      accountId:  p.account_id,
      name:       meta?.name ?? "Unlinked",
      institution: meta?.institution_name ?? null,
      kind,
      cents:      p.total,
      annualizedCents,
      balanceCents: balance,
      aprBps:     explicitBps,
      effectiveAprBps: effectiveBps,
      debtId:     meta?.debt_id ?? null,
    };
  });

  // Per-kind rollup for the deductibility callout.
  const byKind: Record<InterestKind, number> = {
    mortgage: 0, student: 0, credit_card: 0, auto: 0, other: 0,
  };
  for (const p of accounts) byKind[p.kind] += p.cents;

  // Per-(month, kind) grid for the stacked monthly bars.
  const stackedByMonth = new Map<string, Record<InterestKind, number>>();
  for (const m of monthly) {
    stackedByMonth.set(m.ym, { mortgage: 0, student: 0, credit_card: 0, auto: 0, other: 0 });
  }
  for (const row of perKindMonthly) {
    const bucket = stackedByMonth.get(row.ym);
    if (!bucket) continue;
    const meta = row.account_id ? accountMap.get(row.account_id) : undefined;
    const kind = classifySubtype(meta?.type ?? null, meta?.subtype ?? null);
    bucket[kind] += row.total;
  }

  return {
    year: thisYear,
    ytdCents,
    lastYearCents: lastYearRow?.total ?? 0,
    lifetimeCents: lifetimeRow?.total ?? 0,
    joinedAt: profileAgg?.joined ?? null,
    monthsElapsed,
    projectedYearCents: monthsElapsed > 0 ? Math.round((ytdCents / monthsElapsed) * 12) : ytdCents,
    householdMonthlyIncomeCents: profileAgg?.income ?? 0,
    monthly: monthly.map((m) => ({
      ym: m.ym,
      totalCents: m.total,
      byKind: stackedByMonth.get(m.ym) ?? { mortgage: 0, student: 0, credit_card: 0, auto: 0, other: 0 },
    })),
    accounts,
    byKind,
    recentCharges: rawTxns.map((t) => {
      const meta = t.account_id ? accountMap.get(t.account_id) : undefined;
      return {
        date:            t.date,
        merchant:        t.merchant_name ?? t.name,
        amountCents:     t.amount_cents,
        accountName:     meta?.name ?? null,
        institutionName: meta?.institution_name ?? null,
      };
    }),
    taxInputs: {
      mortgageInterest1098Cents:     taxInputs.mortgageInterest1098Cents,
      studentLoanInterest1098ECents: taxInputs.studentLoanInterest1098ECents,
    },
  };
}
