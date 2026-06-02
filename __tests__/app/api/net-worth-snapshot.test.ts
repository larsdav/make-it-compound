/**
 * POST /api/net-worth/snapshot — mobile parity for upsertNetWorthSnapshot.
 *
 *   1. 401/400 gates
 *   2. Bounds: assets/debts must be >= 0; net worth bounded
 *   3. Upserts using ON CONFLICT(user_id, month) — same (user, month) just
 *      replaces values
 *   4. Month is computed server-side as YYYY-MM-01 (UTC); client never
 *      passes one
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();
jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetUser = jest.fn();
jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
  }),
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });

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
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/net-worth/snapshot", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

describe("POST /api/net-worth/snapshot", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/net-worth/snapshot/route");
    const res = await POST(makeReq({ netWorthCents: 0, assetsCents: 0, debtsCents: 0 }));
    expect(res.status).toBe(401);
  });

  it("400 when assetsCents is negative", async () => {
    const { POST } = await import("@/app/api/net-worth/snapshot/route");
    const res = await POST(makeReq({ netWorthCents: 0, assetsCents: -1, debtsCents: 0 }));
    expect(res.status).toBe(400);
  });

  it("400 when netWorthCents is non-integer", async () => {
    const { POST } = await import("@/app/api/net-worth/snapshot/route");
    const res = await POST(makeReq({ netWorthCents: 1.5, assetsCents: 0, debtsCents: 0 }));
    expect(res.status).toBe(400);
  });

  it("inserts with computed month and ON CONFLICT upsert clause", async () => {
    const { POST } = await import("@/app/api/net-worth/snapshot/route");
    const res = await POST(makeReq({ netWorthCents: 12345, assetsCents: 50000, debtsCents: 37655 }));
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.month).toMatch(/^\d{4}-\d{2}-01$/);

    expect(calls[0]!.sql).toMatch(/INSERT INTO net_worth_snapshots/);
    expect(calls[0]!.sql).toMatch(/ON CONFLICT\(user_id, month\) DO UPDATE SET/);
    // bindings: (id, user_id, month, net, assets, debts)
    expect(calls[0]!.bindings[1]).toBe(USER_A);
    expect(calls[0]!.bindings[3]).toBe(12345);
    expect(calls[0]!.bindings[4]).toBe(50000);
    expect(calls[0]!.bindings[5]).toBe(37655);
  });
});
