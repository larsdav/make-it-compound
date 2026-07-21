/**
 * Pay Yourself First spend-basis guards (2026-07-21) across the two places
 * that compute "available-to-spend minus month spend":
 *
 *   lib/budget/safe-to-spend.ts          computeSafeToSpend (PYF override)
 *   lib/budget-methods/pay-yourself-first/setup.ts
 *                                        computePayYourselfFirstActivityForUsers
 *
 * The PYF figure everywhere subtracts BUDGET-JUDGMENT spend — transfers/
 * rewards excluded AND one-off rows (excluded_from_rate = 1) dropped — and is
 * month-bounded on BOTH ends. Before this fix:
 *   • computeSafeToSpend's override subtracted the transfer-only cash-flow
 *     total, so marking a transaction one-off made the daily push / mobile
 *     hero disagree with the budget page at the same instant.
 *   • the activity query had no `date <= ?` bound, so a future-dated manual
 *     row counted against THIS month's available-to-spend on the page only.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { HouseholdReadScope } from "@/lib/household";
import { computeSafeToSpend } from "@/lib/budget/safe-to-spend";
import { computePayYourselfFirstActivityForUsers } from "@/lib/budget-methods/pay-yourself-first/setup";

 

jest.mock("@/lib/categories/system", () => ({
  ...jest.requireActual("@/lib/categories/system"),
  // Exclusion-id resolution is orthogonal here — pin one transfer category so
  // the clause SQL renders and the fake ledger can filter on it.
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue(["cat-transfer"]),
}));

jest.mock("@/lib/recurring", () => ({
  getRecurringForUser: jest.fn().mockResolvedValue([]),
}));

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: (_userId: string, env: CompoundEnv) =>
    (env as unknown as { DB_LEDGER: unknown }).DB_LEDGER,
}));

const USER = "00000000-0000-0000-0000-000000000001";
const SCOPE: HouseholdReadScope = {
  userIds: [USER],
  isShared: false,
  ownerId: USER,
  householdId: null,
};

const PYF_SETUP_ROW = {
  budget_method: "pay_yourself_first",
  completed_at: "2026-06-21T00:00:00.000Z",
  method_data: JSON.stringify({
    savings_target_type: "percentage",
    savings_target_value: 25,
    savings_target_cents: 150_000,
    available_to_spend_cents: 450_000,
  }),
};

describe("computeSafeToSpend — PYF override uses budget-judgment spend", () => {
  function fakeEnv(opts: { judgmentSpentCents: number }) {
    const ledgerQueries: Array<{ sql: string; binds: unknown[] }> = [];
    const DB_LEDGER = {
      prepare(sql: string) {
        return {
          bind: (...binds: unknown[]) => ({
            first: async () => {
              ledgerQueries.push({ sql, binds });
              return { spent: opts.judgmentSpentCents, income: 0 };
            },
            all: async () => {
              ledgerQueries.push({ sql, binds });
              return { results: [] };
            },
          }),
        };
      },
    };
    const DB_CORE = {
      prepare(sql: string) {
        return {
          bind: () => ({
            first: async () =>
              sql.includes("FROM budget_setup") ? PYF_SETUP_ROW : null,
            all: async () => ({ results: [] }), // goals
          }),
        };
      },
    };
    const env = { DB_CORE, DB_LEDGER } as unknown as CompoundEnv;
    return { env, ledgerQueries };
  }

  it("subtracts the judgment sum (one-offs excluded), not the cash-flow total, and returns pyfSpentCents", async () => {
    // Cash-flow total says $4,000 spent; the judgment sum (one-off dropped)
    // says $3,500. The override must use $3,500.
    const { env, ledgerQueries } = fakeEnv({ judgmentSpentCents: 350_000 });

    const sts = await computeSafeToSpend(USER, env, {
      scope: SCOPE,
      timezone: null,
      totals: { totalIncomeCents: 600_000, totalSpentCents: 400_000 },
    });

    expect(sts.safeToSpendSource).toBe("pay_yourself_first");
    expect(sts.pyfSpentCents).toBe(350_000);
    expect(sts.safeToSpendCents).toBe(450_000 - 350_000);
    // The cash-flow total is still reported untouched for callers' displays.
    expect(sts.totalSpentCents).toBe(400_000);

    // The judgment query really carries the one-off filter and both month
    // bounds — the regression shape was transfer-only and that clause was
    // exactly what let one-offs leak in.
    const judgment = ledgerQueries.find((q) => q.sql.includes("excluded_from_rate = 0"));
    expect(judgment).toBeDefined();
    expect(judgment!.sql).toContain("date >= ?");
    expect(judgment!.sql).toContain("date <= ?");
    expect(judgment!.sql).toContain("amount_cents > 0");
  });
});

describe("computePayYourselfFirstActivityForUsers — month-bounded on both ends", () => {
  it("passes a month-end bound and never returns a future-dated row", async () => {
    const IN_WINDOW = { id: "t1", user_id: USER, merchant: "Coffee", amount_cents: 500, date: "2026-07-05" };
    const FUTURE = { id: "t2", user_id: USER, merchant: "Rent (scheduled)", amount_cents: 90_000, date: "2026-08-01" };

    const ledgerQueries: Array<{ sql: string; binds: unknown[] }> = [];
    const DB_LEDGER = {
      prepare(sql: string) {
        return {
          bind: (...binds: unknown[]) => ({
            all: async () => {
              ledgerQueries.push({ sql, binds });
              // Behave like a real engine for the date bounds: honor the
              // `date <= ?` filter only when the SQL actually carries it.
              const upper = sql.includes("date <= ?") ? (binds[2] as string) : null;
              const rows = [IN_WINDOW, FUTURE].filter(
                (r) => r.date >= (binds[1] as string) && (!upper || r.date <= upper),
              );
              return { results: rows };
            },
          }),
        };
      },
    };
    const DB_CORE = {
      prepare() {
        return { bind: () => ({ all: async () => ({ results: [] }) }) }; // flags
      },
    };
    const env = { DB_CORE, DB_LEDGER } as unknown as CompoundEnv;

    const out = await computePayYourselfFirstActivityForUsers([USER], env, "2026-07-01");
    const activity = out.get(USER)!;

    const txnSql = ledgerQueries.find((q) => q.sql.includes("FROM transactions"));
    expect(txnSql).toBeDefined();
    expect(txnSql!.sql).toContain("date >= ? AND date <= ?");
    expect(txnSql!.binds).toContain("2026-07-31");

    expect(activity.spentCents).toBe(500);
    expect(activity.transactions.map((t) => t.id)).toEqual(["t1"]);
  });
});
