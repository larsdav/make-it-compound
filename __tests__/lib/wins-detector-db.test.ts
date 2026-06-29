/**
 * Tests for lib/wins/detector.ts — detectWin with mocked D1
 *
 * detectWin runs up to 6 sub-detectors in order and returns the first win.
 * We test: null when no detector fires, specific win types, error resilience.
 */

import { detectWin } from "@/lib/wins/detector";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

// Mock all household helpers — isolate the detector logic itself
jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn().mockResolvedValue({
    userIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
    householdId: null,
  }),
  getHouseholdKey:     jest.fn().mockResolvedValue({ householdId: null }),
  householdScopeSql:   jest.fn().mockReturnValue({ whereClause: "user_id = ?", binds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }),
  sharedResourceWhere: jest.fn().mockReturnValue({ sql: "user_id = ?", binds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }),
}));

jest.mock("@/lib/categories/system", () => ({
  getTransferCategoryIds:     jest.fn().mockResolvedValue([]),
  transferExclusionClause:    jest.fn().mockReturnValue({ sql: "", binds: [] }),
  budgetSpendExclusionClause: jest.fn().mockReturnValue({ sql: "", binds: [] }),
  budgetSpendExclusionClauseForUsers: jest.fn().mockResolvedValue({ sql: "", binds: [] }),
}));

jest.mock("@/lib/db/ledger", () => ({
  ledgerForUser: jest.fn().mockImplementation(() => env.DB_LEDGER),
}));

// All DB methods return empty by default — each test overrides what it needs
function setupEmptyDb() {
  const ls = env.DB_LEDGER._stmt;
  env.DB_LEDGER.prepare.mockReturnValue(ls);
  ls.bind.mockReturnValue(ls);
  ls.first.mockResolvedValue(null);
  ls.all.mockResolvedValue({ success: true, meta: {}, results: [] });

  const cs = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(cs);
  cs.bind.mockReturnValue(cs);
  cs.first.mockResolvedValue(null);
  cs.all.mockResolvedValue({ success: true, meta: {}, results: [] });

  const as_ = env.DB_AUDIT._stmt;
  env.DB_AUDIT.prepare.mockReturnValue(as_);
  as_.bind.mockReturnValue(as_);
  as_.first.mockResolvedValue(null);
  as_.all.mockResolvedValue({ success: true, meta: {}, results: [] });
}

beforeEach(() => {
  jest.clearAllMocks();
  setupEmptyDb();
});

// noSpendWin fires when the user has 0 transactions in the last 7 days (7 no-spend days ≥ 2).
// To make detectors before it return null while also suppressing noSpend:
// we make the ledger return spend entries on EVERY day (no consecutive zero-spend days).
function makeSpendEveryDay() {
  // Return distinct spend dates for every day of the last 7 days so noSpend is blocked
  const days: Array<{ date: string }> = [];
  for (let i = 0; i < 7; i++) {
    days.push({ date: new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10) });
  }
  return { success: true, meta: {}, results: days };
}

