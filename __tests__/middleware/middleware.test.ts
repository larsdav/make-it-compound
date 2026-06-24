import { NextRequest } from "next/server";

// We test the middleware logic by mocking the Supabase SSR client and
// inspecting which NextResponse method is called.

const mockGetUser = jest.fn();
const mockGetAuthenticatorAssuranceLevel = jest.fn();
const mockNextResponseNext = jest.fn();
const mockNextResponseRedirect = jest.fn();

// D1 mock for middleware's profile + subscription reads via DB_CORE.
// Tests override these per-test via setRoleAndSub() below.
let mockProfileRow: { role: string | null; onboarding_completed_at: string | null; deletion_scheduled_at: string | null } | null = {
  role: "customer",
  onboarding_completed_at: "2026-01-01T00:00:00Z",
  deletion_scheduled_at: null,
};
let mockSubRow: { status: string } | null = { status: "active" };
// When true, the profile read REJECTS — simulates a transient D1 blip so we
// can assert the middleware fails OPEN (no onboarding bounce / no premature
// coach 404) rather than treating the throw as "profile is null".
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

// `lib/auth/jwt-fast` pulls in `jose`, which is ESM-only and not transformed
// by Jest's default config. Mock the helpers — middleware behavior under
// test does not require real JWT verification, just the auth gate flow.
jest.mock("@/lib/auth/jwt-fast", () => ({
  verifyAccessTokenFast: jest.fn().mockResolvedValue(null),
  isAccessTokenExpired:  jest.fn().mockReturnValue(false),
}));

jest.mock("next/server", () => {
  const request = jest.requireActual("next/server");
  // Middleware now uses `new NextResponse(body, { status })` for 404 paths
  // (admin / coach unauthorized). Provide a constructable stub alongside the
  // static next/redirect helpers so tests can read `.status`.
  function FakeNextResponse(this: { body: unknown; status: number; __type: string }, body: unknown, init?: { status?: number }) {
    this.body   = body;
    this.status = init?.status ?? 200;
    this.__type = "constructed";
  }
  FakeNextResponse.next     = jest.fn((opts?: object) => {
    mockNextResponseNext(opts);
    return {
      cookies: { set: jest.fn(), getAll: jest.fn().mockReturnValue([]) },
      headers: new Map(),
      status: 200,
      __type: "next",
    };
  });
  FakeNextResponse.redirect = jest.fn((url: URL) => {
    mockNextResponseRedirect(url.toString());
    return { status: 302, url: url.toString(), __type: "redirect" };
  });
  return { ...request, NextResponse: FakeNextResponse };
});

function makeRequest(path: string) {
  return new NextRequest(`http://localhost${path}`);
}

