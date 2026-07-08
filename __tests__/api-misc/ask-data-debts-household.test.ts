/**
 * api-misc #6 — the Ask Compound "debts" slice must be household-scoped like
 * the sibling goals() fetcher and GET /api/debts, so a household member's Ask
 * answer includes the partner's debts. The old `WHERE d.user_id = ?` dropped
 * them, contradicting the /app/debts screen.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const getHouseholdKeyMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey: (...a: unknown[]) => getHouseholdKeyMock(...a),
  sharedResourceWhere: (householdId: string | null, userId: string) =>
    householdId
      ? { sql: "(household_id = ? OR (household_id IS NULL AND user_id = ?))", binds: [householdId, userId] }
      : { sql: "user_id = ?", binds: [userId] },
  // Referenced elsewhere in ask-data (other fetchers) but not by debts() — stub
  // so the module binding resolves.
  getHouseholdReadScope: jest.fn(),
  householdScopeSql:     jest.fn(),
}));
jest.mock("@/lib/debts", () => ({
  resolveDebtBalanceCents: (a: { balanceCents: number }) => a.balanceCents,
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HH     = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

let env: ReturnType<typeof createMockEnv>;
let sqls: string[];

beforeEach(() => {
  jest.clearAllMocks();
  env = createMockEnv();
  sqls = [];
  env.DB_CORE.prepare.mockImplementation((sql: string) => { sqls.push(sql); return env.DB_CORE._stmt; });
  env.DB_CORE._stmt.bind.mockReturnValue(env.DB_CORE._stmt);
  env.DB_CORE._stmt.all.mockResolvedValue({
    results: [
      { name: "Visa", type: "credit_card", balance_cents: 120000, apr_basis_points: 1999, min_payment_cents: 3500, account_id: null, account_balance_cents: null },
    ],
    meta: {}, success: true,
  });
});

describe("ask-data debts() — household scope (#6)", () => {
  it("uses the household-scoped, alias-qualified clause and binds householdId when in a household", async () => {
    getHouseholdKeyMock.mockResolvedValue({ householdId: HH });
    const { dataFetchers } = await import("@/lib/ai/ask-data");
    const out = await dataFetchers.debts(USER_A, env as never);
    expect(out).toContain("Visa");
    const debtSql = sqls.find((s) => /FROM debts d/.test(s))!;
    expect(debtSql).toMatch(/d\.household_id/);   // scoped to the household, not d.user_id only
    expect(debtSql).not.toMatch(/WHERE d\.user_id = \?$/);
    expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith(HH, USER_A);
  });

  it("falls back to user scope for a solo user (no household)", async () => {
    getHouseholdKeyMock.mockResolvedValue({ householdId: null });
    const { dataFetchers } = await import("@/lib/ai/ask-data");
    await dataFetchers.debts(USER_A, env as never);
    expect(env.DB_CORE._stmt.bind).toHaveBeenCalledWith(USER_A);
  });
});
