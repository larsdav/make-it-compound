/**
 * Debts are a household-shared resource (migration 0010): every REST surface
 * must be HOUSEHOLD-scoped so the two clients (web + mobile) agree.
 *
 *   GET    — list shows BOTH spouses' debts (the 2026-06-29 list bug).
 *   POST   — INSERT must stamp household_id (else mobile-created debts are
 *            household_id=NULL → invisible to the partner). DRY-1.
 *   PATCH  — UPDATE must scope to the household, not the bare creator, so a
 *            partner who can GET a shared debt can also edit it. DRY-2.
 *   DELETE — same household scope as PATCH. DRY-2.
 *
 * These guard the 2026-06-29 audit findings (DRY-1/DRY-2): the REST mirror was
 * user-scoped on write while the web Server Actions were household-aware.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn() }));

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
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HH     = "11111111-1111-4111-8111-111111111111";

type Call = { sql: string; bindings: unknown[] };
const calls: Call[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  calls.length = 0;
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  // Seed the household scope cache → 2-person household, no DB round-trip.
  env.KV_CACHE.get.mockResolvedValue(
    JSON.stringify({ userIds: [USER_A, USER_B], isShared: true, ownerId: USER_A, householdId: HH }),
  );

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
  stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
});

const DEBT_ID = "22222222-2222-4222-8222-222222222222";

describe("GET /api/debts household scope", () => {
  it("scopes the debt list to the whole household, not just the caller", async () => {
    const { GET } = await import("@/app/api/debts/route");
    const res = await GET();
    expect(res.status).toBe(200);

    const debtsQuery = calls.find((c) => /FROM debts/.test(c.sql));
    expect(debtsQuery).toBeDefined();
    // Shared-resource clause (household_id OR legacy solo user_id), NOT a bare
    // `d.user_id = ?`. The household id AND the caller id are both bound.
    expect(debtsQuery!.sql).toMatch(/d\.household_id/);
    expect(debtsQuery!.bindings).toContain(HH);
    expect(debtsQuery!.bindings).toContain(USER_A);
  });
});

describe("POST /api/debts household stamp (DRY-1)", () => {
  it("stamps household_id on the INSERT so the partner can see the debt", async () => {
    const { POST } = await import("@/app/api/debts/route");
    const body = {
      name: "Card", type: "credit_card",
      balanceCents: 100_00, originalBalanceCents: 100_00,
      aprBasisPoints: 1999, minPaymentCents: 25_00,
      payoffStrategy: "avalanche",
    };
    const req = { json: async () => body } as Parameters<typeof POST>[0];
    const res = await POST(req);
    expect(res.status).toBe(201);

    const insert = calls.find((c) => /INSERT INTO debts/.test(c.sql));
    expect(insert).toBeDefined();
    // Regression: the INSERT must list and bind household_id. Before the fix
    // it inserted (id, user_id, name, ...) only → household_id defaulted NULL.
    expect(insert!.sql).toMatch(/INSERT INTO debts \(id, user_id, household_id\b/);
    expect(insert!.bindings).toContain(HH);
  });
});

describe("PATCH /api/debts/[id] household scope (DRY-2)", () => {
  it("scopes the UPDATE to the household, not the bare creator", async () => {
    const env2 = env.DB_CORE._stmt;
    env2.run.mockResolvedValueOnce({ success: true, meta: { changes: 1 } });
    const { PATCH } = await import("@/app/api/debts/[id]/route");
    const req = { json: async () => ({ name: "Renamed" }) } as Parameters<typeof PATCH>[0];
    const res = await PATCH(req, { params: Promise.resolve({ id: DEBT_ID }) });
    expect(res.status).toBe(200);

    const update = calls.find((c) => /UPDATE debts SET/.test(c.sql));
    expect(update).toBeDefined();
    // Shared-resource clause, NOT `WHERE id = ? AND user_id = ?`.
    expect(update!.sql).toMatch(/household_id/);
    expect(update!.sql).not.toMatch(/AND user_id = \?\s*$/);
    expect(update!.bindings).toContain(HH);
  });
});

describe("DELETE /api/debts/[id] household scope (DRY-2)", () => {
  it("scopes the DELETE to the household, not the bare creator", async () => {
    const env2 = env.DB_CORE._stmt;
    env2.run.mockResolvedValueOnce({ success: true, meta: { changes: 1 } });
    const { DELETE } = await import("@/app/api/debts/[id]/route");
    const req = {} as Parameters<typeof DELETE>[0];
    const res = await DELETE(req, { params: Promise.resolve({ id: DEBT_ID }) });
    expect(res.status).toBe(200);

    const del = calls.find((c) => /DELETE FROM debts/.test(c.sql));
    expect(del).toBeDefined();
    expect(del!.sql).toMatch(/household_id/);
    expect(del!.bindings).toContain(HH);
  });
});
