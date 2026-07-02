/**
 * POST /api/coach/billing/portal — auth + approval gate.
 *
 * Production-readiness audit 2026-07-01, finding API-1a: the portal route
 * returned a bare 404 on unauth and skipped the approved-coach check the
 * sibling billing routes enforce. These tests pin the canonical pattern
 * (same as /api/coach/billing/checkout):
 *
 *   • unauthenticated → 401 `unauthorized`
 *   • authed non-coach / non-approved coach → 404 (anti-enumeration),
 *     and the billing provider is never called
 *   • approved coach → portal URL
 */

import { createMockEnv } from "../../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

const mockCreateCoachPortalSession = jest.fn();
jest.mock("@/lib/coach/billing", () => ({
  createCoachPortalSession: (...args: unknown[]) => mockCreateCoachPortalSession(...args),
}));

import { POST } from "@/app/api/coach/billing/portal/route";

const COACH = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: COACH, email: "coach@test.com" });
  const stmt = env.DB_CORE._stmt;
  stmt.first.mockReset();
  stmt.first.mockResolvedValue(null);
  env.DB_CORE.prepare.mockReturnValue(stmt);
  stmt.bind.mockReturnValue(stmt);
  mockCreateCoachPortalSession.mockResolvedValue({ url: "https://portal.test/session" });
});

describe("POST /api/coach/billing/portal", () => {
  it("401 unauthorized when unauthenticated (not a bare 404)", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST();
    expect(res.status).toBe(401);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("unauthorized");
    expect(mockCreateCoachPortalSession).not.toHaveBeenCalled();
  });

  it("404 (anti-enumeration) for an authed user with no coach profile", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce(null);
    const res = await POST();
    expect(res.status).toBe(404);
    expect(mockCreateCoachPortalSession).not.toHaveBeenCalled();
  });

  it("404 (anti-enumeration) for a non-approved coach", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ application_status: "pending" });
    const res = await POST();
    expect(res.status).toBe(404);
    expect(mockCreateCoachPortalSession).not.toHaveBeenCalled();
  });

  it("200 with the portal URL for an approved coach", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ application_status: "approved" });
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, url: "https://portal.test/session" });
    expect(mockCreateCoachPortalSession).toHaveBeenCalledWith(
      expect.objectContaining({ coachId: COACH }),
    );
  });

  it("500 portal_failed when the provider yields no URL", async () => {
    env.DB_CORE._stmt.first.mockResolvedValueOnce({ application_status: "approved" });
    mockCreateCoachPortalSession.mockResolvedValue({ url: null, error: "no_billing_account" });
    const res = await POST();
    expect(res.status).toBe(500);
    const body = await res.json() as { code?: string };
    expect(body.code).toBe("portal_failed");
  });
});
