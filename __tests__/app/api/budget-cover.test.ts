/**
 * POST /api/budget/cover — mobile parity for coverFromCategory.
 *
 *   1. 401/400 gates (auth, bad JSON, invalid uuids, same category)
 *   2. 400 missing_from / missing_to when budget row absent
 *   3. 400 insufficient when source balance < amount (pre-check)
 *   4. 400 insufficient when the guarded atomic move is a no-op at write time
 *      (concurrent race) — and NO budget_reallocations row is written
 *   5. Happy path: one atomic debit+credit UPDATE (changes === 2) + an
 *      INSERT budget_reallocations row
 *   6. Household scoping: scope WHERE binds household_id when present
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

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({ auditAction: (...args: unknown[]) => auditMock(...args) }));

const householdMock = jest.fn();
jest.mock("@/lib/household", () => ({
  getHouseholdKey: (...args: unknown[]) => householdMock(...args),
  sharedResourceWhere: (householdId: string | null, userId: string) =>
    householdId
      ? { sql: "household_id = ?",    binds: [householdId] }
      : { sql: "user_id = ?",          binds: [userId] },
}));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FROM   = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const TO     = "11111111-1111-4111-8111-111111111111";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  householdMock.mockResolvedValue({ householdId: null });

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
  // Default: both budget lookups return rows
  stmt.first
    .mockResolvedValueOnce({ id: "from-row", amount_cents: 50000 })
    .mockResolvedValueOnce({ id: "to-row",   amount_cents: 10000 });
  // Default: the atomic debit+credit UPDATE touches both rows (2 changes) and
  // the reallocation INSERT touches one. The helper keys success off `=== 2`.
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 2 } });
});

function makeReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/budget/cover", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body:    JSON.stringify(body),
  });
}

const validBody = {
  month:          "2026-05-01",
  fromCategoryId: FROM,
  toCategoryId:   TO,
  amountCents:    20000,
};

describe("POST /api/budget/cover", () => {
  it("401 unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq(validBody));
    expect(res.status).toBe(401);
  });

  it("400 same_category when from === to", async () => {
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq({ ...validBody, toCategoryId: FROM }));
    expect(res.status).toBe(400);
    const json = await res.json() as Record<string, unknown>;
    expect(json.code).toBe("same_category");
  });

  it("400 missing_from when source has no budget row", async () => {
    env.DB_CORE._stmt.first
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "to-row", amount_cents: 10000 });
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq(validBody));
    expect(res.status).toBe(400);
    expect((await res.json() as Record<string, unknown>).code).toBe("missing_from");
  });

  it("400 missing_to when destination has no budget row", async () => {
    env.DB_CORE._stmt.first
      .mockReset()
      .mockResolvedValueOnce({ id: "from-row", amount_cents: 50000 })
      .mockResolvedValueOnce(null);
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq(validBody));
    expect(res.status).toBe(400);
    expect((await res.json() as Record<string, unknown>).code).toBe("missing_to");
  });

  it("400 insufficient when source balance < amount (pre-check, no writes)", async () => {
    env.DB_CORE._stmt.first
      .mockReset()
      .mockResolvedValueOnce({ id: "from-row", amount_cents: 100 })  // only $1
      .mockResolvedValueOnce({ id: "to-row",   amount_cents: 0 });
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq({ ...validBody, amountCents: 50000 }));
    expect(res.status).toBe(400);
    expect((await res.json() as Record<string, unknown>).code).toBe("insufficient");
    // Pre-check short-circuits before any write — only the two lookups ran.
    expect(calls.some((c) => /UPDATE budgets/.test(c.sql))).toBe(false);
    expect(calls.some((c) => /INSERT INTO budget_reallocations/.test(c.sql))).toBe(false);
  });

  // Regression: the source has enough at pre-check time, but a concurrent
  // cover drains it before our guarded write lands, so the atomic UPDATE
  // matches 0 rows (changes !== 2). The route MUST report insufficient AND
  // must NOT write a budget_reallocations row — earlier code (a two-statement
  // batch with an unconditional credit) created money here by crediting the
  // destination while the guarded debit was a no-op.
  it("400 insufficient when the atomic move is a no-op at write time (race)", async () => {
    env.DB_CORE._stmt.run.mockReset().mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq(validBody));  // pre-check passes (50000 >= 20000)
    expect(res.status).toBe(400);
    expect((await res.json() as Record<string, unknown>).code).toBe("insufficient");
    // The reallocation row must NOT be written when the move did not happen.
    expect(calls.some((c) => /INSERT INTO budget_reallocations/.test(c.sql))).toBe(false);
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("runs the atomic move + INSERT + audits + returns the new realloc id", async () => {
    const { POST } = await import("@/app/api/budget/cover/route");
    const res = await POST(makeReq(validBody));
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(typeof json.id).toBe("string");
    // One atomic debit+credit UPDATE, then the reallocation INSERT.
    expect(calls.some((c) => /UPDATE budgets[\s\S]*CASE/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /INSERT INTO budget_reallocations/.test(c.sql))).toBe(true);
    expect(auditMock).toHaveBeenCalledWith(expect.objectContaining({
      action: "budget.cover", success: true,
    }));
  });

  it("household-scoped: WHERE binds household_id when user has one", async () => {
    householdMock.mockResolvedValue({ householdId: "hh-1" });
    env.DB_CORE._stmt.first
      .mockReset()
      .mockResolvedValueOnce({ id: "from", amount_cents: 50000 })
      .mockResolvedValueOnce({ id: "to",   amount_cents: 10000 });
    const { POST } = await import("@/app/api/budget/cover/route");
    await POST(makeReq(validBody));
    // First two lookups bind household_id, category, month
    expect(calls[0]!.bindings).toEqual(["hh-1", FROM, "2026-05-01"]);
    expect(calls[1]!.bindings).toEqual(["hh-1", TO,   "2026-05-01"]);
  });
});
