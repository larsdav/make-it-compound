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
  return {
    ...request,
    NextResponse: {
      next: jest.fn((opts?: object) => {
        mockNextResponseNext(opts);
        return {
          cookies: { set: jest.fn(), getAll: jest.fn().mockReturnValue([]) },
          headers: new Map(),
          status: 200,
          __type: "next",
        };
      }),
      redirect: jest.fn((url: URL) => {
        mockNextResponseRedirect(url.toString());
        return { status: 302, url: url.toString(), __type: "redirect" };
      }),
    },
  };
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
    // Default profile lookup: onboarded, no scheduled deletion, role=client.
    // Individual tests override this with mockFrom.mockReturnValue(...) for
    // role-specific cases.
    mockFrom.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      eq:     jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({
        data: {
          role:                    "client",
          onboarding_completed_at: "2026-01-01T00:00:00Z",
          deletion_scheduled_at:   null,
        },
      }),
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

  it("redirects non-admin from /admin to /app", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-uuid" } } });
    const profileChain = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: { role: "client" } }),
    };
    mockFrom.mockReturnValue(profileChain);
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/admin"));
    expect(mockNextResponseRedirect).toHaveBeenCalledWith(
      expect.stringContaining("/app")
    );
  });

  it("allows admin user to access /admin", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "admin-uuid" } } });
    const profileChain = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: { role: "admin" } }),
    };
    mockFrom.mockReturnValue(profileChain);
    const { middleware } = await import("@/middleware");
    await middleware(makeRequest("/admin"));
    expect(mockNextResponseRedirect).not.toHaveBeenCalled();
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
