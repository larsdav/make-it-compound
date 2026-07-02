/**
 * POST /api/auth/sign-out
 *
 * Pins the 2026-07-01 fix for the mobile "can't stay logged in" incident:
 * the route MUST sign out with scope "local" (this session only). It is
 * fired by every web logout — including IdleWatcher's automatic 120-min
 * idle timeout — so "global" scope revoked EVERY device's refresh tokens;
 * the mobile app's next cold-start refresh then got `refresh_token_not_found`
 * and dropped its persisted session (Sentry `auth_session_dropped`).
 * All-devices sign-out is the explicit /api/sessions/revoke-others action.
 */

import { NextRequest } from "next/server";

const mockGetApiUser = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
}));

const mockSignOut = jest.fn(async (_opts?: unknown) => ({ error: null }));
jest.mock("@/lib/auth/server", () => ({
  createClient: async () => ({ auth: { signOut: mockSignOut } }),
}));

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: async () => ({}),
}));

const trackMock = jest.fn();
jest.mock("@/lib/analytics/track", () => ({
  track: (...a: unknown[]) => trackMock(...a),
}));

const auditMock = jest.fn().mockResolvedValue(undefined);
jest.mock("@/lib/audit", () => ({
  writeAuditLog: (...a: unknown[]) => auditMock(...a),
}));

import { POST } from "@/app/api/auth/sign-out/route";

const req = () => new NextRequest("http://localhost/api/auth/sign-out", { method: "POST" });

beforeEach(() => {
  jest.clearAllMocks();
  mockGetApiUser.mockResolvedValue({ id: "user-1", email: "a@b.co" });
});

describe("POST /api/auth/sign-out", () => {
  it("signs out with scope 'local' — never 'global' (mobile-session regression)", async () => {
    const res = await POST(req());
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("audits the logout for a signed-in user", async () => {
    await POST(req());
    expect(auditMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: "user-1", action: "auth.logout", success: true }),
    );
  });

  it("still redirects (no throw) when unauthenticated", async () => {
    mockGetApiUser.mockResolvedValue(null);
    const res = await POST(req());
    expect(res.status).toBe(303);
    expect(auditMock).not.toHaveBeenCalled();
  });
});
