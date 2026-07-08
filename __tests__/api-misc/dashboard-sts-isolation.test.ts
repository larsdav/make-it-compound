/**
 * api-misc #36 — GET /api/mobile/dashboard must degrade, not 500, when the
 * best-effort computeSafeToSpend sub-computation throws. Safe-to-Spend is an
 * optional card (schema marks its three fields optional); daysLeft is derived
 * from the month boundaries independently so it survives an STS failure.
 */

import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({ getApiUser: () => mockGetApiUser() }));

const stsMock = jest.fn();
jest.mock("@/lib/budget/safe-to-spend", () => ({
  computeSafeToSpend: (...a: unknown[]) => stsMock(...a),
}));

jest.mock("@/lib/household", () => ({
  getHouseholdReadScope: jest.fn().mockResolvedValue({
    userIds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"], isShared: false, ownerId: null,
  }),
  householdScopeSql: () => ({ whereClause: "user_id = ?", binds: ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"] }),
}));
jest.mock("@/lib/categories/system", () => ({
  getCashflowExcludedCategoryIdsForUsers: jest.fn().mockResolvedValue([]),
  transferExclusionClause: () => ({ sql: "", binds: [] }),
}));
jest.mock("@/lib/categories-cache", () => ({
  getCategoriesForScope: jest.fn().mockResolvedValue([]),
}));
jest.mock("@/lib/db/ledger", () => ({ ledgerForUser: () => env.DB_CORE }));
jest.mock("@/lib/analytics/events", () => ({ trackEvent: jest.fn() }));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  stmt.first.mockResolvedValue(null); // profile timezone + coach lookup
});

describe("GET /api/mobile/dashboard — safe-to-spend isolation (#36)", () => {
  it("returns 200 and omits the optional STS fields when computeSafeToSpend throws", async () => {
    stsMock.mockRejectedValue(new Error("transient D1 read failed"));
    const { GET } = await import("@/app/api/mobile/dashboard/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    // daysLeft is required and must still be present + sane.
    expect(typeof body.daysLeft).toBe("number");
    expect(body.daysLeft as number).toBeGreaterThanOrEqual(1);
    // The three optional STS fields are omitted entirely (JSON drops undefined).
    expect(body).not.toHaveProperty("safeToSpendCents");
    expect(body).not.toHaveProperty("safePerDayCents");
    expect(body).not.toHaveProperty("safeToSpendSource");
  });

  it("includes the STS fields when the computation succeeds", async () => {
    stsMock.mockResolvedValue({
      safeToSpendCents: 42_00, safePerDayCents: 300, safeToSpendSource: "default",
      totalIncomeCents: 0, totalSpentCents: 0, daysLeft: 14, budgetMethod: null,
    });
    const { GET } = await import("@/app/api/mobile/dashboard/route");
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json() as Record<string, unknown>;
    expect(body.safeToSpendCents).toBe(42_00);
    expect(body.safeToSpendSource).toBe("default");
  });
});
