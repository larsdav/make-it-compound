/**
 * redeemRecoveryCodeAction — the last-resort "lost your authenticator" flow.
 *
 * Guards the ordering invariant introduced to prevent a hard lockout: the
 * remaining recovery codes are wiped (and step-up stamped) ONLY after every
 * TOTP factor was actually deleted. If the admin factor-deletion fails, the
 * codes MUST survive and step-up MUST be skipped so the user can retry once
 * the transient admin-API glitch clears — otherwise they'd be left enrolled
 * (still pinned at /auth/mfa) with zero codes = unrecoverable without admin.
 */

export {};

const mockGetUser = jest.fn();
const mockListFactors = jest.fn();
const mockDeleteFactor = jest.fn();
const mockConsumeRecoveryCode = jest.fn();
const mockDeleteAllRecoveryCodes = jest.fn();
const mockStampStepUp = jest.fn();
const mockAuditAction = jest.fn();
const mockRateLimitKv = jest.fn();

jest.mock("next/headers", () => ({
  headers: jest.fn().mockResolvedValue({
    get: (name: string) => (name === "cf-connecting-ip" ? "203.0.113.7" : null),
  }),
}));

jest.mock("@/lib/auth/server", () => ({
  createClient: jest.fn().mockResolvedValue({
    auth: { getUser: () => mockGetUser() },
  }),
}));

jest.mock("@/lib/auth/admin", () => ({
  createAdminClient: jest.fn(() => ({
    auth: {
      admin: {
        mfa: {
          listFactors: (args: unknown) => mockListFactors(args),
          deleteFactor: (args: unknown) => mockDeleteFactor(args),
        },
      },
    },
  })),
}));

jest.mock("@/lib/cf-context", () => ({
  getEnvAsync: jest.fn().mockResolvedValue({ DB_CORE: {}, KV_CACHE: {} }),
}));

jest.mock("@/lib/mfa/recovery-codes", () => ({
  consumeRecoveryCode: (...args: unknown[]) => mockConsumeRecoveryCode(...args),
  deleteAllRecoveryCodes: (...args: unknown[]) => mockDeleteAllRecoveryCodes(...args),
}));

jest.mock("@/lib/mfa/step-up", () => ({
  stampStepUp: (...args: unknown[]) => mockStampStepUp(...args),
}));

jest.mock("@/lib/audit", () => ({
  auditAction: (entry: unknown) => mockAuditAction(entry),
}));

jest.mock("@/lib/rate-limit", () => ({
  rateLimitKv: (...args: unknown[]) => mockRateLimitKv(...args),
}));

jest.mock("@/lib/log", () => ({
  logger: {
    child: () => ({
      error: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
    }),
  },
}));

async function run() {
  const { redeemRecoveryCodeAction } = await import(
    "@/app/(auth)/auth/mfa/recovery/actions"
  );
  return redeemRecoveryCodeAction({ code: "AAAA-BBBB-CCCC" });
}

describe("redeemRecoveryCodeAction", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
    mockRateLimitKv.mockResolvedValue({ allowed: true });
    mockConsumeRecoveryCode.mockResolvedValue(true);
    mockListFactors.mockResolvedValue({ data: { factors: [{ id: "factor-1" }] } });
    mockDeleteFactor.mockResolvedValue({});
    mockDeleteAllRecoveryCodes.mockResolvedValue(undefined);
    mockStampStepUp.mockResolvedValue(undefined);
  });

  it("on success deletes the factor, wipes remaining codes, stamps step-up, returns ok", async () => {
    const res = await run();

    expect(res).toEqual({ ok: true });
    expect(mockDeleteFactor).toHaveBeenCalledWith({ userId: "user-1", id: "factor-1" });
    expect(mockDeleteAllRecoveryCodes).toHaveBeenCalledTimes(1);
    expect(mockStampStepUp).toHaveBeenCalledWith("user-1");
    expect(mockAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.mfa_recovery_code_used", success: true }),
    );
  });

  it("when factor deletion FAILS: keeps remaining codes, skips step-up, returns friendly ok:false", async () => {
    mockDeleteFactor.mockRejectedValue(new Error("admin mfa api 5xx"));

    const res = await run();

    expect(res).toEqual({
      ok: false,
      error: "Couldn't remove your old authenticator. Please try again in a moment.",
    });
    // The lockout-avoidance invariant: the fallback codes must NOT be wiped
    // while the factor is still enrolled, and step-up must NOT be granted.
    expect(mockDeleteAllRecoveryCodes).not.toHaveBeenCalled();
    expect(mockStampStepUp).not.toHaveBeenCalled();
    // The one code the caller submitted is already spent (consume ran once),
    // but the rest survive so a retry after the glitch can complete recovery.
    expect(mockConsumeRecoveryCode).toHaveBeenCalledTimes(1);
    expect(mockAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.mfa_recovery_code_used", success: false }),
    );
  });

  it("partial multi-factor failure also preserves codes (no wipe until ALL cleared)", async () => {
    mockListFactors.mockResolvedValue({
      data: { factors: [{ id: "factor-1" }, { id: "factor-2" }] },
    });
    mockDeleteFactor
      .mockResolvedValueOnce({}) // factor-1 deleted
      .mockRejectedValueOnce(new Error("factor-2 delete failed")); // factor-2 throws

    const res = await run();

    expect(res.ok).toBe(false);
    expect(mockDeleteAllRecoveryCodes).not.toHaveBeenCalled();
    expect(mockStampStepUp).not.toHaveBeenCalled();
  });

  it("rejects an invalid/used code without touching factors or codes", async () => {
    mockConsumeRecoveryCode.mockResolvedValue(false);

    const res = await run();

    expect(res.ok).toBe(false);
    expect(mockDeleteFactor).not.toHaveBeenCalled();
    expect(mockDeleteAllRecoveryCodes).not.toHaveBeenCalled();
    expect(mockStampStepUp).not.toHaveBeenCalled();
  });

  it("rejects when not signed in", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    const res = await run();

    expect(res).toEqual({ ok: false, error: "Not signed in." });
    expect(mockConsumeRecoveryCode).not.toHaveBeenCalled();
  });
});
