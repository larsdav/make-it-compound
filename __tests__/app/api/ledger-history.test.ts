/**
 * Goal-contribution + debt-payment history edit/delete endpoints, plus the
 * debt GET history route added alongside them.
 *
 *   GET    /api/debts/[id]
 *   PATCH  /api/goals/[goalId]/contribute/[contributionId]
 *   DELETE /api/goals/[goalId]/contribute/[contributionId]
 *   PATCH  /api/debts/[id]/pay/[paymentId]
 *   DELETE /api/debts/[id]/pay/[paymentId]
 *
 * Covers: auth gate, cross-user / wrong-parent → 404, linked-resource refusal,
 * recompute math (goal = clamped ledger sum; debt = delta off cached balance).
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
  createClient: jest.fn().mockResolvedValue({ auth: { getUser: mockGetUser } }),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn().mockResolvedValue(undefined) }));

const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GOAL   = "11111111-1111-4111-8111-111111111111";
const DEBT   = "22222222-2222-4222-8222-222222222222";
const ENTRY  = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_A, email: "a@test.com" } } });
  const stmt = env.DB_CORE._stmt;
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  stmt.run.mockResolvedValue({ success: true, meta: { changes: 1 } });
  env.DB_CORE.batch.mockResolvedValue([]);
});

// getHouseholdKey runs first and reads profiles → return solo (null household).
function householdSolo() {
  env.DB_CORE._stmt.first.mockResolvedValueOnce({ household_id: null });
}

describe("GET /api/debts/[id]", () => {
  it("401 when unauthenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/debts/[id]/route");
    const res = await GET(new NextRequest("http://localhost/api/debts/" + DEBT), {
      params: Promise.resolve({ id: DEBT }),
    });
    expect(res.status).toBe(401);
  });

  it("404 when debt not owned", async () => {
    householdSolo();
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // debt lookup
    const { GET } = await import("@/app/api/debts/[id]/route");
    const res = await GET(new NextRequest("http://localhost/api/debts/" + DEBT), {
      params: Promise.resolve({ id: DEBT }),
    });
    expect(res.status).toBe(404);
  });

  it("returns debt + payment history", async () => {
    householdSolo();
    env.DB_CORE._stmt.first.mockResolvedValueOnce({
      id: DEBT, name: "Card", type: "credit_card",
      balance_cents: 50_000, original_balance_cents: 100_000, account_id: null,
    });
    env.DB_CORE._stmt.all.mockResolvedValueOnce({
      results: [{ id: ENTRY, amount_cents: 50_000, note: "tax refund", paid_at: "2026-05-01T00:00:00Z" }],
    });
    const { GET } = await import("@/app/api/debts/[id]/route");
    const res = await GET(new NextRequest("http://localhost/api/debts/" + DEBT), {
      params: Promise.resolve({ id: DEBT }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { payments: unknown[]; balanceCents: number };
    expect(body.balanceCents).toBe(50_000);
    expect(body.payments).toHaveLength(1);
  });
});

describe("PATCH /api/goals/[goalId]/contribute/[contributionId]", () => {
  it("404 when the goal isn't owned", async () => {
    householdSolo();
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null); // goal lookup
    const { PATCH } = await import("@/app/api/goals/[goalId]/contribute/[contributionId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 100 }) }),
      { params: Promise.resolve({ goalId: GOAL, contributionId: ENTRY }) },
    );
    expect(res.status).toBe(404);
  });

  it("404 when the entry belongs to another goal", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: GOAL, household_id: null, target_amount_cents: 100_000, account_id: null, archived_at: null })
      .mockResolvedValueOnce(null); // entry lookup miss
    const { PATCH } = await import("@/app/api/goals/[goalId]/contribute/[contributionId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 100 }) }),
      { params: Promise.resolve({ goalId: GOAL, contributionId: ENTRY }) },
    );
    expect(res.status).toBe(404);
  });

  it("400 on a linked goal", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: GOAL, household_id: null, target_amount_cents: 100_000, account_id: "acct", archived_at: null })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 5_000 });
    const { PATCH } = await import("@/app/api/goals/[goalId]/contribute/[contributionId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 100 }) }),
      { params: Promise.resolve({ goalId: GOAL, contributionId: ENTRY }) },
    );
    expect(res.status).toBe(400);
  });

  it("recomputes the clamped total from the ledger sum", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: GOAL, household_id: null, target_amount_cents: 100_000, account_id: null, archived_at: null })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 5_000 })
      .mockResolvedValueOnce({ total: 70_000 }); // SUM after the update
    const { PATCH } = await import("@/app/api/goals/[goalId]/contribute/[contributionId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 70_000 }) }),
      { params: Promise.resolve({ goalId: GOAL, contributionId: ENTRY }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { newTotal: number; completed: boolean };
    expect(body.newTotal).toBe(70_000);
    expect(body.completed).toBe(false);
  });

  it("clamps the total to the target and marks completed", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: GOAL, household_id: null, target_amount_cents: 100_000, account_id: null, archived_at: null })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 5_000 })
      .mockResolvedValueOnce({ total: 250_000 }); // overshoots target
    const { PATCH } = await import("@/app/api/goals/[goalId]/contribute/[contributionId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 250_000 }) }),
      { params: Promise.resolve({ goalId: GOAL, contributionId: ENTRY }) },
    );
    const body = await res.json() as { newTotal: number; completed: boolean };
    expect(body.newTotal).toBe(100_000);
    expect(body.completed).toBe(true);
  });
});

describe("DELETE /api/goals/[goalId]/contribute/[contributionId]", () => {
  it("recomputes the total after removing the entry", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: GOAL, household_id: null, target_amount_cents: 100_000, account_id: null, archived_at: null })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 5_000 })
      .mockResolvedValueOnce({ total: 20_000 }); // SUM after delete
    const { DELETE } = await import("@/app/api/goals/[goalId]/contribute/[contributionId]/route");
    const res = await DELETE(new NextRequest("http://localhost", { method: "DELETE" }), {
      params: Promise.resolve({ goalId: GOAL, contributionId: ENTRY }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { newTotal: number };
    expect(body.newTotal).toBe(20_000);
  });
});

describe("PATCH /api/debts/[id]/pay/[paymentId]", () => {
  it("400 on a linked debt", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: DEBT, household_id: null, balance_cents: 50_000, account_id: "acct" })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 10_000 });
    const { PATCH } = await import("@/app/api/debts/[id]/pay/[paymentId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 100 }) }),
      { params: Promise.resolve({ id: DEBT, paymentId: ENTRY }) },
    );
    expect(res.status).toBe(400);
  });

  it("adjusts balance by (old - new)", async () => {
    householdSolo();
    // balance 50_000, old payment 10_000, new payment 30_000 → balance += 10_000 - 30_000 = 30_000
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: DEBT, household_id: null, balance_cents: 50_000, account_id: null })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 10_000 });
    const { PATCH } = await import("@/app/api/debts/[id]/pay/[paymentId]/route");
    const res = await PATCH(
      new NextRequest("http://localhost", { method: "PATCH", body: JSON.stringify({ amount: 30_000 }) }),
      { params: Promise.resolve({ id: DEBT, paymentId: ENTRY }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { newBalance: number };
    expect(body.newBalance).toBe(30_000);
  });
});

describe("DELETE /api/debts/[id]/pay/[paymentId]", () => {
  it("returns the payment amount to the balance", async () => {
    householdSolo();
    env.DB_CORE._stmt.first
      .mockResolvedValueOnce({ id: DEBT, household_id: null, balance_cents: 50_000, account_id: null })
      .mockResolvedValueOnce({ id: ENTRY, amount_cents: 10_000 });
    const { DELETE } = await import("@/app/api/debts/[id]/pay/[paymentId]/route");
    const res = await DELETE(new NextRequest("http://localhost", { method: "DELETE" }), {
      params: Promise.resolve({ id: DEBT, paymentId: ENTRY }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { newBalance: number };
    expect(body.newBalance).toBe(60_000);
  });
});
