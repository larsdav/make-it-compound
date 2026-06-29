/**
 * Regression guard for the earmarked saving/investing aggregation in
 * `resolveGrossSavings`.
 *
 * The bug it protects against: when BOTH legs of a fully-connected internal
 * transfer carry the saving/investing category, a naive `SUM(amount_cents)` nets
 * the funding outflow (+) against the destination inflow (−) to $0 — so a real
 * $500/mo saved read as 0% saved.
 *
 * The fix counts only the funding OUTFLOW leg (`amount_cents > 0`); the negative
 * destination leg is excluded at the SQL level, so the pair can't cancel. It
 * deliberately does NOT key off account type — an earlier "exclude savings/
 * investment destination accounts" attempt wrongly deleted funding legs that
 * happened to live in a savings-subtype account (e.g. a saving funded from a
 * high-yield savings account), zeroing real savings transfers.
 *
 * D1 is mocked (it can't run the SQL), so these verify the WIRING: the resolver
 * must NOT look up accounts, and the earmarked-sum query must restrict to
 * `amount_cents > 0`.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const scopeUserIds = ["user-1"];
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: () =>
    Promise.resolve({ userIds: scopeUserIds, isShared: false, ownerId: null, householdId: null }),
  householdScopeSql: () => ({ whereClause: "user_id IN (?)", binds: [...scopeUserIds] }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds: () => Promise.resolve([]),
  transferExclusionClause: () => ({ sql: "", binds: [] }),
  cashflowExclusionClauseForUsers: () => Promise.resolve({ sql: "", binds: [] }),
}));

const mockLoadHouseholdPretax = jest.fn();
jest.mock("@/lib/savings/pretax", () => ({
  loadHouseholdPretax: () => mockLoadHouseholdPretax(),
}));

import { resolveGrossSavings } from "@/lib/savings/rate";

const env = createMockEnv() as unknown as Parameters<typeof resolveGrossSavings>[1];
const coreAll = (env.DB_CORE as unknown as { _stmt: { all: jest.Mock } })._stmt.all;
const ledgerAll = (env.DB_LEDGER as unknown as { _stmt: { all: jest.Mock } })._stmt.all;
const ledgerPrepare = (env.DB_LEDGER as unknown as { prepare: jest.Mock }).prepare;

// One completed prior month of cash flow so the resolver doesn't query it itself
// and the window has activity.
const monthlyRows = [{ month: "2000-01", income: 600_000, expense: 590_000 }];

beforeEach(() => {
  jest.clearAllMocks();
  mockLoadHouseholdPretax.mockResolvedValue({
    four01kCents: 0, matchCents: 0, hsaCents: 0,
    grossIncomeCents: 0, declaredTakeHomeCents: 0, totalCents: 0, hasData: false,
  });
});

test("credits the funding outflow leg and restricts the sum to amount_cents > 0", async () => {
  // Only DB_CORE read is the saving/investing categories — no account lookup.
  coreAll.mockResolvedValueOnce({
    results: [{ id: "cat-save", flow_role: "saving" }], meta: {}, success: true,
  });
  // The earmarked sum (funding outflow only) over the window.
  ledgerAll.mockResolvedValueOnce({
    results: [{ category_id: "cat-save", net: 50_000 }], meta: {}, success: true,
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  // No accounts lookup — the resolver no longer keys off account type.
  expect(coreAll).toHaveBeenCalledTimes(1);
  // The earmarked-sum query restricts to the funding outflow leg.
  const sql = ledgerPrepare.mock.calls.at(-1)?.[0] as string;
  expect(sql).toContain("amount_cents > 0");
  // The $500/mo saving transfer is credited, not cancelled to 0.
  expect(r.breakdown.components.savingsTransferCents).toBe(50_000);
});

test("its own cash-flow query excludes user-marked one-offs (excluded_from_rate = 0)", async () => {
  // No monthlyRows → the resolver runs its own cash-flow aggregate, which must
  // drop transactions flagged excluded_from_rate (migration 0067).
  coreAll.mockResolvedValueOnce({ results: [], meta: {}, success: true }); // no ewb cats
  await resolveGrossSavings("user-1", env); // omit monthlyRows

  const cashFlowSql = ledgerPrepare.mock.calls
    .map((c) => c[0] as string)
    .find((sql) => sql.includes("AS income") && sql.includes("AS expense"));
  expect(cashFlowSql).toBeDefined();
  expect(cashFlowSql).toContain("excluded_from_rate = 0");
});

test("splits investing onto its own component", async () => {
  coreAll.mockResolvedValueOnce({
    results: [{ id: "cat-inv", flow_role: "investing" }], meta: {}, success: true,
  });
  ledgerAll.mockResolvedValueOnce({
    results: [{ category_id: "cat-inv", net: 30_000 }], meta: {}, success: true,
  });

  const r = await resolveGrossSavings("user-1", env, { monthlyRows });

  expect(r.breakdown.components.investTransferCents).toBe(30_000);
  expect(r.breakdown.components.savingsTransferCents).toBe(0);
});
