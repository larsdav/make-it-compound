/**
 * POST /api/net-worth/snapshot — server-authoritative household net worth.
 *
 *   1. 401 gate
 *   2. Net worth is RECOMPUTED server-side from household accounts via the
 *      canonical classifier — any client body is ignored (the 2026-06-29 fix:
 *      a stale mobile build counted every non-credit/loan account as an asset
 *      and persisted a divergent snapshot).
 *   3. Upserts ON CONFLICT(user_id, month); month computed server-side (UTC).
 */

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
  // getHouseholdReadScope profile lookup → null → solo scope [USER_A].
  stmt.first.mockResolvedValue(null);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
});

describe("POST /api/net-worth/snapshot", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/net-worth/snapshot/route");
    const res = await POST();
    expect(res.status).toBe(401);
  });

  it("recomputes net worth server-side with canonical classification (ignores client body)", async () => {
    // The account set the server classifies. A `type='other'` non-property
    // account must count toward NEITHER assets nor debts — the exact case that
    // diverged when the client computed "assets = everything not credit/loan".
    env.DB_CORE._stmt.all.mockResolvedValue({
      results: [
        { type: "depository", subtype: "checking", current_balance_cents: 50_000 },
        { type: "credit",     subtype: "card",     current_balance_cents: 37_655 },
        { type: "other",      subtype: "crypto",   current_balance_cents: 999_999 },
      ],
      meta: {}, success: true,
    });

    const { POST } = await import("@/app/api/net-worth/snapshot/route");
    const res = await POST();
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.month).toMatch(/^\d{4}-\d{2}-01$/);

    const insert = calls.find((c) => /INSERT INTO net_worth_snapshots/.test(c.sql));
    expect(insert).toBeDefined();
    expect(insert!.sql).toMatch(/ON CONFLICT\(user_id, month\) DO UPDATE SET/);
    // bindings: (id, user_id, month, net, assets, debts) — SERVER-computed.
    // assets = 50,000 (depository only; crypto `other` excluded);
    // debts = 37,655 (credit); net = 12,345. If the route had trusted a client
    // body or used "everything non-credit/loan is an asset", assets would be
    // 1,049,999 and this fails.
    expect(insert!.bindings[1]).toBe(USER_A);
    expect(insert!.bindings[3]).toBe(12_345);
    expect(insert!.bindings[4]).toBe(50_000);
    expect(insert!.bindings[5]).toBe(37_655);
  });
});
