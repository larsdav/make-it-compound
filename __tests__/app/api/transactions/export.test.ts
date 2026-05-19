/**
 * Tests for GET /api/transactions/export — auth + month validation + CSV shape.
 */

import { NextRequest } from "next/server";
import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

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

jest.mock("@/lib/anomaly", () => ({
  detectReadRateBurst: jest.fn(),
}));

// decryptAccountMask is called when rendering account masks — keep deterministic.
jest.mock("@/lib/encryption", () => ({
  decryptAccountMask: (s: string) => s,
}));

describe("GET /api/transactions/export", () => {
  const mockUser = { id: "user-123" };

  beforeEach(() => {
    jest.clearAllMocks();
    // Default: DB_LEDGER returns no transactions, DB_CORE returns no categories/accounts.
    env.DB_LEDGER._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
    env.DB_CORE._stmt.all.mockResolvedValue({ results: [], meta: {}, success: true });
  });

  function buildRequest(params: Record<string, string>) {
    const url = new URL("http://localhost/api/transactions/export");
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    return new NextRequest(url);
  }

  it("returns 401 when not authenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({}));
    expect(res.status).toBe(401);
  });

  it("returns 400 for missing month param", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({}));
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid month format", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "not-a-month" }));
    expect(res.status).toBe(400);
  });

  it("returns CSV for valid authenticated request", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      results: [
        {
          id: "t1",
          date: "2026-05-01",
          name: "Test Merchant",
          merchant_name: null,
          amount_cents: 5000,
          pending: 0,
          notes: null,
          category_id: "c1",
          account_id: "a1",
        },
      ],
      meta: {},
      success: true,
    });
    // DB_CORE returns categories on first .all() and accounts on second.
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [{ id: "c1", name: "Food" }], meta: {}, success: true })
      .mockResolvedValueOnce({ results: [{ id: "a1", name: "Checking", mask: "1234" }], meta: {}, success: true });

    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    const body = await res.text();
    expect(body).toContain("Test Merchant");
    expect(body).toContain("Food");
  });

  it("returns 500 when database query fails", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    env.DB_LEDGER._stmt.all.mockRejectedValueOnce(new Error("DB error"));
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(500);
  });
});
