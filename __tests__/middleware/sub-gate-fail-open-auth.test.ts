import { NextRequest } from "next/server";

/**
 * REGRESSION (auth fixer): the subscription gate must fail OPEN on a transient
 * profile/sub lookup failure, matching the onboarding and coach gates. When the
 * D1 read THREW, the catch left `subscription = null`; gateForApp(null) denies
 * with no_subscription, so — before the fix — a fully-onboarded PAYING user was
 * flashed a /app/settings/billing redirect during a D1 blip. The guard added at
 * the sub gate (`!profileLookupFailed`) suppresses that, while a GENUINE no-sub
 * user (null ROW, not a throw) is still correctly denied.
 *
 * Harness mirrors __tests__/middleware/middleware.test.ts (which owns the full
 * suite); this file only adds the sub-gate fail-open case + its negative control.
 */

const mockGetUser = jest.fn();
const mockGetAuthenticatorAssuranceLevel = jest.fn();
const mockNextResponseRedirect = jest.fn();

let mockProfileRow: {
  role: string | null;
  onboarding_completed_at: string | null;
  deletion_scheduled_at: string | null;
} | null = {
  role: "customer",
  onboarding_completed_at: "2026-01-01T00:00:00Z",
  deletion_scheduled_at: null,
};
let mockSubRow: { status: string } | null = { status: "active" };
// When true the profile read REJECTS — simulates a transient D1 blip.
let mockProfileThrows = false;

const mockDbFirst = jest.fn(async function (this: { _sql?: string }) {
  const sql = this._sql ?? "";
  if (sql.includes("FROM profiles")) {
    if (mockProfileThrows) throw new Error("D1_ERROR: transient");
    return mockProfileRow;
  }
  if (sql.includes("FROM subscriptions")) return mockSubRow;
  return null;
});

function makeMockD1() {
  const stmt = { _sql: "" as string, bind: jest.fn(), first: mockDbFirst };
  stmt.bind = jest.fn().mockReturnValue(stmt);
  return {
    prepare: jest.fn((sql: string) => {
      stmt._sql = sql;
      return stmt;
    }),
  };
}

jest.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({
    env: {
      DB_CORE: makeMockD1(),
      KV_CACHE: { get: jest.fn().mockResolvedValue(null) },
    },
  }),
  initOpenNextCloudflareForDev: () => undefined,
}));

jest.mock("@supabase/ssr", () => ({
  createServerClient: jest.fn().mockReturnValue({
    auth: {
      getUser: mockGetUser,
      mfa: { getAuthenticatorAssuranceLevel: mockGetAuthenticatorAssuranceLevel },
    },
  }),
}));

jest.mock("@/lib/auth/jwt-fast", () => ({
  verifyAccessTokenFast: jest.fn().mockResolvedValue(null),
  isAccessTokenExpired: jest.fn().mockReturnValue(false),
}));

jest.mock("next/server", () => {
  const request = jest.requireActual("next/server");
  function FakeNextResponse(
    this: { body: unknown; status: number; __type: string },
    body: unknown,
    init?: { status?: number },
  ) {
    this.body = body;
    this.status = init?.status ?? 200;
    this.__type = "constructed";
  }
  FakeNextResponse.next = jest.fn(() => ({
    cookies: { set: jest.fn(), delete: jest.fn(), getAll: jest.fn().mockReturnValue([]) },
    headers: new Map(),
    status: 200,
    __type: "next",
  }));
  FakeNextResponse.redirect = jest.fn((url: URL) => {
    mockNextResponseRedirect(url.toString());
    return {
      status: 302,
      url: url.toString(),
      cookies: { set: jest.fn(), delete: jest.fn(), getAll: jest.fn().mockReturnValue([]) },
      __type: "redirect",
    };
  });
  return { ...request, NextResponse: FakeNextResponse };
});

function makeRequest(path: string) {
  return new NextRequest(`http://localhost${path}`);
}

describe("middleware subscription gate — fail-open on lookup failure", () => {
  beforeEach(() => {
    jest.resetModules();
    mockNextResponseRedirect.mockClear();
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });
    mockProfileRow = {
      role: "customer",
      onboarding_completed_at: "2026-01-01T00:00:00Z",
      deletion_scheduled_at: null,
    };
    mockSubRow = { status: "active" };
    mockProfileThrows = false;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    delete process.env.SESSION_TIMEOUT_SECRET;
    delete process.env.ADMIN_EMAIL;
  });

  it("does NOT redirect a paying /app user to billing when the profile/sub read throws", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid", email: "u@example.com" } } });
    mockProfileThrows = true; // subscription stays null → gateForApp(null) denies

    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/budget"));

    const calls = mockNextResponseRedirect.mock.calls.map((c) => c[0] as string);
    expect(calls.some((url) => url.includes("/app/settings/billing"))).toBe(false);
    // Full fail-open: the transient blip produces no gate redirect at all.
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("STILL redirects a genuine no-subscription user to billing (null ROW, not a throw)", async () => {
    // Negative control: the guard only covers the ERROR case. A real no-sub
    // user's read returns a null row, so the gate must still deny.
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid", email: "u@example.com" } } });
    mockProfileThrows = false;
    mockSubRow = null;

    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/budget"));

    const calls = mockNextResponseRedirect.mock.calls.map((c) => c[0] as string);
    expect(calls.some((url) => url.includes("/app/settings/billing"))).toBe(true);
  });
});
