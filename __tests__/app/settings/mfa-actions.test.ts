/**
 * removeAuthenticatorAction — the server half of the "replace authenticator"
 * flow. Verifies the AAL2 + step-up gate and that only verified TOTP factors
 * are unenrolled.
 */

export {};

const mockGetUser = jest.fn();
const mockGetAal = jest.fn();
const mockListFactors = jest.fn();
const mockUnenroll = jest.fn();
const mockRequireRecentMfa = jest.fn();
const mockAuditAction = jest.fn();

jest.mock("@/lib/auth/server", () => ({
  getAssuranceLevelQuiet: async (sb: { auth: { mfa: { getAuthenticatorAssuranceLevel: () => unknown } } }) =>
    sb.auth.mfa.getAuthenticatorAssuranceLevel(),
  createClient: jest.fn().mockResolvedValue({
    auth: {
      getUser: () => mockGetUser(),
      mfa: {
        getAuthenticatorAssuranceLevel: () => mockGetAal(),
        listFactors: () => mockListFactors(),
        unenroll: (args: { factorId: string }) => mockUnenroll(args),
      },
    },
  }),
}));

jest.mock("@/lib/mfa/step-up", () => ({
  requireRecentMfa: (args: unknown) => mockRequireRecentMfa(args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: (entry: unknown) => mockAuditAction(entry),
}));

async function run() {
  const { removeAuthenticatorAction } = await import(
    "@/app/(app)/app/settings/mfa-actions"
  );
  return removeAuthenticatorAction();
}

describe("removeAuthenticatorAction", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mockGetAal.mockResolvedValue({ data: { currentLevel: "aal2", nextLevel: "aal2" } });
    mockRequireRecentMfa.mockResolvedValue({ ok: true });
    mockListFactors.mockResolvedValue({
      data: { totp: [{ id: "factor-verified", status: "verified" }] },
    });
    mockUnenroll.mockResolvedValue({ error: null });
  });

  it("rejects when not signed in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });
    const res = await run();
    expect(res).toEqual({ ok: false, error: "Not signed in." });
    expect(mockUnenroll).not.toHaveBeenCalled();
  });

  it("rejects when the session is not AAL2", async () => {
    mockGetAal.mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal2" } });
    const res = await run();
    expect(res.ok).toBe(false);
    expect(mockUnenroll).not.toHaveBeenCalled();
  });

  it("returns a stepUpUrl when step-up is required", async () => {
    mockRequireRecentMfa.mockResolvedValue({
      ok: false,
      redirectTo: "/auth/mfa?reason=stepup&next=%2Fapp%2Fsettings%2Fsecurity",
    });
    const res = await run();
    expect(res).toMatchObject({
      ok: false,
      stepUpUrl: "/auth/mfa?reason=stepup&next=%2Fapp%2Fsettings%2Fsecurity",
    });
    expect(mockUnenroll).not.toHaveBeenCalled();
  });

  it("unenrolls only verified factors and audit-logs on success", async () => {
    mockListFactors.mockResolvedValue({
      data: {
        totp: [
          { id: "factor-verified", status: "verified" },
          { id: "factor-unverified", status: "unverified" },
        ],
      },
    });

    const res = await run();

    expect(res).toEqual({ ok: true });
    expect(mockUnenroll).toHaveBeenCalledTimes(1);
    expect(mockUnenroll).toHaveBeenCalledWith({ factorId: "factor-verified" });
    expect(mockAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        action: "auth.mfa_removed",
        success: true,
      }),
    );
  });

  it("returns an error when unenroll fails", async () => {
    mockUnenroll.mockResolvedValue({ error: { message: "boom" } });
    const res = await run();
    expect(res.ok).toBe(false);
    expect(mockAuditAction).not.toHaveBeenCalled();
  });
});