describe("detectWin", () => {
  it("returns null when no detector fires and spend on every day blocks no_spend", async () => {
    // Suppress noSpendWin: inject spend entries for all 7 days
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    // Suppress streakWin: 0 login days → null (return object with days=0 which is falsy as <3)
    // Suppress budgetSetupWin: must return null (not a truthy object)
    env.DB_AUDIT._stmt.first.mockResolvedValue(null);
    const result = await detectWin(USER_A, env as never);
    expect(result).toBeNull();
  });

  it("returns a streak win (winType=streak) when audit log has 4 login days", async () => {
    // Suppress noSpendWin with daily spend so streak (#3) can win
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    env.DB_AUDIT._stmt.first.mockResolvedValue({ days: 4 });

    const result = await detectWin(USER_A, env as never);

    expect(result).not.toBeNull();
    expect(result!.winType).toBe("streak");
    expect(result!.winTitle).toContain("4");
  });

  it("returns a debt win when user has a debt_payoff contribution this week", async () => {
    // goalContributionWin is detector #4
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    env.DB_AUDIT._stmt.first.mockResolvedValue(null); // streak null + budgetSetup null
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ amount_cents: 50000, note: null, name: "Student Loan", type: "debt_payoff" }],
    });

    const result = await detectWin(USER_A, env as never);

    expect(result).not.toBeNull();
    expect(result!.winType).toBe("debt");
    expect(result!.winTitle).toContain("Student Loan");
  });

  it("returns an emergency_fund win for emergency_fund goal contributions", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    env.DB_AUDIT._stmt.first.mockResolvedValue({ days: 0 });
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ amount_cents: 25000, note: null, name: "Emergency Fund", type: "emergency_fund" }],
    });

    const result = await detectWin(USER_A, env as never);

    expect(result).not.toBeNull();
    expect(result!.winType).toBe("emergency_fund");
  });

  it("binds exactly as many params as the contributions query has placeholders (solo user)", async () => {
    // Regression: goalContributionWin hardcoded the two-? household form, so a
    // solo user (sharedResourceWhere → 1 bind) supplied 2 binds for 3 ?s and D1
    // threw "Wrong number of parameter bindings". The bind mock is a passthrough
    // and never enforces parity, so assert it explicitly here.
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    env.DB_AUDIT._stmt.first.mockResolvedValue(null);
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ amount_cents: 50000, note: null, name: "Student Loan", type: "debt_payoff" }],
    });

    await detectWin(USER_A, env as never);

    // Find the prepare()/bind() pair for the contributions query and compare counts.
    const prepareCalls = env.DB_CORE.prepare.mock.calls as Array<[string]>;
    const bindCalls = env.DB_CORE._stmt.bind.mock.calls as Array<unknown[]>;
    const contribSql = prepareCalls.find(([sql]) => sql.includes("savings_goal_contributions"))?.[0];
    const idx = prepareCalls.findIndex(([sql]) => sql.includes("savings_goal_contributions"));
    expect(contribSql).toBeDefined();
    const placeholders = (contribSql!.match(/\?/g) ?? []).length;
    expect(bindCalls[idx]).toHaveLength(placeholders);
  });

  it("does NOT return a goal win for a plain savings goal type", async () => {
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    env.DB_AUDIT._stmt.first.mockResolvedValue(null); // streak null + budgetSetup null, budgetSetup null
    env.DB_CORE._stmt.all.mockResolvedValue({
      success: true, meta: {},
      results: [{ amount_cents: 10000, note: null, name: "Vacation", type: "savings" }],
    });

    const result = await detectWin(USER_A, env as never);
    expect(result).toBeNull();
  });

  it("returns a no_spend win when user has 2+ consecutive zero-spend days", async () => {
    // 5 days of spend + 2 consecutive no-spend days at the end → longest=2 → win
    const days: Array<{ date: string }> = [];
    for (let i = 2; i < 7; i++) { // 5 spend days (indices 2-6)
      days.push({ date: new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10) });
    }
    env.DB_LEDGER._stmt.all.mockResolvedValue({ success: true, meta: {}, results: days });
    // Suppress streak & goal & budget detectors
    env.DB_AUDIT._stmt.first.mockResolvedValue({ days: 0 });
    env.DB_CORE._stmt.all.mockResolvedValue({ success: true, meta: {}, results: [] });

    const result = await detectWin(USER_A, env as never);

    expect(result).not.toBeNull();
    expect(result!.winType).toBe("no_spend");
  });

  it("continues to next detector when one throws an error", async () => {
    // categoryWin (DB_LEDGER.first) throws — should fall through to streak
    env.DB_LEDGER.prepare
      .mockImplementationOnce(() => { throw new Error("DB error"); }) // categoryWin fails
      .mockReturnValue(env.DB_LEDGER._stmt);
    env.DB_LEDGER._stmt.all.mockResolvedValue(makeSpendEveryDay());
    env.DB_AUDIT._stmt.first.mockResolvedValue({ days: 5 });

    const result = await detectWin(USER_A, env as never);

    expect(result).not.toBeNull();
    expect(result!.winType).toBe("streak");
  });
});
