/**
 * /api/debts — freedom-classification (`treatment`) parity + account-link
 * balance snapshot on PATCH.
 *
 * 2026-07-08: the REST mirror previously omitted `treatment` entirely (mobile
 * could never set/clear the override the web editor exposes), and PATCH could
 * re-point `account_id` without re-snapshotting `starting_balance_cents` —
 * leaving the snapshot anchored to the PREVIOUS account's balance. These tests
 * pin both fixes (spec: budgets-goals-debts.md §Debts).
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

jest.mock("@/lib/audit", () => ({
  auditAction: jest.fn().mockResolvedValue(undefined),
}));

const USER_A     = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_OK = "11111111-1111-4111-8111-111111111111";
const DEBT_ID    = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  // Solo-user household scope (KV hit) — see debts-account-ownership.test.ts.
  env.KV_CACHE.get.mockResolvedValue(
    JSON.stringify({ userIds: [USER_A], isShared: false, ownerId: null, householdId: null }),
  );
});

const validDebt = {
  name:                 "Sapphire",
  type:                 "credit_card",
  balanceCents:         500_000,
  originalBalanceCents: 500_000,
  aprBasisPoints:       2200,
  minPaymentCents:      2500,
  payoffStrategy:       "avalanche" as const,
};

/** The bind() call belonging to the INSERT INTO debts statement. */
function insertBindArgs(): unknown[] | undefined {
  const idx = env.DB_CORE.prepare.mock.calls.findIndex(
    (c: unknown[]) => String(c[0]).includes("INSERT INTO debts"),
  );
  if (idx === -1) return undefined;
  return env.DB_CORE._stmt.bind.mock.calls[idx];
}

/** SQL + bind args of the UPDATE debts statement. */
function updateCall(): { sql: string; args: unknown[] } | undefined {
  const idx = env.DB_CORE.prepare.mock.calls.findIndex(
    (c: unknown[]) => String(c[0]).includes("UPDATE debts"),
  );
  if (idx === -1) return undefined;
  return {
    sql:  String(env.DB_CORE.prepare.mock.calls[idx][0]),
    args: env.DB_CORE._stmt.bind.mock.calls[idx],
  };
}

async function post(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/debts/route");
  return POST(new NextRequest("http://localhost/api/debts", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  }));
}

async function patch(body: Record<string, unknown>) {
  const { PATCH } = await import("@/app/api/debts/[id]/route");
  return PATCH(
    new NextRequest(`http://localhost/api/debts/${DEBT_ID}`, {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ id: DEBT_ID }) },
  );
}

describe("POST /api/debts — treatment", () => {
  it("persists an explicit treatment override", async () => {
    const res = await post({ ...validDebt, treatment: "payoff" });
    expect(res.status).toBe(201);
    const args = insertBindArgs();
    expect(args).toBeDefined();
    // treatment is the final INSERT column (see dbCreateDebt).
    expect(args![args!.length - 1]).toBe("payoff");
  });

  it('normalizes "auto" to NULL (no override persists)', async () => {
    const res = await post({ ...validDebt, treatment: "auto" });
    expect(res.status).toBe(201);
    const args = insertBindArgs();
    expect(args![args!.length - 1]).toBeNull();
  });

  it("rejects an unknown treatment value via schema", async () => {
    const res = await post({ ...validDebt, treatment: "yolo" });
    expect(res.status).toBe(400);
    expect(insertBindArgs()).toBeUndefined();
  });
});

describe("PATCH /api/debts/[id] — treatment", () => {
  it("updates the treatment column with an explicit override", async () => {
    const res = await patch({ treatment: "strategic" });
    expect(res.status).toBe(200);
    const upd = updateCall();
    expect(upd).toBeDefined();
    expect(upd!.sql).toContain("treatment = ?");
    expect(upd!.args).toContain("strategic");
  });

  it('clears the override when sent "auto"', async () => {
    const res = await patch({ treatment: "auto" });
    expect(res.status).toBe(200);
    const upd = updateCall();
    expect(upd!.sql).toContain("treatment = ?");
    // Bind order: [treatment, id, ...scope binds] — the cleared value is NULL.
    expect(upd!.args[0]).toBeNull();
  });
});

describe("PATCH /api/debts/[id] — starting_balance_cents snapshot", () => {
  it("re-snapshots from the newly-linked account's balance (abs value)", async () => {
    // Ownership pre-flight now also returns the balance (liability = negative).
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ current_balance_cents: -123_456 });
    const res = await patch({ accountId: ACCOUNT_OK });
    expect(res.status).toBe(200);
    const upd = updateCall();
    expect(upd!.sql).toContain("starting_balance_cents = ?");
    expect(upd!.args).toContain(123_456);
  });

  it("clears the snapshot on explicit unlink (accountId: null)", async () => {
    const res = await patch({ accountId: null });
    expect(res.status).toBe(200);
    const upd = updateCall();
    expect(upd!.sql).toContain("account_id = ?");
    expect(upd!.sql).toContain("starting_balance_cents = ?");
    // No ownership pre-flight for an unlink.
    expect(env.DB_CORE._stmt.first).not.toHaveBeenCalled();
    // Both account_id and starting_balance_cents bind NULL.
    const nullBinds = upd!.args.filter((a) => a === null).length;
    expect(nullBinds).toBeGreaterThanOrEqual(2);
  });

  it("does NOT touch the snapshot when the patch omits accountId", async () => {
    const res = await patch({ name: "Renamed" });
    expect(res.status).toBe(200);
    const upd = updateCall();
    expect(upd!.sql).not.toContain("starting_balance_cents");
  });
});