describe("middleware", () => {
  beforeEach(() => {
    jest.resetModules();
    mockNextResponseNext.mockClear();
    mockNextResponseRedirect.mockClear();
    // Default: no MFA enrolled — AAL1 on both levels, no redirect needed
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });
    // Default healthy profile + active subscription for tests that don't care.
    mockProfileRow = {
      role:                    "customer",
      onboarding_completed_at: "2026-01-01T00:00:00Z",
      deletion_scheduled_at:   null,
    };
    mockSubRow = { status: "active" };
    mockProfileThrows = false;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  });

  it("passes through marketing routes without auth check", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("passes through blog routes without auth check", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/blog"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("redirects unauthenticated user from /app to sign-in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/login")
    );
  });

  it("redirects unauthenticated user from /app/budget to sign-in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/budget"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/login")
    );
  });

  it("includes next param in sign-in redirect", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/transactions"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("next=")
    );
  });

  it("allows authenticated user to access /app", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("returns 404 (not a login redirect) for anonymous user hitting /admin", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/admin"));
    // Spec: /admin must be non-enumerable — anonymous callers get 404, not a
    // /login redirect that would confirm the route exists.
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
    expect((res as unknown as { status: number }).status).toBe(404);
  });

  it("returns 404 (not a login redirect) for anonymous user hitting /coach", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/coach"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
    expect((res as unknown as { status: number }).status).toBe(404);
  });

  // Helper: per-test override of profile + subscription D1 rows.
  function setRoleAndSub(role: string, subStatus: string | null = "active") {
    mockProfileRow = { role, onboarding_completed_at: "2026-01-01T00:00:00Z", deletion_scheduled_at: null };
    mockSubRow = subStatus ? { status: subStatus } : null;
  }

  it("returns 404 for non-admin users hitting /admin (not a redirect)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid", email: "u@example.com" } } });
    setRoleAndSub("customer");
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/admin"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
    // Spec: 404, not 403, so route can't be enumerated.
    expect((res as unknown as { status: number }).status).toBe(404);
  });

  it("returns 404 for /admin when email doesn't match ADMIN_EMAIL", async () => {
    process.env.ADMIN_EMAIL = "real-admin@example.com";
    mockGetUser.mockResolvedValue({ data: { user: { id: "imposter-uuid", email: "imposter@example.com" } } });
    setRoleAndSub("admin"); // role IS admin, but email doesn't match
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/admin"));
    expect((res as unknown as { status: number }).status).toBe(404);
    delete process.env.ADMIN_EMAIL;
  });

  it("allows admin user with matching email to access /admin", async () => {
    process.env.ADMIN_EMAIL = "admin@example.com";
    mockGetUser.mockResolvedValue({ data: { user: { id: "admin-uuid", email: "admin@example.com" } } });
    setRoleAndSub("admin");
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/admin"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
    delete process.env.ADMIN_EMAIL;
  });

  it("returns 404 for /coach when user is not coach or admin", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid", email: "u@example.com" } } });
    setRoleAndSub("customer");
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/coach"));
    expect((res as unknown as { status: number }).status).toBe(404);
  });

  it("allows coach role to /coach", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "coach-uuid", email: "c@example.com" } } });
    setRoleAndSub("coach");
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/coach"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  // ── Subscription gate ─────────────────────────────────────────────────────

  it("redirects past_due users from /app to /app/settings/billing", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    setRoleAndSub("customer", "past_due");
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/app/settings/billing")
    );
  });

  it("lets past_due users reach /app/settings/billing itself", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    setRoleAndSub("customer", "past_due");
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/settings/billing"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("redirects cancelled users to /app/reactivate (post-cancellation landing)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    setRoleAndSub("customer", "cancelled");
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/transactions"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/app/reactivate")
    );
  });

  it("redirects users with no subscription to /app/settings/billing (start card-required trial)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    setRoleAndSub("customer", null);
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/app/settings/billing")
    );
  });

  it("card before onboarding: a no-sub onboarding-incomplete user is sent to billing even on /app/onboarding", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    // Profile shows onboarding incomplete, no subscription → must start the
    // card-required trial BEFORE onboarding (2026-06-24). The sub gate now runs
    // on the onboarding route too (it's no longer always-allowed).
    mockProfileRow = { role: "customer", onboarding_completed_at: null, deletion_scheduled_at: null };
    mockSubRow = null;
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/onboarding"));
    const calls = mockNextResponseRedirect.mock.calls.map((c) => c[0] as string);
    expect(calls.some((url) => url.includes("/app/settings/billing"))).toBe(true);
  });

  it("redirects /app to sign-in when Supabase env vars are missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    // With missing env vars, protected routes still redirect to sign-in
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/login")
    );
  });

  it("passes through marketing route when Supabase env vars are missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/about"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("redirects to /auth/mfa when user has MFA enrolled but session is AAL1", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/auth/mfa")
    );
  });

  it("allows AAL2 session to access /app without MFA redirect", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
    });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  it("does not redirect /auth/mfa itself to avoid loop", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/auth/mfa"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
  });

  // ── Fail-open on a transient profile-lookup failure ─────────────────────
  // REGRESSION: when the profile D1 read THREW (blip / binding race) the catch
  // left `profile = null`, and the onboarding gate read that as "onboarding
  // incomplete" → bounced a fully-onboarded user into /app/onboarding. Worse,
  // the coach gate 404'd a real coach. The fix marks the lookup as FAILED and
  // fails OPEN on those gates (page-level guards remain the backstop).

  it("does NOT bounce an /app user to onboarding when the profile read throws", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid", email: "u@example.com" } } });
    mockProfileThrows = true;
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/budget"));
    const calls = mockNextResponseRedirect.mock.calls.map((c) => c[0] as string);
    expect(calls.some((url) => url.includes("/app/onboarding"))).toBe(false);
    expect(calls.some((url) => url.includes("/coach/onboarding"))).toBe(false);
  });

  it("does NOT 404 a /coach request when the profile read throws (fails open to page guard)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "coach-uuid", email: "c@example.com" } } });
    mockProfileThrows = true;
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/coach"));
    // Not a 404 from the middleware coach gate — the (coach) layout re-reads
    // role and fails closed there if it truly can't confirm.
    expect((res as unknown as { status?: number }).status).not.toBe(404);
  });

  it("STILL 404s /admin when the profile read throws (admin fails closed)", async () => {
    // Admin is the highest-privilege surface and must NOT fail open — the
    // email-match + role invariant has to hold even during a D1 blip.
    process.env.ADMIN_EMAIL = "real-admin@example.com";
    mockGetUser.mockResolvedValue({ data: { user: { id: "admin-uuid", email: "real-admin@example.com" } } });
    mockProfileThrows = true;
    const { middleware } = await import("@/middleware");
    const res = await middleware(makeRequest("/admin"));
    expect((res as unknown as { status: number }).status).toBe(404);
    delete process.env.ADMIN_EMAIL;
  });
});
