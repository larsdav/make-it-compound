import { NextRequest } from "next/server";

// We test the middleware logic by mocking the Supabase SSR client and
// inspecting which NextResponse method is called.

const mockGetUser = jest.fn();
const mockFrom = jest.fn();
const mockGetAuthenticatorAssuranceLevel = jest.fn();
const mockNextResponseNext = jest.fn();
const mockNextResponseRedirect = jest.fn();

jest.mock("@supabase/ssr", () => ({
  createServerClient: jest.fn().mockReturnValue({
    auth: {
      getUser: mockGetUser,
      mfa: { getAuthenticatorAssuranceLevel: mockGetAuthenticatorAssuranceLevel },
    },
    from: mockFrom,
  }),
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
    mockFrom.mockReset();
    // Default: no MFA enrolled — AAL1 on both levels, no redirect needed
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });
    // Middleware does two parallel reads: profiles (.single) and subscriptions
    // (.maybeSingle). The default mock provides healthy values for both so
    // existing tests that don't care about either still pass. Specific tests
    // override via setProfile() / setSubscription() helpers below.
    mockFrom.mockImplementation((table: string) => {
      const chain = {
        select: jest.fn().mockReturnThis(),
        eq:     jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({
          data: {
            role:                    "customer",
            onboarding_completed_at: "2026-01-01T00:00:00Z",
            deletion_scheduled_at:   null,
          },
        }),
        maybeSingle: jest.fn().mockResolvedValue({
          data: { status: "active" },
        }),
      };
      // Swap which one is the "primary" terminator based on table — keeps the
      // assertions in some tests cleaner.
      if (table === "subscriptions") {
        chain.single = jest.fn().mockResolvedValue({ data: { status: "active" } });
      }
      return chain;
    });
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
      expect.stringContaining("/auth/sign-in")
    );
  });

  it("redirects unauthenticated user from /app/budget to sign-in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/budget"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/auth/sign-in")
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

  // Helper: per-test override that handles both the profiles and subscriptions
  // reads middleware now performs in parallel.
  function setRoleAndSub(role: string, subStatus: string | null = "active") {
    mockFrom.mockImplementation((table: string) => ({
      select: jest.fn().mockReturnThis(),
      eq:     jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({
        data: table === "subscriptions"
          ? (subStatus ? { status: subStatus } : null)
          : { role, onboarding_completed_at: "2026-01-01T00:00:00Z", deletion_scheduled_at: null },
      }),
      maybeSingle: jest.fn().mockResolvedValue({
        data: table === "subscriptions"
          ? (subStatus ? { status: subStatus } : null)
          : { role, onboarding_completed_at: "2026-01-01T00:00:00Z", deletion_scheduled_at: null },
      }),
    }));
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

  it("redirects cancelled users to /app/settings/billing (reactivation card)", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    setRoleAndSub("customer", "cancelled");
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/transactions"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/app/settings/billing")
    );
  });

  it("redirects users with no subscription to /pricing", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    setRoleAndSub("customer", null);
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/pricing")
    );
  });

  it("lets onboarding-incomplete users through to /app/onboarding even without sub", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    // Profile shows onboarding incomplete, no subscription.
    mockFrom.mockImplementation((table: string) => ({
      select: jest.fn().mockReturnThis(),
      eq:     jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({
        data: table === "subscriptions"
          ? null
          : { role: "customer", onboarding_completed_at: null, deletion_scheduled_at: null },
      }),
      maybeSingle: jest.fn().mockResolvedValue({
        data: table === "subscriptions" ? null : { role: "customer" },
      }),
    }));
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app/onboarding"));
    // Should NOT redirect — onboarding bypasses sub gate per spec.
    const calls = mockNextResponseRedirect.mock.calls.map((c) => c[0] as string);
    expect(calls.some((url) => url.includes("/pricing") || url.includes("/billing"))).toBe(false);
  });

  it("redirects /app to sign-in when Supabase env vars are missing", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/app"));
    // With missing env vars, protected routes still redirect to sign-in
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/auth/sign-in")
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
});
