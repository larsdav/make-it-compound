/**
 * api-misc #15 — POST /api/categories writes is_income in lockstep with the
 * RESOLVED kind, matching the web createCategory action (resolveCategoryKind)
 * and the PATCH mirror. Regression for the mobile↔web divergence where a
 * { kind:"income" } create (no isIncome flag) persisted is_income=0.
 *
 * INSERT bind order (route.ts):
 *   0 id, 1 user_id, 2 household_id, 3 name, 4 icon, 5 color,
 *   6 is_income, 7 kind, 8 flow_role
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

jest.mock("@/lib/audit", () => ({
  auditAction:   jest.fn().mockResolvedValue(undefined),
  writeAuditLog: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/categories-cache", () => ({
  invalidateCategoriesForUser: jest.fn().mockResolvedValue(undefined),
  invalidateCategoriesForHousehold: jest.fn().mockResolvedValue(undefined),
}));

const getHouseholdKeyMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey: (...args: unknown[]) => getHouseholdKeyMock(...args),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetApiUser.mockResolvedValue({ id: USER_A, email: "a@test.com" });
  getHouseholdKeyMock.mockResolvedValue({ householdId: null });
  env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });

  const stmt = env.DB_CORE._stmt;
  let lastCall: Call = { sql: "", bindings: [] };
  env.DB_CORE.prepare.mockImplementation((sql: string) => {
    lastCall = { sql, bindings: [] };
    return stmt;
  });
  stmt.bind.mockImplementation((...args: unknown[]) => {
    lastCall.bindings = args;
    calls.push(lastCall);
    return stmt;
  });
});

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/categories", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function insertBindings(): unknown[] {
  return calls.find((c) => /INSERT INTO categories/.test(c.sql))!.bindings;
}

describe("POST /api/categories — is_income lockstep with resolved kind", () => {
  it('kind:"income" with NO isIncome flag persists is_income=1 (the mobile-create case)', async () => {
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(post({ name: "Salary", kind: "income" }));
    expect(res.status).toBe(201);
    const b = insertBindings();
    expect(b[7]).toBe("income"); // resolved kind
    expect(b[6]).toBe(1);        // is_income derived from kind, not the (absent) flag
  });

  it("a raw isIncome:true that CONTRADICTS kind:'expense' does NOT leak into is_income", async () => {
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(post({ name: "Groceries", kind: "expense", isIncome: true }));
    expect(res.status).toBe(201);
    const b = insertBindings();
    expect(b[7]).toBe("expense");
    expect(b[6]).toBe(0); // derived from resolved kind, never the contradicting raw flag
  });

  it("a wealth-building flowRole forces kind='transfer' and is_income=0 even with isIncome:true", async () => {
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(post({ name: "Emergency Fund", flowRole: "saving", isIncome: true }));
    expect(res.status).toBe(201);
    const b = insertBindings();
    expect(b[7]).toBe("transfer");
    expect(b[6]).toBe(0);
  });

  it("isIncome:true with no explicit kind still resolves kind='income' → is_income=1", async () => {
    const { POST } = await import("@/app/api/categories/route");
    const res = await POST(post({ name: "Bonus", isIncome: true }));
    expect(res.status).toBe(201);
    const b = insertBindings();
    expect(b[7]).toBe("income");
    expect(b[6]).toBe(1);
  });
});
