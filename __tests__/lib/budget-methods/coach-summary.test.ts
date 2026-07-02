/**
 * buildClientBudgetSummaries — coach-roster budget rollups
 * (lib/budget-methods/coach-summary.ts).
 *
 * Pins the 2026-07-01 production-readiness fix (BUD-2): the batched
 * zero_based_categories roster read must exclude soft-deleted rows
 * (`deleted_at IS NULL`, migration 0094) like every other read of that table
 * — a client's deleted category must not inflate the roster's category count
 * or over-budget flags. Also pins the effective-income overlay the roster
 * shares with dbGetBudgetSetup (profile take-home beats setup income).
 *
 * The per-method spend helpers and household expansion are mocked; the fake
 * D1 honors the SQL it receives — the deleted_at filter applies only when
 * the query asks for it — so dropping the filter fails the test.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { buildClientBudgetSummaries } from "@/lib/budget-methods/coach-summary";
import { getHouseholdMembersForUsers } from "@/lib/household";
import { computeZeroBasedSpendForUsers } from "@/lib/budget-methods/zero-based/setup";
import { computeMonthActualsForUsers } from "@/lib/budget-methods/setup";

jest.mock("@/lib/household", () => ({
  // Lean mock: coach-summary only calls getHouseholdMembersForUsers; the
  // other names exist so transitive importers' destructuring stays happy.
  getHouseholdMembersForUsers: jest.fn(),
  getHouseholdReadScope: jest.fn(),
  getHouseholdKey: jest.fn(),
  householdScopeSql: jest.fn(),
}));
jest.mock("@/lib/budget-methods/zero-based/setup", () => ({
  ...jest.requireActual("@/lib/budget-methods/zero-based/setup"),
  computeZeroBasedSpendForUsers: jest.fn(),
}));
jest.mock("@/lib/budget-methods/setup", () => ({
  ...jest.requireActual("@/lib/budget-methods/setup"),
  computeMonthActualsForUsers: jest.fn(),
}));

const CLIENT      = "00000000-0000-0000-0000-0000000000c1";
const ACTIVE_CAT  = "11111111-1111-4111-8111-111111111111";
const DELETED_CAT = "22222222-2222-4222-8222-222222222222";

const setupRow = {
  id:                   "setup-1",
  user_id:              CLIENT,
  budget_method:        "zero_based",
  setup_version:        2,
  monthly_income_cents: 400_000,
  method_data:          JSON.stringify({ category_count: 2, income_assigned_cents: 60_000 }),
  completed_at:         "2026-06-01T00:00:00.000Z",
  created_at:           "2026-06-01T00:00:00.000Z",
  updated_at:           "2026-06-01T00:00:00.000Z",
};

// Declared profile take-home (solo, no household) — must WIN over the
// setup's stored 400_000 via the read-time overlay.
const profileIncomeRow = { id: CLIENT, own: 500_000, household_id: null, hh_total: 0 };

const zbCategoryRows = [
  { user_id: CLIENT, id: ACTIVE_CAT,  name: "Groceries", category_group: "Essentials", monthly_budget_cents: 50_000, deleted_at: null },
  // Soft-deleted (0094) — massively "over budget" if it leaks into the roster.
  { user_id: CLIENT, id: DELETED_CAT, name: "Old Hobby", category_group: "Fun",        monthly_budget_cents: 10_000, deleted_at: "2026-06-15T00:00:00.000Z" },
];

function fakeCore() {
  const executed: string[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(..._args: unknown[]) {
          return {
            async all() {
              executed.push(sql);
              if (sql.includes("FROM budget_setup"))  return { results: [setupRow] };
              if (sql.includes("FROM fixed_bills"))   return { results: [] };
              if (sql.includes("FROM sinking_funds")) return { results: [] };
              if (sql.includes("FROM profiles p"))    return { results: [profileIncomeRow] };
              if (sql.includes("FROM zero_based_categories")) {
                // Honor the query: filter soft-deleted rows ONLY when asked.
                const rows = sql.includes("deleted_at IS NULL")
                  ? zbCategoryRows.filter((r) => r.deleted_at === null)
                  : zbCategoryRows;
                return { results: rows.map(({ deleted_at: _d, ...rest }) => rest) };
              }
              return { results: [] };
            },
            async first() { executed.push(sql); return null; },
            async run()   { executed.push(sql); return { meta: { changes: 0 } }; },
          };
        },
      };
    },
  };
  return { db, executed };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getHouseholdMembersForUsers).mockResolvedValue(new Map([[CLIENT, [CLIENT]]]));
  jest.mocked(computeZeroBasedSpendForUsers).mockResolvedValue(new Map([[
    CLIENT,
    {
      // Spend on BOTH the active and the soft-deleted category — mappings to a
      // deleted category are historical data and still come back from the
      // spend aggregation; the roster must ignore the deleted one.
      spentByCategory: new Map([[ACTIVE_CAT, 30_000], [DELETED_CAT, 90_000]]),
      unmapped:        [],
      sourceByTxn:     new Map(),
    },
  ]]));
  jest.mocked(computeMonthActualsForUsers).mockResolvedValue(new Map([[
    CLIENT,
    { totalSpendCents: 120_000, daytodayActualCents: 50_000, lastTransactionAt: "2026-06-28" },
  ]]));
});

describe("buildClientBudgetSummaries — zero-based roster rollup", () => {
  it("excludes soft-deleted categories from the roster read (deleted_at IS NULL)", async () => {
    const { db, executed } = fakeCore();
    const env = { DB_CORE: db } as unknown as CompoundEnv;

    const out = await buildClientBudgetSummaries([CLIENT], env);
    const zb = out.get(CLIENT)!.summary.zeroBased!;

    // The batched roster SQL itself carries the filter…
    const zbSql = executed.find((q) => q.includes("FROM zero_based_categories"));
    expect(zbSql).toContain("deleted_at IS NULL");

    // …so the deleted category never inflates the rollup.
    expect(zb.categoryCount).toBe(1);
    expect(zb.categoriesOverBudget).toBe(0);   // 30_000 spent of 50_000 — not the deleted 90_000/10_000
    expect(zb.largestOverrun).toBeNull();
    expect(zb.topGroups).toEqual([{ group: "Essentials", budgetCents: 50_000, spentCents: 30_000 }]);
  });

  it("overlays the client's profile take-home over the setup income", async () => {
    const { db } = fakeCore();
    const env = { DB_CORE: db } as unknown as CompoundEnv;

    const out = await buildClientBudgetSummaries([CLIENT], env);
    const enrichment = out.get(CLIENT)!;

    expect(enrichment.summary.method).toBe("zero_based");
    expect(enrichment.summary.setupComplete).toBe(true);
    // 500_000 declared profile take-home beats the setup's stored 400_000.
    expect(enrichment.summary.zeroBased!.monthlyIncomeCents).toBe(500_000);
    expect(enrichment.lastTransactionAt).toBe("2026-06-28");
  });
});
