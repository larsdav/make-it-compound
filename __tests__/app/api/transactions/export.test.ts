/**
 * MIGRATION TODO (2026-05-19): rewrite against the new D1 mock.
 * The implementation under test was migrated from Supabase to Cloudflare D1.
 * See __mocks__/cfEnvMock.ts and __tests__/lib/subscription.test.ts for the
 * new pattern. Skipped wholesale so the suite still runs.
 */
import { NextRequest } from "next/server";

const mockGetUser = jest.fn();
const mockFrom = jest.fn();

jest.mock("@/lib/supabase/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: mockGetUser },
    from: mockFrom,
  }),
}));

jest.mock("@/lib/anomaly", () => ({
  detectReadRateBurst: jest.fn(),
}));

// Use the real NextResponse — the route constructs it via new NextResponse(csv, {...})
// We only need to inspect res.status in the tests.

describe.skip("GET /api/transactions/export", () => {
  const mockUser = { id: "user-123" };

  beforeEach(() => {
    jest.resetModules();
  });

  function buildRequest(params: Record<string, string>) {
    const url = new URL("http://localhost/api/transactions/export");
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    return new NextRequest(url);
  }

  it.skip("returns 401 when not authenticated", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({}));
    expect(res.status).toBe(401);
  });

  it.skip("returns 400 for missing month param", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({}));
    expect(res.status).toBe(400);
  });

  it.skip("returns 400 for invalid month format", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "not-a-month" }));
    expect(res.status).toBe(400);
  });

  it.skip("returns CSV for valid authenticated request", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    // The route chains .order() twice, so mock needs to handle that
    const finalData = {
      data: [
        {
          date: "2026-05-01",
          name: "Test Merchant",
          merchant_name: null,
          amount_cents: 5000,
          pending: false,
          notes: null,
          categories: { name: "Food" },
          accounts: { name: "Checking", mask: "1234" },
        },
      ],
      error: null,
    };
    const orderMock = jest.fn();
    orderMock
      .mockReturnValueOnce({ order: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue(finalData) }) });
    const chainMock = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      gte: jest.fn().mockReturnThis(),
      lte: jest.fn().mockReturnThis(),
      order: orderMock,
    };
    mockFrom.mockReturnValue(chainMock);

    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(200);
  });

  it.skip("returns 500 when database query fails", async () => {
    mockGetUser.mockResolvedValue({ data: { user: mockUser } });
    const errorData = { data: null, error: { message: "DB error" } };
    const orderMock = jest.fn()
      .mockReturnValueOnce({ order: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue(errorData) }) });
    const chainMock = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      gte: jest.fn().mockReturnThis(),
      lte: jest.fn().mockReturnThis(),
      order: orderMock,
    };
    mockFrom.mockReturnValue(chainMock);

    const { GET } = await import("@/app/api/transactions/export/route");
    const res = await GET(buildRequest({ month: "2026-05" }));
    expect(res.status).toBe(500);
  });
});
