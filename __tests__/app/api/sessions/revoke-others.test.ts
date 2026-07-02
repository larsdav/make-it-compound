/**
 * POST /api/sessions/revoke-others
 *
 *   1. Bearer caller (mobile): the RAW access token is handed to
 *      admin.auth.admin.signOut(jwt, "others") — its first parameter is a
 *      JWT. Pinned because the pre-2026-07-01 code passed `user.id`, which
 *      gotrue 401'd and the catch swallowed: "sign out everywhere else"
 *      never actually revoked a Supabase refresh token.
 *   2. Cookie caller (web hitting the REST route): falls back to the
 *      user-scoped client's signOut({ scope: "others" }).
 *   3. Supabase revocation failure is best-effort — D1 rows are already
 *      revoked, route still returns ok.
 */

let bearerHeader: string | null = null;
jest.mock("next/headers", () => ({
  headers: async () => ({
    get: (k: string) => (k.toLowerCase() === "authorization" ? bearerHeader : null),
  }),
}));

const mockGetApiUser = jest.fn();
const mockGetApiCallerSid = jest.fn();
jest.mock("@/lib/auth/api-user", () => ({
  getApiUser: () => mockGetApiUser(),
  getApiCallerSid: () => mockGetApiCallerSid(),
}));

const adminSignOutMock = jest.fn(
  async (_jwt: string, _scope: string): Promise<{ error: Error | null }> => ({ error: null }),
);
jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { signOut: adminSignOutMock } } }),
}));

const cookieSignOutMock = jest.fn(async (_opts?: unknown) => ({ error: null }));
jest.mock("@/lib/auth/server", () => ({
  createClient: async () => ({ auth: { signOut: cookieSignOutMock } }),
}));

const mockRequireRecentMfa = jest.fn();
jest.mock("@/lib/mfa/step-up", () => ({
  requireRecentMfa: (...a: unknown[]) => mockRequireRecentMfa(...a),
}));

const revokeAllMock = jest.fn(async (..._a: unknown[]) => ["sid-2", "sid-3"]);
jest.mock("@/lib/sessions", () => ({
  revokeAllSessionsForUser: (...a: unknown[]) => revokeAllMock(...a),
}));

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: async () => ({ DB_CORE: {} }),
}));

const auditMock = jest.fn();
jest.mock("@/lib/audit", () => ({
  auditAction: (...a: unknown[]) => auditMock(...a),
}));

import { POST } from "@/app/api/sessions/revoke-others/route";

beforeEach(() => {
  jest.clearAllMocks();
  bearerHeader = null;
  mockGetApiUser.mockResolvedValue({ id: "user-1", email: "a@b.co" });
  mockGetApiCallerSid.mockResolvedValue("sid-1");
  mockRequireRecentMfa.mockResolvedValue({ ok: true });
});

describe("POST /api/sessions/revoke-others", () => {
  it("Bearer caller: hands the raw JWT (never the user id) to admin.signOut", async () => {
    bearerHeader = "Bearer jwt-abc.def.ghi";
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, revoked: 2 });
    expect(adminSignOutMock).toHaveBeenCalledTimes(1);
    expect(adminSignOutMock).toHaveBeenCalledWith("jwt-abc.def.ghi", "others");
    expect(cookieSignOutMock).not.toHaveBeenCalled();
  });

  it("cookie caller: revokes others via the user-scoped client", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect(cookieSignOutMock).toHaveBeenCalledWith({ scope: "others" });
    expect(adminSignOutMock).not.toHaveBeenCalled();
  });

  it("Supabase revocation failure is best-effort — D1 revoke already done, still ok", async () => {
    bearerHeader = "Bearer jwt-abc";
    adminSignOutMock.mockResolvedValueOnce({ error: Object.assign(new Error("401"), { status: 401 }) });
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, revoked: 2 });
  });

  it("requires auth and step-up", async () => {
    mockGetApiUser.mockResolvedValue(null);
    expect((await POST()).status).toBe(401);

    mockGetApiUser.mockResolvedValue({ id: "user-1" });
    mockRequireRecentMfa.mockResolvedValue({ ok: false, redirectTo: "/x" });
    const res = await POST();
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("step_up_required");
  });
});
