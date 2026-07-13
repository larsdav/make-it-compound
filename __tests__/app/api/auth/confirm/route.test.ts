import { NextRequest } from "next/server";

const mockVerifyOtp = jest.fn();
const mockGetAuthenticatorAssuranceLevel = jest.fn();
const mockGetUser = jest.fn().mockResolvedValue({ data: { user: null } });

jest.mock("@/lib/auth/server", () => ({
  getAssuranceLevelQuiet: async (sb: { auth: { mfa: { getAuthenticatorAssuranceLevel: () => unknown } } }) =>
    sb.auth.mfa.getAuthenticatorAssuranceLevel(),
  createClient: jest.fn().mockResolvedValue({
    auth: {
      verifyOtp: mockVerifyOtp,
      getUser: mockGetUser,
      mfa: { getAuthenticatorAssuranceLevel: mockGetAuthenticatorAssuranceLevel },
    },
  }),
}));

jest.mock("@/lib/audit", () => ({ writeAuditLog: jest.fn(), auditAction: jest.fn() }));

const mockLogWarn = jest.fn();
const mockLogError = jest.fn();
jest.mock("@/lib/log", () => ({
  logger: { child: () => ({ warn: mockLogWarn, error: mockLogError, info: jest.fn(), debug: jest.fn() }) },
}));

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

