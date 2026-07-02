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
    // DB_CORE call order: transaction_splits (none here) → categories → accounts.
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [], meta: {}, success: true }) // splits for t1 — not split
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

  it("expands a split transaction into one CSV line per leg", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      results: [
        {
          id: "t1",
          date: "2026-05-01",
          name: "Costco",
          merchant_name: null,
          amount_cents: 10000, // $100 split below
          pending: 0,
          notes: null,
          category_id: null, // split parents have a null category
          account_id: "a1",
        },
      ],
      meta: {},
      success: true,
    });
    // DB_CORE order: splits → categories → accounts.
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({
        results: [
          { transaction_id: "t1", category_id: "c1", amount_cents: 6000, note: null },
          { transaction_id: "t1", category_id: "c2", amount_cents: 4000, note: "household" },
        ],
        meta: {},
        success: true,
      })
      .mockResolvedValueOnce({
        results: [{ id: "c1", name: "Groceries" }, { id: "c2", name: "Household" }],
        meta: {},
        success: true,
      })
      .mockResolvedValueOnce({ results: [{ id: "a1", name: "Checking", mask: "1234" }], meta: {}, success: true });

    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(200);
    const body = await res.text();
    const lines = body.trim().split("\n");
    // header + 2 split legs (NOT a single parent line)
    expect(lines).toHaveLength(3);
    expect(body).toContain("Groceries");
    expect(body).toContain("Household");
    expect(body).toContain("-60.00");
    expect(body).toContain("-40.00");
    expect(body).toContain("(split) household");
  });

  it("returns 500 when database query fails", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    env.DB_LEDGER._stmt.all.mockRejectedValueOnce(new Error("DB error"));
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(500);
  });

  // Audit 2026-07-01 TXN-3: spreadsheet formula injection. A leading '=',
  // '+', '-', '@', tab, or CR in a text cell executes as a formula when the
  // CSV opens in Excel/Sheets — attacker-controlled merchant names/notes
  // must be neutralized with a leading apostrophe. The Amount column is
  // derived from integer cents and must NOT be mangled (its leading '-' is
  // a legitimate numeric sign).
  it("neutralizes formula-leading text cells but keeps negative amounts numeric", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    env.DB_LEDGER._stmt.all.mockResolvedValue({
      results: [
        {
          id: "t1",
          date: "2026-05-02",
          name: "fallback name",
          merchant_name: "=HYPERLINK(\"http://evil.test\",\"click\")",
          amount_cents: 5000, // spend → exported as "-50.00"
          pending: 0,
          notes: "@cmd payload",
          category_id: "c1",
          account_id: "a1",
        },
        {
          id: "t2",
          date: "2026-05-03",
          name: "+1+2",
          merchant_name: null,
          amount_cents: -1200, // income → exported as "12.00"
          pending: 0,
          notes: "-2+3+cmd",
          category_id: null,
          account_id: "a1",
        },
      ],
      meta: {},
      success: true,
    });
    // DB_CORE order: splits (none) → categories → accounts.
    env.DB_CORE._stmt.all
      .mockResolvedValueOnce({ results: [], meta: {}, success: true })
      .mockResolvedValueOnce({ results: [{ id: "c1", name: "Food" }], meta: {}, success: true })
      .mockResolvedValueOnce({ results: [{ id: "a1", name: "Checking", mask: "1234" }], meta: {}, success: true });

    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(200);
    const body = await res.text();

    // Text cells with dangerous leading chars gained an apostrophe prefix.
    expect(body).toContain("\"'=HYPERLINK(\"\"http://evil.test\"\",\"\"click\"\")\"");
    expect(body).toContain("\"'@cmd payload\"");
    expect(body).toContain("\"'+1+2\"");
    expect(body).toContain("\"'-2+3+cmd\"");

    // Amount cells stayed raw numerics — the spend's leading '-' is intact.
    expect(body).toContain('"-50.00"');
    expect(body).not.toContain("\"'-50.00\"");
    expect(body).toContain('"12.00"');
  });
});
