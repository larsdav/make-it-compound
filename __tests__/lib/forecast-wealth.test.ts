import { createMockEnv } from "../../__mocks__/cfEnvMock";

let scopeUserIds = ["user-1"];
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: scopeUserIds, isShared: scopeUserIds.length > 1, ownerId: null, householdId: scopeUserIds.length > 1 ? "hh" : null }),
  householdScopeSql: () => ({ whereClause: "user_id IN (?)", binds: scopeUserIds }),
}));

import { getRecurringWealthContributions } from "@/lib/forecast";

const env = createMockEnv() as unknown as Parameters<typeof getRecurringWealthContributions>[1];

type Cat = { id: string; flow_role: string };
type Sum = { category_id: string; cents: number };

const coreAll   = (env.DB_CORE   as unknown as { _stmt: { all: jest.Mock } })._stmt.all;
const ledgerAll = (env.DB_LEDGER as unknown as { _stmt: { all: jest.Mock } })._stmt.all;

function prime(cats: Cat[], sums: Sum[]) {
  coreAll.mockResolvedValue({ results: cats, meta: {}, success: true });
  ledgerAll.mockResolvedValue({ results: sums, meta: {}, success: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  scopeUserIds = ["user-1"];
});

describe("getRecurringWealthContributions", () => {
  test("averages the 90-day window into a monthly figure, split by role", async () => {
    // 90 days ≈ 3 months → divide by 3.
    prime(
      [{ id: "cat-save", flow_role: "saving" }, { id: "cat-inv", flow_role: "investing" }],
      [{ category_id: "cat-save", cents: 90_000 }, { category_id: "cat-inv", cents: 150_000 }],
    );
    const r = await getRecurringWealthContributions("user-1", env);
    expect(r).toEqual({
      savingMonthlyCents:    30_000,  // 90k / 3
      investingMonthlyCents: 50_000,  // 150k / 3
      totalMonthlyCents:     80_000,
    });
  });

  test("returns zeros and skips the ledger when no tagged categories", async () => {
    prime([], []);
    const r = await getRecurringWealthContributions("user-1", env);
    expect(r).toEqual({ savingMonthlyCents: 0, investingMonthlyCents: 0, totalMonthlyCents: 0 });
    expect(ledgerAll).not.toHaveBeenCalled();
  });

  test("ignores ledger rows for an unknown category id", async () => {
    prime(
      [{ id: "cat-inv", flow_role: "investing" }],
      [{ category_id: "cat-inv", cents: 30_000 }, { category_id: "stale", cents: 99_000 }],
    );
    const r = await getRecurringWealthContributions("user-1", env);
    expect(r).toEqual({ savingMonthlyCents: 0, investingMonthlyCents: 10_000, totalMonthlyCents: 10_000 });
  });

  test("rounds the monthly average", async () => {
    prime(
      [{ id: "cat-save", flow_role: "saving" }],
      [{ category_id: "cat-save", cents: 10_000 }],  // 10000 / 3 = 3333.33 → 3333
    );
    const r = await getRecurringWealthContributions("user-1", env);
    expect(r.savingMonthlyCents).toBe(3_333);
  });
});