describe("GET /auth/confirm", () => {
  beforeEach(() => {
    jest.resetModules();
    mockLogWarn.mockClear();
    mockLogError.mockClear();
    mockVerifyOtp.mockResolvedValue({ data: {}, error: null });
    // Default: no MFA enrolled — redirect to enroll
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
    });
  });

  async function callRoute(params: Record<string, string>) {
    const { GET } = await import("@/app/auth/confirm/route");
    const url = new URL("http://localhost/auth/confirm");
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    return GET(new NextRequest(url));
  }

  it("redirects to login with missing_code when token_hash absent", async () => {
    const res = await callRoute({ type: "magiclink" });
    expect(res.url).toContain("/login");
    expect(res.url).toContain("error=missing_code");
  });

  it("redirects to login with missing_code when type absent", async () => {
    const res = await callRoute({ token_hash: "abc" });
    expect(res.url).toContain("error=missing_code");
  });

  it("rejects an unknown type without calling verifyOtp", async () => {
    const res = await callRoute({ token_hash: "abc", type: "bogus" });
    expect(res.url).toContain("error=missing_code");
    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it("verifies and redirects to /auth/mfa/enroll when no MFA factor enrolled", async () => {
    const res = await callRoute({ token_hash: "good", type: "magiclink" });
    expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "magiclink", token_hash: "good" });
    expect(res.url).toContain("/auth/mfa/enroll");
  });

  it("skips the enroll redirect for an app_metadata.mfa_exempt account (store-review exemption)", async () => {
    // Per-account exemption (2026-07-07): `mfa_exempt: true` can only be
    // stamped via the service-role admin API — used for app-store-review/demo
    // accounts that cannot enroll TOTP. No factor enrolled (default aal1/aal1
    // mock) → lands in the app instead of /auth/mfa/enroll.
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: "u-demo", email: "demo@example.com", app_metadata: { mfa_exempt: true } } },
    });
    const res = await callRoute({ token_hash: "good", type: "magiclink" });
    expect(res.url).toContain("/app");
    expect(res.url).not.toContain("/auth/mfa");
  });

  it("still challenges an mfa_exempt account that HAS an enrolled factor", async () => {
    // The exemption skips ONLY forced enrollment — it must never become an
    // AAL2-challenge bypass for an already-protected account.
    mockGetUser.mockResolvedValueOnce({
      data: { user: { id: "u-demo", email: "demo@example.com", app_metadata: { mfa_exempt: true } } },
    });
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });
    const res = await callRoute({ token_hash: "good", type: "magiclink" });
    expect(res.url).toContain("/auth/mfa");
    expect(res.url).not.toContain("/auth/mfa/enroll");
  });

  it("redirects to /app when session is already AAL2", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
    });
    const res = await callRoute({ token_hash: "good", type: "magiclink" });
    expect(res.url).toContain("/app");
    expect(res.url).not.toContain("/auth/mfa");
  });

  it("preserves next param through the MFA redirect", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
    });
    const res = await callRoute({ token_hash: "good", type: "magiclink", next: "/app/budget" });
    expect(res.url).toContain("/auth/mfa");
    expect(res.url).toContain("next=");
  });

  it("rejects an off-origin next param (falls back to /app)", async () => {
    mockGetAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal2", nextLevel: "aal2" },
    });
    const res = await callRoute({ token_hash: "good", type: "magiclink", next: "https://evil.com" });
    expect(res.url).not.toContain("evil.com");
    expect(res.url).toContain("/app");
  });

  it("maps an expired token to error=link_expired", async () => {
    mockVerifyOtp.mockResolvedValueOnce({ data: {}, error: { message: "Token has expired" } });
    const res = await callRoute({ token_hash: "stale", type: "magiclink" });
    expect(res.url).toContain("/login");
    expect(res.url).toContain("error=link_expired");
    expect(res.url).toContain("eid=");
  });

  it("maps a generic failure to error=link_invalid", async () => {
    mockVerifyOtp.mockResolvedValueOnce({ data: {}, error: { message: "nope" } });
    const res = await callRoute({ token_hash: "bad", type: "magiclink" });
    expect(res.url).toContain("error=link_invalid");
  });

  it("logs an expired link at WARN (routine) — never raises a Sentry Issue", async () => {
    // REGRESSION: clicking a stale/expired link is routine user behavior, not a
    // server fault. Logging it at error() forwarded it to Sentry as an Issue,
    // burying real breakage under expected-expiry noise (the otp_expired spike).
    mockVerifyOtp.mockResolvedValueOnce({ data: {}, error: { message: "Email link is invalid or has expired", code: "otp_expired" } });
    await callRoute({ token_hash: "stale", type: "signup" });
    expect(mockLogWarn).toHaveBeenCalledWith("verify_otp_failed", expect.objectContaining({ cause: "link_expired" }));
    expect(mockLogError).not.toHaveBeenCalled();
  });

  it("logs an already-used link at WARN (routine)", async () => {
    mockVerifyOtp.mockResolvedValueOnce({ data: {}, error: { message: "Token has already been used" } });
    await callRoute({ token_hash: "used", type: "magiclink" });
    expect(mockLogWarn).toHaveBeenCalledWith("verify_otp_failed", expect.objectContaining({ cause: "link_already_used" }));
    expect(mockLogError).not.toHaveBeenCalled();
  });

  it("logs an unexpected failure at ERROR (raises a Sentry Issue)", async () => {
    mockVerifyOtp.mockResolvedValueOnce({ data: {}, error: { message: "nope" } });
    await callRoute({ token_hash: "bad", type: "magiclink" });
    expect(mockLogError).toHaveBeenCalledWith("verify_otp_failed", expect.objectContaining({ cause: "link_invalid" }));
    expect(mockLogWarn).not.toHaveBeenCalled();
  });

  it("does NOT bounce to /login when the AAL check THROWS — falls back to enroll", async () => {
    // REGRESSION: getAuthenticatorAssuranceLevel() throwing (network drop /
    // Supabase 5xx) used to reject completePostAuth, sending the user back to
    // /login DESPITE a freshly-minted valid session ("I clicked my link and
    // got kicked out"). It must instead default to the enroll redirect; the
    // middleware MFA gate re-checks AAL on the next request.
    mockGetAuthenticatorAssuranceLevel.mockRejectedValueOnce(new Error("network down"));
    const res = await callRoute({ token_hash: "good", type: "magiclink", next: "/app/budget" });
    expect(res.url).not.toContain("/login");
    expect(res.url).toContain("/auth/mfa/enroll");
    expect(res.url).toContain("next=");
  });
});
