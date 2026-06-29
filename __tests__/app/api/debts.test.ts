/**
 * /api/debts collection + /api/debts/[id]
 *
 * Covers:
 *   - Auth gate
 *   - Happy paths for POST + PATCH + DELETE
 *   - Cross-user attempts → 404
 *   - Validation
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

const USER_A  = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DEBT_B  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
});

const validDebt = {
  name:                 "Car loan",
  // debtTypeSchema enum (schemas/domain/debt.ts) — "auto" was rejected (400).
  type:                 "auto_loan",
  balanceCents:         1_500_000,
  originalBalanceCents: 2_500_000,
  aprBasisPoints:       550,
  minPaymentCents:      35_000,
  payoffStrategy:       "avalanche" as const,
  accountId:            null,
};

describe("POST /api/debts", () => {
  it("401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST", body: JSON.stringify(validDebt), headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(401);
  });

  it("201 + id on valid create, with USER_A in the bound params", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST", body: JSON.stringify(validDebt), headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string };
    expect(body.id).toMatch(/^[0-9a-f]{8}-/);
    expect(env.DB_CORE._stmt.bind.mock.calls.at(-1)).toContain(USER_A);
  });

  it("400 on invalid body (negative balance)", async () => {
    const { POST } = await import("@/app/api/debts/route");
    const res = await POST(new NextRequest("http://localhost/api/debts", {
      method: "POST",
      body: JSON.stringify({ ...validDebt, balanceCents: -1 }),
      headers: { "Content-Type": "application/json" },
    }));
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/debts/[id]", () => {
  it("404 when no row matches user_id (cross-user attempt)", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { DELETE } = await import("@/app/api/debts/[id]/route");
    const res = await DELETE(
      new NextRequest("http://localhost/api/debts/" + DEBT_B, { method: "DELETE" }),
      { params: Promise.resolve({ id: DEBT_B }) },
    );
    expect(res.status).toBe(404);
  });

  it("200 on success, binds USER_A", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
    const { DELETE } = await import("@/app/api/debts/[id]/route");
    const res = await DELETE(
      new NextRequest("http://localhost/api/debts/" + DEBT_B, { method: "DELETE" }),
      { params: Promise.resolve({ id: DEBT_B }) },
    );
    expect(res.status).toBe(200);
    expect(env.DB_CORE._stmt.bind.mock.calls.at(-1)).toContain(USER_A);
  });
});

describe("PATCH /api/debts/[id]", () => {
  it("404 on cross-user attempt", async () => {
    env.DB_CORE._stmt.run.mockResolvedValue({ success: true, meta: { changes: 0 } });
    const { PATCH } = await import("@/app/api/debts/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/debts/" + DEBT_B, {
        method: "PATCH",
        body: JSON.stringify({ name: "stolen" }),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: DEBT_B }) },
    );
    expect(res.status).toBe(404);
  });

  it("400 on empty patch", async () => {
    const { PATCH } = await import("@/app/api/debts/[id]/route");
    const res = await PATCH(
      new NextRequest("http://localhost/api/debts/" + DEBT_B, {
        method: "PATCH",
        body: JSON.stringify({}),
        headers: { "Content-Type": "application/json" },
      }),
      { params: Promise.resolve({ id: DEBT_B }) },
    );
    expect(res.status).toBe(400);
  });
});
