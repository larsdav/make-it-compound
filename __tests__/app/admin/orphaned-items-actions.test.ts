/**
 * Tests for app/(admin)/admin/orphaned-items/actions.ts — the destructive
 * admin actions (revoke live Plaid items / dismiss orphan flags).
 *
 * Load-bearing behavior (LIFE-6): BOTH actions require step-up MFA
 * (requireRecentMfa) on top of assertAdmin. Admin identity alone must not be
 * enough to revoke a user's live bank connections from a wandered-off
 * session — mirrors the user-facing destructive actions.
 */

import { createMockEnv } from "../../../__mocks__/cfEnvMock";

const env = createMockEnv();

jest.mock("@/lib/cf-context", () => ({
  getEnv:      () => env,
  getEnvAsync: () => Promise.resolve(env),
}));

jest.mock("next/cache", () => ({
  revalidatePath: jest.fn(),
}));

const REDIRECT_SENTINEL = "NEXT_REDIRECT_TEST";
const mockRedirect = jest.fn((url: string) => {
  throw new Error(`${REDIRECT_SENTINEL}:${url}`);
});
jest.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

let authedUser: { id: string; email: string } | null = { id: "admin-1", email: "admin@test.com" };
jest.mock("@/lib/auth/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: authedUser } }) },
  }),
}));

const mockRevokeOrphaned = jest.fn(async () => ({ attempted: 1, revoked: 1, failed: 0 }));
jest.mock("@/lib/plaid/revoke", () => ({
  revokeOrphanedPlaidItems: (...args: unknown[]) => mockRevokeOrphaned(...(args as [])),
}));

jest.mock("@/lib/audit", () => ({ auditAction: jest.fn(async () => undefined) }));

const mockRequireRecentMfa = jest.fn(
  async (_args: { returnTo: string; userId?: string }): Promise<{ ok: boolean; redirectTo?: string }> => ({ ok: true }),
);
jest.mock("@/lib/mfa/step-up", () => ({
  requireRecentMfa: (...args: unknown[]) =>
    mockRequireRecentMfa(...(args as [{ returnTo: string; userId?: string }])),
}));

import { revokeOrphan, dismissOrphan } from "@/app/(admin)/admin/orphaned-items/actions";

function form(userId: string): FormData {
  const fd = new FormData();
  fd.set("userId", userId);
  return fd;
}

beforeEach(() => {
  jest.clearAllMocks();
  authedUser = { id: "admin-1", email: "admin@test.com" };
  process.env.ADMIN_EMAIL = "admin@test.com";
  mockRequireRecentMfa.mockResolvedValue({ ok: true });
  // assertAdmin's role check reads profiles.role.
  env.DB_CORE._stmt.first.mockResolvedValue({ role: "admin" });
});

describe("revokeOrphan (LIFE-6)", () => {
  it("revokes when the admin passed step-up MFA recently", async () => {
    await revokeOrphan(form("user-9"));
    expect(mockRequireRecentMfa).toHaveBeenCalledWith(
      expect.objectContaining({ returnTo: "/admin/orphaned-items", userId: "admin-1" }),
    );
    expect(mockRevokeOrphaned).toHaveBeenCalledWith("user-9", "admin_orphan_cleanup");
  });

  it("redirects to the MFA step-up page — and revokes NOTHING — without a recent step-up", async () => {
    mockRequireRecentMfa.mockResolvedValue({
      ok: false,
      redirectTo: "/auth/mfa?reason=stepup&next=%2Fadmin%2Forphaned-items",
    });
    await expect(revokeOrphan(form("user-9"))).rejects.toThrow(REDIRECT_SENTINEL);
    expect(mockRedirect).toHaveBeenCalledWith("/auth/mfa?reason=stepup&next=%2Fadmin%2Forphaned-items");
    expect(mockRevokeOrphaned).not.toHaveBeenCalled();
  });

  it("still requires admin identity first (step-up never reached for non-admins)", async () => {
    authedUser = { id: "user-2", email: "not-admin@test.com" };
    await expect(revokeOrphan(form("user-9"))).rejects.toThrow(/Unauthorized/);
    expect(mockRequireRecentMfa).not.toHaveBeenCalled();
    expect(mockRevokeOrphaned).not.toHaveBeenCalled();
  });
});

describe("dismissOrphan (LIFE-6)", () => {
  it("is step-up gated like its destructive sibling", async () => {
    mockRequireRecentMfa.mockResolvedValue({ ok: false, redirectTo: "/auth/mfa?reason=stepup" });
    await expect(dismissOrphan(form("user-9"))).rejects.toThrow(REDIRECT_SENTINEL);
    // No resolution write happened.
    expect(env.DB_CORE.prepare).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE plaid_orphaned_items"),
    );
  });

  it("marks the orphan rows dismissed when step-up passes", async () => {
    await dismissOrphan(form("user-9"));
    expect(mockRequireRecentMfa).toHaveBeenCalled();
    const updateCall = env.DB_CORE.prepare.mock.calls.find(([sql]) =>
      String(sql).includes("UPDATE plaid_orphaned_items"),
    );
    expect(updateCall).toBeDefined();
  });
});
