import { NextRequest } from "next/server";

const mockExchangeCodeForSession = jest.fn();
const mockGetAuthenticatorAssuranceLevel = jest.fn();
const mockGetUser = jest.fn().mockResolvedValue({ data: { user: null } });

jest.mock("@/lib/auth/server", () => ({
  getAssuranceLevelQuiet: async (sb: { auth: { mfa: { getAuthenticatorAssuranceLevel: () => unknown } } }) =>
    sb.auth.mfa.getAuthenticatorAssuranceLevel(),
  createClient: jest.fn().mockResolvedValue({
    auth: {
      exchangeCodeForSession: mockExchangeCodeForSession,
      getUser: mockGetUser,
      mfa: { getAuthenticatorAssuranceLevel: mockGetAuthenticatorAssuranceLevel },
    },
  }),
}));

jest.mock("@/lib/audit", () => ({ writeAuditLog: jest.fn() }));

jest.mock("next/server", () => {
  const actual = jest.requireActual("next/server");
  return {
    ...actual,
    NextResponse: {
      redirect: (url: URL | string) => ({
        status: 302,
        headers: { location: url.toString() },
        url: url.toString(),
      }),
    },
  };
});

describe("GET /auth/callback", () => {
  beforeEach(() => {
    jest.resetModules();
    mockExchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
    // Default: no MFA enrolled — redirect to enroll
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });
  });

  async function callRoute(params: Record<string, string>) {
    const { GET } = await import("@/app/auth/callback/route");
    const url = new URL("http://localhost/auth/callback");
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    return GET(new NextRequest(url));
  }

  it("redirects to sign-in with error=missing_code when no code param", async () => {
    const res = await callRoute({});
    expect(res.url).toContain("/login");
    expect(res.url).toContain("error=missing_code");
  });

  it("redirects to /auth/mfa/enroll when no MFA factor is enrolled", async () => {
    const res = await callRoute({ code: "valid-code" });
    expect(res.url).toContain("/auth/mfa/enroll");
  });

  it("redirects to /auth/mfa when MFA is enrolled but session is AAL1", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });
    const res = await callRoute({ code: "valid-code" });
    expect(res.url).toContain("/auth/mfa");
    expect(res.url).not.toContain("/enroll");
  });

  it("redirects to /app when session is already AAL2", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
    });
    const res = await callRoute({ code: "valid-code" });
    expect(res.url).toContain("/app");
    expect(res.url).not.toContain("/auth/mfa");
  });

  it("preserves next param in MFA redirect", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });
    const res = await callRoute({ code: "valid-code", next: "/app/budget" });
    expect(res.url).toContain("/auth/mfa");
    expect(res.url).toContain("next=");
  });

  it("redirects to sign-in with error when exchange fails", async () => {
    mockExchangeCodeForSession.mockResolvedValueOnce({
      data: {},
      error: { message: "Invalid token" },
    });
    const res = await callRoute({ code: "bad-code" });
    expect(res.url).toContain("/login");
    expect(res.url).toContain("error=");
  });

  // Security review 2026-06-25: dev used to short-circuit MFA entirely
  // (ENVIRONMENT=development returned straight to `next`), so an account that
  // had ENROLLED a factor was logged in on the dev worker with no challenge —
  // an MFA-bypass path. Dev must now still challenge enrolled factors; it only
  // skips the no-factor → enroll PROMPT.
  describe("dev (ENVIRONMENT=development) MFA behavior", () => {
    const prevEnvironment = process.env.ENVIRONMENT;
    beforeEach(() => { process.env.ENVIRONMENT = "development"; });
    afterEach(() => { process.env.ENVIRONMENT = prevEnvironment; });

    it("STILL challenges an enrolled-but-AAL1 account in dev (no MFA bypass)", async () => {
      mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
        data: { currentLevel: "aal1", nextLevel: "aal2" },
      });
      const res = await callRoute({ code: "valid-code" });
      expect(res.url).toContain("/auth/mfa");
      expect(res.url).not.toContain("/enroll");
    });

    it("does NOT force enrollment in dev when no factor is enrolled", async () => {
      mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
        data: { currentLevel: "aal1", nextLevel: "aal1" },
      });
      const res = await callRoute({ code: "valid-code" });
      expect(res.url).toContain("/app");
      expect(res.url).not.toContain("/auth/mfa");
    });
  });
});
